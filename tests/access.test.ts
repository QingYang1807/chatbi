import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { api } from "../server/api"
import { access, scopePlan } from "../server/access"
import { tenancy } from "../server/tenancy"
import { analysisCatalog } from "../server/analysis"
import { execute } from "../server/query"
import type { Dataset, Result, Workspace } from "../shared/app"
import type { Session } from "../shared/session"

const password = "example-valid-123"
const south = { filter: { field: "dim_2.c2", value: "华南" }, hidden: ["data.c7"] }
type Invite = { code: string }
function client(route: ReturnType<typeof api>) {
  const state = {
    cookie: "",
    space: "",
    revision: "",
    async call<T = unknown>(path: string, body?: unknown, expected = 200): Promise<T> {
      const res = await route(
        new Request(`http://localhost/api/${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            cookie: state.cookie,
            "Content-Type": "application/json",
            "X-ChatBI-Space": state.space,
            ...(state.revision ? { "X-ChatBI-Revision": state.revision } : {}),
          },
          body: JSON.stringify(body),
        }),
      )
      const value = await res.json()
      expect(res.headers.get("cache-control")).toBe("no-store")
      expect(res.status, `${path} · ${value.error ?? ""}`).toBe(expected)
      const cookie = res.headers.get("set-cookie")
      if (cookie) state.cookie = cookie.split(";")[0]
      return value
    },
    async session(path = "auth/session", body?: unknown) {
      const session = await state.call<Session>(path, body)
      state.space = session.space.id
      state.revision = session.space.revision ?? ""
      return session
    },
    async register(name: string) {
      await state.session()
      return state.session("auth/register", { name, email: `${name}@example.test`, password })
    },
  }
  return state
}

async function fixture(owner: ReturnType<typeof client>) {
  await owner.register("owner")
  await owner.session("spaces/create", { name: "南区团队" })
  async function upload(name: string) {
    const file = await Bun.file(new URL(`../docs/prompts/fixtures/${name}.csv`, import.meta.url)).text()
    const matrix = file
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(","))
    return owner.call<Dataset>("import", { name, columns: matrix[0], rows: matrix.slice(1) })
  }
  const orders = await upload("订单")
  const customers = await upload("客户")
  const data = await owner.call<Dataset>("link", {
    id: orders.id,
    version: orders.version,
    field: "c3",
    source: customers.id,
    key: "c1",
  })
  return { id: data.id, version: data.version }
}

test("full and scoped teams see distinct rows, metadata, history, sessions, downloads and snapshots", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  const owner = client(route),
    member = client(route),
    other = client(route)
  const target = await fixture(owner)
  const user = await member.register("member")
  await member.session("spaces/join", await owner.call<Invite>("spaces/invite", { role: "editor" }))
  await other.register("other")
  await other.session("spaces/create", { name: "隔离团队" })
  const rule = { ...south, dataset: target.id, version: target.version, id: user.user.id }
  const ask = { ...target, question: "2026年销售额" }
  await other.call("access/set", rule, 403)
  await member.call("access/set", rule, 403)
  const saved = { ...ask, requestId: "before-rule" }
  const full = await member.call<Result>("ask", saved)
  expect(full.item.answer.total).toBe(450)
  await member.call("board/pin", { ...ask, name: "全团队", plan: full.item.answer.plan })
  await owner.call("access/set", rule)
  await member.call("workspace", undefined, 409)
  const limited = await member.session()
  expect(limited.space).toMatchObject({ restricted: true, role: "viewer" })
  const workspace = await member.call<Workspace>("workspace")
  expect(workspace.sources.map((source) => source.id)).toEqual([target.id])
  expect(workspace.sources[0].size).toBe(2)
  expect(workspace.board).toEqual([])
  expect(workspace.threads).toEqual([])
  await member.call(`thread?id=${full.thread}`, undefined, 404)
  await member.call(`conversation?id=${full.thread}`, undefined, 404)
  await member.call("ask", saved, 404)
  await member.call("reports", undefined, 403)
  await member.call("usage", undefined, 403)
  await member.call("model-usage", undefined, 403)
  await member.call("revisions/list", undefined, 403)
  const catalog = await member.call<Dataset>(`dataset?id=${target.id}`)
  expect(catalog.model.tables[0].rows.map((r) => r.c1)).toEqual(["O02", "O06"])
  expect(catalog.model.tables[1].rows).toHaveLength(1)
  const auth = tenancy(db)
  const actor = auth.require(new Request("http://localhost/", { headers: { cookie: member.cookie } }))
  const acl = access(db, auth.audit)
  const source = await owner.call<Dataset>(`dataset?id=${target.id}`)
  const grants = acl.resolveAccess(actor, source, "read")
  expect(() => acl.resolveAccess(actor, source, "write")).toThrow()
  expect(analysisCatalog(grants.model).metrics.map((m) => m.label)).not.toContain("毛利率")
  const forced = scopePlan(full.item.answer.plan, grants)
  expect(forced.filters).toContainEqual(south.filter)
  expect(execute(grants.model, forced).total).toBe(50)
  expect(() => scopePlan({ ...forced, metric: "sum_c7" }, grants)).toThrow()
  expect(() => scopePlan({ ...forced, group: "data.c7" }, grants)).toThrow()
  expect(() => scopePlan({ ...forced, filters: [{ ...south.filter, value: "华东" }] }, grants)).toThrow()
  for (const item of [
    catalog,
    analysisCatalog(grants.model),
    ...(await Promise.all(
      ["model", "ontology", "mapping"].map((kind) => member.call(`export?id=${target.id}&kind=${kind}`)),
    )),
  ]) {
    expect(JSON.stringify(item)).not.toMatch(/华东|毛利润|(?:\b|_)c7\b|C01|O01/)
  }
  const scoped = await member.call<Result>("ask", ask)
  if (!scoped.thread) throw new Error("Expected saved conversation")
  expect(scoped.item.answer.total).toBe(50)
  expect(JSON.stringify(scoped)).not.toMatch(/华东|毛利润|(?:\b|_)c7\b|C01|O01/)
  await member.call("ask", { ...ask, plan: { metric: "sum_c7", filters: [] } }, 400)
  const filtered = await member.call<Result>("ask", { ...ask, question: "2026年京东销售额" })
  expect(filtered.item.answer.total).toBe(50)
  expect(filtered.item.answer.plan.filters).toContainEqual({ field: "data.c4", value: "京东" })
  await member.call(
    "ask",
    { ...ask, plan: { metric: "sum_c6", filters: [{ field: "dim_2.c2", value: "华东" }] } },
    400,
  )
  await member.call("board/pin", { ...ask, name: "违规", plan: scoped.item.answer.plan }, 403)
  expect((await member.call<Workspace>("workspace")).threads.map((t) => t.id)).toContain(scoped.thread)
  expect((await owner.call<Result>("ask", ask)).item.answer.total).toBe(450)
  await owner.call("access/set", { id: user.user.id, reset: true })
  expect((await member.session()).space.role).toBe("editor")
  await member.call(`thread?id=${scoped.thread}`, undefined, 404)
  expect((await member.call<Result>("ask", ask)).item.answer.total).toBe(450)
})

test("restricted invites enforce policy at first use and unused invites are revocable", async () => {
  using db = new Database()
  const route = api(db)
  const owner = client(route),
    member = client(route)
  const target = await fixture(owner)
  await member.register("reader")
  const removed = await owner.call<Invite>("spaces/invite", { role: "viewer" })
  const list = await owner.call<{ invites: { id: string }[] }>("spaces/invites")
  await owner.call("spaces/revoke", { id: list.invites[0].id })
  await member.call("spaces/join", removed, 400)
  const invite = await owner.call<Invite>("access/invite", {
    dataset: target.id,
    version: target.version,
    ...south,
  })
  expect((await member.session("spaces/join", invite)).space.restricted).toBe(true)
  expect((await member.call<Result>("ask", { ...target, question: "2026年销售额" })).item.answer.total).toBe(50)
  await owner.call("metric", {
    ...target,
    metric: { id: "peak", table: "data", field: "c6", agg: "max", label: "峰值", unit: "元" },
  })
  await member.call("workspace", undefined, 409)
  await member.session()
  expect((await member.call<Workspace>("workspace")).sources).toEqual([])
  await member.call(`dataset?id=${target.id}`, undefined, 403)
})

test("offline recovery is bound to a single account, revokes sessions and requires normal login", async () => {
  using db = new Database()
  const route = api(db)
  const owner = client(route),
    guest = client(route)
  const original = await owner.register("owner")
  const initial = await owner.call<Invite>("auth/recovery-key", { password })
  const key = await owner.call<Invite>("auth/recovery-key", { password })
  expect(JSON.stringify(db.query("SELECT * FROM auth_recovery").all())).not.toContain(key.code)
  await guest.session()
  const reset = { email: "owner@example.test", password: "updated-secret-123", code: key.code }
  await guest.call("auth/recover", { ...reset, code: initial.code }, 400)
  await guest.call("auth/recover", { ...reset, email: "other@example.test" }, 400)
  await guest.call("auth/recover", reset)
  await owner.call("workspace", undefined, 401)
  await guest.call("auth/recover", reset, 400)
  await guest.call("auth/login", { ...reset, password }, 401)
  expect((await guest.session("auth/login", reset)).user.id).toBe(original.user.id)
})

test("受限用户的二维矩阵、同比与全部证据只含可见行，隐藏列不能成为透视轴", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  const owner = client(route)
  const member = client(route)
  const source = await fixture(owner)
  const user = await member.register("matrix-member")
  await member.session("spaces/join", await owner.call<Invite>("spaces/invite", { role: "viewer" }))
  await owner.call("access/set", { ...south, dataset: source.id, version: source.version, id: user.user.id })
  await member.session()
  const question = "今年按地区和渠道交叉看销售额同比"
  const result = await member.call<Result>("ask", { ...source, question })
  expect(result.item.answer.pivot?.cells).toEqual([[{ value: 50, previous: null }]])
  expect(result.item.answer.warning).toContain("没有覆盖完整对比范围")
  const date = await member.call<Result>("ask", {
    ...source,
    question: "2026年2月28日按地区和渠道交叉看销售额同比",
  })
  expect(date.item.answer.pivot?.cells).toEqual([[{ value: 50, previous: 200 }]])
  expect(JSON.stringify(result)).not.toMatch(/华东|天猫|毛利润|(?:\b|_)c7\b|C01|O01/)
  await member.call("ask", { ...source, question, plan: { ...result.item.answer.plan, pivot: "data.c7" } }, 400)
})
