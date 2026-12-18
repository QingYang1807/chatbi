import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { api } from "../server/api"
import type { Card, Dataset, Entry, Result, Workspace } from "../shared/app"
import type { AuditEvent, Session } from "../shared/session"

const origin = Bun.env.CHATBI_ORIGIN || "https://chatbi.example.test"
const sheet = {
  name: "日结单",
  columns: ["凭证编号", "交易日期", "门店代码", "收款渠道", "入账金额"],
  rows: [
    ["001", "2026-03-30", "01", "线上", "40"],
    ["002", "2026-04-01", "01", "线上", "18.25"],
    ["003", "2026-04-02", "02", "柜台", 31.75],
    ["004", "2026-04-02", "02", "线上", 10],
  ],
}
const stores = {
  name: "门店字典",
  columns: ["门店编号", "经营大区"],
  rows: [
    ["01", "华北"],
    ["02", "华东"],
  ],
}
type Invite = { code: string }
type Export = { yaml: string }

// A browser holds its own session cookie and sends the last selected workspace on each request.
function browser(route: ReturnType<typeof api>, cookie = "") {
  const client = {
    cookie,
    space: "",
    async call<T = unknown>(path: string, body?: unknown, status = 200): Promise<T> {
      const response = await route(
        new Request(`${origin}/api/${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            cookie: client.cookie,
            origin,
            "Content-Type": "application/json",
            "X-ChatBI-Space": client.space,
          },
          body: JSON.stringify(body),
        }),
      )
      expect(response.headers.get("Cache-Control")).toBe("no-store")
      const token = response.headers.get("Set-Cookie")
      if (token) client.cookie = token.split(";")[0]
      const data = await response.json()
      expect(response.status, `${path} · ${data.error ?? ""}`).toBe(status)
      if (status >= 400) expect(data.error).toBeString()
      return data
    },
    async session(path = "auth/session", body?: unknown) {
      const data = await client.call<Session>(path, body)
      client.space = data.space.id
      return data
    },
    async register(name: string) {
      await client.session()
      return client.session("auth/register", { name, email: `${name}@example.test`, password: "test-login-1234" })
    },
  }
  return client
}

test("HTTP guards, dynamic headers, malformed rows, preview clipping and full-table totals", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  const user = browser(route)
  await user.call("workspace", undefined, 401)
  const post = { method: "POST", body: "{}" }
  expect(
    (
      await route(
        new Request(`${origin}/api/import`, {
          ...post,
          headers: { origin: "https://external.invalid", "Content-Type": "application/json" },
        }),
      )
    ).status,
  ).toBe(403)
  expect((await route(new Request(`${origin}/api/import`, post))).status).toBe(415)
  await user.session()
  await user.call("import", { ...sheet, columns: ["同名", "同名"], rows: [[1, 2]] }, 400)
  await user.call("import", { ...sheet, rows: [[1, 2]] }, 400)
  expect((await user.call<Workspace>("workspace")).sources.map((s) => s.id)).toEqual(["retail"])
  const data = await user.call<Dataset>("import", {
    name: "每周抽样",
    columns: ["物料编号", "select", "实际耗用量", "供应商（城市）"],
    rows: Array.from({ length: 24 }, (_, i) => [String(i + 1).padStart(4, "0"), "物料", "1.25", "临沂"]),
  })
  expect(data.model.tables[0].rows).toHaveLength(20)
  expect(data.counts).toEqual({ data: 24 })
  expect(data.model.tables[0].rows[0]).toMatchObject({ c1: "0001", c3: 1.25 })
  expect(data.model.tables[0].fields.map((f) => f.type)).toEqual(["text", "text", "number", "text"])
  const res = await user.call<Result>("ask", {
    id: data.id,
    version: data.version,
    question: "实际耗用量合计",
    preview: true,
  })
  expect(res.thread).toBeNull()
  expect(res.item.answer.total).toBe(30)
  expect((await user.call<Workspace>("workspace")).threads).toEqual([])
  await user.call("dataset/delete", { id: "retail", version: 1 }, 400)
})

test("thread context, server-computed snapshots and independent board persistence", async () => {
  using db = new Database(":memory:", { strict: true })
  const user = browser(api(db))
  const initial = await user.session()
  const source = await user.call<Dataset>("import", sheet)
  const target = { id: source.id, version: source.version }
  const first = await user.call<Result>("ask", { ...target, question: "2026年4月按收款渠道统计入账金额" })
  if (!first.thread) throw new Error("Expected a persisted thread")
  expect(first.item.answer.rows).toEqual([
    { label: "柜台", value: 31.75 },
    { label: "线上", value: 28.25 },
  ])
  const second = await user.call<Result>("ask", {
    ...target,
    thread: first.thread,
    question: "只看线上",
    previous: { metric: "row_count", filters: [] },
  })
  expect(second.thread).toBe(first.thread)
  expect(second.item.answer.total).toBe(28.25)
  expect(second.item.answer.params).toContain("线上")
  expect(second.item.answer.sql).not.toContain("线上")
  await user.call("ask", { id: "retail", version: 1, thread: first.thread, question: "销售额" }, 400)
  const card = await user.call<Card>("board/pin", {
    ...target,
    question: first.item.question,
    plan: first.item.answer.plan,
    name: "四月渠道",
    chart: "pie",
    answer: { total: -1 },
  })
  expect(card.answer.total).toBe(60)
  expect(card.answer.chart).toBe("pie")

  using copy = Database.deserialize(db.serialize())
  const restored = browser(api(copy), user.cookie)
  expect(await restored.session()).toEqual(initial)
  const workspace = await restored.call<Workspace>("workspace")
  expect(workspace.board).toEqual([card])
  expect(workspace.threads.map((t) => t.id)).toEqual([first.thread])
  expect(await restored.call<Entry[]>(`thread?id=${first.thread}`)).toEqual([first.item, second.item])
  await restored.call("thread/delete", { id: first.thread })
  await restored.call(`thread?id=${first.thread}`, undefined, 404)
  expect((await restored.call<Workspace>("workspace")).board).toEqual([card])
  await restored.call("board/remove", { id: card.id })
  expect((await restored.call<Workspace>("workspace")).board).toEqual([])
})

test("validated dimension join, Ossie dry run, executable publication and version conflicts", async () => {
  using db = new Database(":memory:", { strict: true })
  const user = browser(api(db))
  await user.session()
  const data = await user.call<Dataset>("import", sheet)
  const dim = await user.call<Dataset>("import", stores)
  const invalid = await user.call<Dataset>("import", { ...stores, rows: [["01", "华北"]] })
  const link = { id: data.id, version: 1, field: "c3", key: "c1", source: dim.id }
  await user.call("link", { ...link, source: invalid.id }, 400)
  await user.call("link", { ...link, source: data.id }, 400)
  const linked = await user.call<Dataset>("link", link)
  expect(linked.version).toBe(2)
  expect(linked.model.relations).toHaveLength(1)
  const ask = { id: data.id, version: linked.version, question: "按经营大区统计入账金额" }
  const grouped = await user.call<Result>("ask", ask)
  expect(grouped.item.answer.rows).toEqual([
    { label: "华北", value: 58.25 },
    { label: "华东", value: 41.75 },
  ])
  expect(grouped.item.answer.sql).toContain("JOIN")
  const path = `export?id=${data.id}`
  const yaml = (await user.call<Export>(path)).yaml
  expect(yaml).toContain("SUM(data.c5)")
  expect(yaml).not.toContain("华北")
  expect((await user.call<Export>(`${path}&kind=ontology`)).yaml).toContain("ManyToOne")
  expect((await user.call<Export>(`${path}&kind=mapping`)).yaml).toContain("data.c3")
  const target = { id: data.id, version: linked.version }
  await user.call("model", { ...target, yaml: "name: invalid" }, 400)
  await user.call("model", { ...target, yaml: yaml.replace("SUM(data.c5)", "SUM(data.unknown)") }, 400)
  const change = { ...target, yaml: yaml.replace("SUM(data.c5)", "AVG(data.c5)") }
  const preview = await user.call<Dataset>("model", { ...change, dryRun: true })
  expect(preview.model.metrics[0].agg).toBe("avg")
  expect((await user.call<Export>(path)).yaml).toBe(yaml)
  const published = await user.call<Dataset>("model", change)
  expect(published.version).toBe(3)
  await user.call("model", change, 409)
  await user.call("ask", ask, 409)
  const after = await user.call<Result>("ask", { ...ask, version: published.version })
  expect(after.item.answer.total).toBe(25)
  expect((await user.call<Entry[]>(`thread?id=${grouped.thread}`))[0].answer.total).toBe(100)
  const metric = {
    id: "peak",
    table: "data",
    field: "c5",
    agg: "max",
    unit: "元",
    label: "峰值",
    aliases: ["最大单笔"],
  }
  await user.call("metric", { id: data.id, version: published.version, metric })
  const alias = await user.call<Result>("ask", { id: data.id, version: 4, question: "最大单笔" })
  expect(alias.item.answer.total).toBe(40)
})

test("team sources and boards are shared, conversations stay private, and only owners delete sources", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  const owner = browser(route)
  const editor = browser(route)
  const viewer = browser(route)
  const outsider = browser(route)
  const personal = await owner.register("owner")
  await editor.register("editor")
  const before = await viewer.register("viewer")
  await outsider.session()
  const privateData = await owner.call<Dataset>("import", stores)
  await owner.session("spaces/create", { name: "团队" })
  await owner.call(`dataset?id=${privateData.id}`, undefined, 404)
  await editor.session("spaces/join", await owner.call<Invite>("spaces/invite", { role: "editor" }))
  await viewer.session("spaces/join", await owner.call<Invite>("spaces/invite", { role: "viewer" }))
  const data = await editor.call<Dataset>("import", sheet)
  const target = { id: data.id, version: 1 }
  const question = "入账金额合计"
  const result = await editor.call<Result>("ask", { ...target, question })
  const pin = { ...target, name: "团队合计", question, plan: result.item.answer.plan }
  const card = await editor.call<Card>("board/pin", pin)
  const listed = await viewer.call<Workspace>("workspace")
  expect(listed.threads).toEqual([])
  expect(listed.board).toEqual([card])
  expect((await viewer.call<Result>("ask", { ...target, question })).item.answer.total).toBe(100)
  await viewer.call(`thread?id=${result.thread}`, undefined, 404)
  await viewer.call("ask", { ...target, thread: result.thread, question }, 404)
  await owner.call("thread/delete", { id: result.thread }, 404)
  await viewer.call("import", sheet, 403)
  await viewer.call("board/pin", pin, 403)
  await viewer.call("board/remove", { id: card.id }, 403)
  await viewer.call("model", { ...target, yaml: "name: custom" }, 403)
  await viewer.call("metric", target, 403)
  await editor.call("dataset/delete", target, 403)
  await outsider.call(`dataset?id=${data.id}`, undefined, 404)
  await outsider.call(`export?id=${data.id}`, undefined, 404)
  await outsider.call("ask", { ...target, question }, 404)
  await outsider.call("board/remove", { id: card.id }, 404)
  await owner.call("link", { ...target, field: "c3", key: "c1", source: privateData.id }, 404)
  await owner.call("spaces/remove", { id: before.user.id })
  await viewer.call("workspace", undefined, 409)
  expect(await viewer.session()).toEqual(before)
  await viewer.call(`dataset?id=${data.id}`, undefined, 404)
  expect((await owner.call<Workspace>("workspace")).board).toEqual([card])
  await owner.call("dataset/delete", target)
  const cleared = await editor.call<Workspace>("workspace")
  expect(cleared.threads).toEqual([])
  expect(cleared.board).toEqual([])
  await editor.call(`thread?id=${result.thread}`, undefined, 404)
  const log = await owner.call<{ events: AuditEvent[] }>("spaces/audit")
  expect(log.events.map((e) => e.action)).toEqual(
    expect.arrayContaining(["dataset.import", "query.run", "board.pin", "dataset.delete"]),
  )
  expect(JSON.stringify(log)).not.toContain(question)
  await owner.session("spaces/switch", { id: personal.space.id })
  expect(await owner.call<Dataset>(`dataset?id=${privateData.id}`)).toEqual(privateData)
})
