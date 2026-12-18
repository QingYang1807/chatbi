import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { usage } from "../server/usage"
import { tenancy } from "../server/tenancy"
import { api } from "../server/api"
import type { Result, Workspace } from "../shared/app"
import type { Session } from "../shared/session"

async function fixture(db: Database) {
  const auth = tenancy(db)
  const response = await auth.handle(new Request("http://localhost/api/auth/session"))
  if (!response) throw new Error("missing session")
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? ""
  const actor = auth.require(new Request("http://localhost/", { headers: { cookie } }))
  const meter = usage(db, auth.audit)
  return { actor, meter, cookie }
}

test("concurrent reservations share one quota and failures give it back exactly once", async () => {
  using db = new Database(":memory:", { strict: true })
  const { actor, meter } = await fixture(db)
  const max = meter.entitlement(actor.spaceId, "query").limit
  for (let i = 1; i < max; i++) meter.reserve(actor, `ok-${i}`).finish(true)
  const results = await Promise.allSettled(["same", "same", "other"].map(async (id) => meter.reserve(actor, id)))
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
  const first = results[0]
  if (first.status !== "fulfilled") throw new Error("missing receipt")
  expect(meter.summary(actor.spaceId).pending).toBe(1)
  first.value.finish(false)
  first.value.finish(true)
  const retry = meter.reserve(actor, "same")
  retry.finish(true, { costMicros: 42, reuse: true })
  retry.finish(false)
  expect(meter.summary(actor.spaceId)).toMatchObject({
    used: max,
    failed: 1,
    pending: 0,
    remaining: 0,
    nearLimit: true,
    costMicros: 42,
    reuse: 1,
  })
  expect(() => meter.reserve(actor, "same")).toThrow()
  expect(() => meter.reserve(actor, "no-more")).toThrow()
})

test("local sandbox records ordered changes and rejects conflicting callback replays", async () => {
  using db = new Database()
  const { actor, meter } = await fixture(db)
  const event = { id: "change-1", space: actor.spaceId, plan: "team", sequence: 1 } as const
  const initial = meter.summary(actor.spaceId)
  meter.reserve(actor, "e1").finish(true, { correction: true })
  expect(meter.apply(event)).toBe(true)
  expect(meter.apply(event)).toBe(false)
  expect(meter.summary(actor.spaceId).limit).toBeGreaterThan(initial.limit)
  expect(() => meter.apply({ ...event, plan: "free" })).toThrow()
  expect(meter.apply({ ...event, id: "change-2", plan: "free", sequence: 2 })).toBe(true)
  expect(() => meter.apply({ ...event, id: "late" })).toThrow()
  expect(meter.apply({ ...event, id: "cancel", plan: "cancelled", sequence: 3 })).toBe(true)
  expect(meter.summary(actor.spaceId)).toMatchObject({ used: 1, correction: 1, limit: 0 })
  expect(() => meter.reserve(actor, "e2")).toThrow()
  expect(meter.reconcile(actor.spaceId)).toMatchObject({ ok: true, settled: 1, changes: 3 })
})

test("after cancellation the service still returns personal history and exports", async () => {
  using db = new Database()
  const route = api(db)
  const { actor, meter, cookie } = await fixture(db)
  const request = (path: string, body?: unknown) =>
    route(
      new Request(`http://localhost/api/${path}`, {
        headers: { cookie, "Content-Type": "application/json" },
        method: body === undefined ? "GET" : "POST",
        body: JSON.stringify(body),
      }),
    )
  const session: Session = await (await request("auth/session")).json()
  const data = { id: "retail", version: 1, question: "今年销售额" }
  const once = { ...data, requestId: "shared-id" }
  const concurrent = await Promise.all([request("ask", once), request("ask", once)])
  expect(concurrent.some((r) => r.ok)).toBe(true)
  expect(concurrent.every((r) => r.ok || r.status === 409)).toBe(true)
  const saved: Result = await (await request("ask", once)).json()
  expect(saved.item.answer.total).toBeGreaterThan(0)
  expect(meter.summary(actor.spaceId).used).toBe(1)
  expect((await request("ask", { ...once, question: "今年毛利润" })).status).toBe(409)
  expect((await request("ask", { ...data, plan: { metric: "missing", filters: [] } })).status).toBe(400)
  expect(meter.summary(actor.spaceId)).toMatchObject({ used: 1, pending: 0, failed: 1, first: 1, firstSuccess: 1 })
  meter.apply({ id: "close", space: session.space.id, plan: "cancelled", sequence: 1 })
  expect((await request("ask", data)).status).toBe(429)
  expect((await request("export?id=retail")).status).toBe(200)
  const workspace: Workspace = await (await request("workspace")).json()
  expect(workspace.threads).toHaveLength(1)
  expect((await request(`thread?id=${saved.thread}`)).status).toBe(200)
})
