import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { api } from "../server/api"
import { nextDelivery } from "../server/schedule"
import type { Card, Result, Workspace } from "../shared/app"
import type { Subscription, Report } from "../shared/reports"
import type { Session } from "../shared/session"

test("Monday 08:00 follows each recipient's calendar, including DST and year boundary", () => {
  const time = Date.parse("2026-03-06T13:00:00Z")
  expect(new Date(nextDelivery(time, "weekly", "Asia/Shanghai")).toISOString()).toBe("2026-03-09T00:00:00.000Z")
  expect(new Date(nextDelivery(time, "weekly", "America/New_York")).toISOString()).toBe("2026-03-09T12:00:00.000Z")
  expect(new Date(nextDelivery(Date.parse("2026-12-31T00:00:00Z"), "daily", "Asia/Shanghai")).toISOString()).toBe(
    "2027-01-01T00:00:00.000Z",
  )
})
function browser(route: ReturnType<typeof api>) {
  let cookie = ""
  return async function call<T>(path: string, body?: unknown, status = 200): Promise<T> {
    const response = await route(
      new Request(`http://localhost/api/${path}`, {
        method: body ? "POST" : "GET",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json", cookie },
      }),
    )
    cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie
    const result = await response.json()
    expect(response.status, JSON.stringify(result).slice(0, 150)).toBe(status)
    return result
  }
}
test("saved period follows new watermarks, scheduled runs deduplicate; failed refresh retains snapshot; pause, resume and cancel", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db),
    call = browser(route)
  await call("auth/session")
  const sheet = await call<{ id: string }>("import", {
    name: "明细",
    columns: ["编号", "日期", "销售额"],
    rows: [
      ["01", "2026-03-02", 20],
      ["02", "2026-03-09", 70],
    ],
  })
  const target = { id: sheet.id, version: 1, question: "上周销售额" }
  const result = await call<Result>("ask", target)
  expect(result.item.answer.total).toBe(20)
  const pin = { ...target, plan: result.item.answer.plan, name: "销售周报" }
  const live = await call<Card>("board/pin", { ...pin, live: true })
  const fixed = await call<Card>("board/pin", pin)
  await call("board/refresh", { id: fixed.id }, 400)
  const schedule = await call<Subscription>("reports/subscribe", {
    id: live.id,
    frequency: "weekly",
    zone: "Asia/Shanghai",
  })
  const source = db.query<{ model: string }, [string]>("SELECT model FROM sources WHERE id=?").get(sheet.id)
  const model = JSON.parse(source?.model ?? "")
  model.tables[0].rows.push({ c1: "03", c2: "2026-03-16", c3: 100 })
  db.run("UPDATE sources SET model=?,version=2 WHERE id=?", [JSON.stringify(model), sheet.id])
  const next = await call<Card>("board/refresh", { id: live.id })
  expect(next.answer.total).toBe(70)
  expect(next.version).toBe(2)
  const board = (await call<Workspace>("workspace")).board
  expect(board.find((c) => c.id === fixed.id)?.answer.total).toBe(20)
  route.tick(schedule.next)
  route.tick(schedule.next)
  const reports = await call<{ reports: Report[] }>("reports")
  expect(reports.reports).toHaveLength(1)
  expect(reports.reports[0].card?.answer.total).toBe(70)
  await call("reports/pause", { id: schedule.id })
  route.tick(schedule.next + 8 * 86400000)
  expect((await call<{ reports: Report[] }>("reports")).reports).toHaveLength(1)
  await call("reports/resume", { id: schedule.id })
  db.run("UPDATE sources SET model=json_remove(model,'$.metrics[0]') WHERE id=?", [sheet.id])
  const failure = await call<Report>("reports/run", { id: schedule.id })
  expect(failure.status).toBe("failed")
  expect(failure.card).toBeUndefined()
  expect((await call<Workspace>("workspace")).board.find((c) => c.id === live.id)?.answer.total).toBe(70)
  db.run("UPDATE sources SET model=? WHERE id=?", [JSON.stringify(model), sheet.id])
  expect((await call<Report>("reports/retry", { id: failure.id })).status).toBe("done")
  await call("reports/cancel", { id: schedule.id })
  await call("reports/run", { id: schedule.id }, 404)
})

test("private reports cannot be read by another member and revocation stops future deliveries", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db),
    owner = browser(route),
    viewer = browser(route)
  await owner("auth/session")
  await viewer("auth/session")
  await owner("auth/register", { email: "owner@sample.test", password: "testing-only-123" })
  const member = await viewer<Session>("auth/register", {
    email: "viewer@sample.test",
    password: "testing-only-123",
  })
  await owner("spaces/create", { name: "团队" })
  await viewer("spaces/join", await owner("spaces/invite", { role: "viewer" }))
  const question = { id: "retail", version: 1, question: "上周销售额" }
  const entry = await owner<Result>("ask", question)
  const card = await owner<Card>("board/pin", {
    ...question,
    name: "销售额",
    plan: entry.item.answer.plan,
    live: true,
  })
  const schedule = await viewer<Subscription>("reports/subscribe", {
    id: card.id,
    frequency: "daily",
    zone: "Asia/Shanghai",
  })
  await owner("reports/run", { id: schedule.id }, 404)
  route.tick(schedule.next)
  expect((await owner<{ reports: Report[] }>("reports")).reports).toHaveLength(0)
  await owner("access/set", {
    id: member.user.id,
    dataset: "retail",
    version: 1,
    filter: { field: "customers.region", value: "华南" },
  })
  await viewer("reports", undefined, 403)
  await viewer("board/refresh", { id: card.id }, 403)
  route.tick(schedule.next + 86400000)
  expect(db.query("SELECT COUNT(*) n FROM report_runs").get()).toEqual({ n: 1 })
})
