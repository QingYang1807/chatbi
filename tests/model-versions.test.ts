import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { api } from "../server/api"
import type { Dataset, Entry, Workspace, Result } from "../shared/app"
import type { Session } from "../shared/session"
import type { RevisionPreview, History } from "../shared/revisions"
import { exportMapping, exportModel, exportOntology, previewBundle } from "../server/ossie"
import { fromSheet } from "../server/import"
import { execute } from "../server/query"

const freight = {
  name: "快递",
  columns: ["编号", "运费"],
  rows: [
    ["001", 12.5],
    ["002", 30],
  ],
}
const origin = Bun.env.CHATBI_ORIGIN || "http://localhost"
function client(route: ReturnType<typeof api>, initial = "") {
  let cookie = initial
  async function call<T>(path: string, body?: unknown, status = 200): Promise<T> {
    const response = await route(
      new Request(`${origin}/api/${path}`, {
        method: body ? "POST" : "GET",
        headers: { cookie, origin, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    )
    const value = await response.json()
    expect(response.status, JSON.stringify(value).slice(0, 180)).toBe(status)
    const session = response.headers.get("Set-Cookie")
    if (session) cookie = session.split(";")[0]
    return value
  }
  async function register(name: string) {
    await call("auth/session")
    return call<Session>("auth/register", { email: `${name}@example.test`, password: "test-only-1234" })
  }
  return {
    call,
    register,
    get cookie() {
      return cookie
    },
  }
}
function total(source: Dataset) {
  return execute(source.model, { metric: "sum_c2", filters: [] }).total
}

test("预览不写入，确认后保留 v1，冲突被拒，回退创建 v3", async () => {
  using db = new Database(":memory:", { strict: true })
  const user = client(api(db))
  await user.call("auth/session")
  const source = await user.call<Dataset>("import", freight)
  const target = { id: source.id, version: 1 }
  expect(total(source)).toBe(42.5)
  const files = {
    model: exportModel(source.model).replace("SUM(data.c2)", "AVG(data.c2)"),
    ontology: exportOntology(source.model),
    mapping: exportMapping(source.model),
  }
  const preview = await user.call<RevisionPreview>("revisions/preview", { ...target, files })
  expect(preview.trials[0]).toMatchObject({ before: 42.5, after: 21.25 })
  expect((await user.call<Dataset>(`dataset?id=${source.id}`)).version).toBe(1)
  const publish = { ...target, previewId: preview.id }
  const updated = await user.call<Dataset>("revisions/publish", { ...publish, files: { model: "ignored" } })
  expect(total(updated)).toBe(21.25)
  await user.call("revisions/publish", publish, 409)
  using restored = Database.deserialize(db.serialize())
  const after = client(api(restored), user.cookie)
  const select = { id: source.id, version: 2, from: 1 }
  expect(total(await after.call<Dataset>("revisions/read", select))).toBe(42.5)
  const rollback = await after.call<RevisionPreview>("revisions/restore", select)
  const latest = await after.call<Dataset>("revisions/publish", { ...select, previewId: rollback.id })
  expect(total(latest)).toBe(42.5)
  expect(latest.version).toBe(3)
  const history = await after.call<History>("revisions/history", { id: source.id, version: 3 })
  expect(history.versions.map((v) => v.version)).toEqual([3, 2, 1])
  await after.call("dataset/delete", { id: source.id, version: 3 })
  expect(restored.query("SELECT COUNT(*) n FROM model_versions").get()).toEqual({ n: 0 })
})

test("团队编辑提交审批，所有者可批准，外部空间和提案人不能越权发布", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  const owner = client(route)
  const editor = client(route)
  const outsider = client(route)
  await owner.register("owner")
  await editor.register("editor")
  await outsider.call("auth/session")
  await owner.call("spaces/create", { name: "物流" })
  await editor.call("spaces/join", await owner.call("spaces/invite", { role: "editor" }))
  const source = await owner.call<Dataset>("import", freight)
  const target = { id: source.id, version: 1 }
  const metric = { ...source.model.metrics[0], agg: "avg" }
  const preview = await editor.call<RevisionPreview>("revisions/preview", { ...target, metric })
  expect(preview.approval).toBeTrue()
  const publish = { ...target, previewId: preview.id }
  await outsider.call("revisions/publish", publish, 404)
  await editor.call("revisions/publish", publish, 403)
  await editor.call("metric", { ...target, metric }, 403)
  await editor.call("revisions/propose", publish)
  const history = await owner.call<History>("revisions/history", target)
  expect(history.proposals[0].id).toBe(preview.id)
  expect(total(await owner.call<Dataset>("revisions/publish", publish))).toBe(21.25)
})

test("三个文件可绑定干净的同构工作区，映射孤儿引用、语义不一致与公式均定位原文件", () => {
  const fresh = fromSheet(freight)
  const actor = { userId: "t", spaceId: "test", role: "owner" as const, guest: true }
  const files = { model: exportModel(fresh), ontology: exportOntology(fresh), mapping: exportMapping(fresh) }
  const imported = previewBundle(files, fromSheet({ ...freight, name: "新空间" }), actor)
  expect(execute(imported, { metric: "sum_c2", filters: [] }).total).toBe(42.5)
  expect(exportModel(imported)).toBe(files.model)
  expect(() =>
    previewBundle({ ...files, mapping: files.mapping.replace("data.c2", "data.missing") }, fresh, actor),
  ).toThrow(/mapping.yaml.*concept_mappings/)
  expect(() =>
    previewBundle({ ...files, ontology: files.ontology.replace("OneToOne", "ManyToOne") }, fresh, actor),
  ).toThrow(/ontology.yaml.*multiplicity/)
  expect(() =>
    previewBundle({ ...files, model: files.model.replace("SUM(data.c2)", "SUM(data.c2) + 2") }, fresh, actor),
  ).toThrow(/model.yaml.*metrics/)
})

test("预览列出受影响的看板，旧问答和已固定卡片保持原口径", async () => {
  using db = new Database(":memory:", { strict: true })
  const user = client(api(db))
  await user.call("auth/session")
  const source = await user.call<Dataset>("import", freight)
  const target = { id: source.id, version: 1 }
  const result = await user.call<Result>("ask", { ...target, question: "运费合计" })
  await user.call("board/pin", {
    ...target,
    question: "运费合计",
    name: "物流成本",
    plan: result.item.answer.plan,
  })
  const preview = await user.call<RevisionPreview>("revisions/preview", {
    ...target,
    metric: { ...source.model.metrics[0], agg: "avg" },
  })
  expect(preview.affected).toEqual(["物流成本"])
  await user.call("revisions/publish", { ...target, previewId: preview.id })
  const old = await user.call<Entry[]>(`thread?id=${result.thread}`)
  expect(old[0].version).toBe(1)
  expect(old[0].answer.total).toBe(42.5)
  expect((await user.call<Workspace>("workspace")).board[0].answer.total).toBe(42.5)
})

test("失去编辑资格的成员提交的旧提案不能生效", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  const owner = client(route)
  const editor = client(route)
  await owner.register("review")
  const account = await editor.register("contributor")
  await owner.call("spaces/create", { name: "审核组" })
  await editor.call("spaces/join", await owner.call("spaces/invite", { role: "editor" }))
  const source = await owner.call<Dataset>("import", freight)
  const target = { id: source.id, version: 1 }
  const proposal = await editor.call<RevisionPreview>("revisions/preview", {
    ...target,
    metric: { ...source.model.metrics[0], agg: "avg" },
  })
  const body = { ...target, previewId: proposal.id }
  await editor.call("revisions/propose", body)
  await owner.call("spaces/remove", { id: account.user.id })
  await owner.call("revisions/publish", body, 409)
})

test("字段别名冲突和未支持的扩展提示具体文档路径", () => {
  const model = fromSheet(freight)
  const actor = { userId: "t", spaceId: "test", role: "owner" as const, guest: true }
  const yaml = exportModel(model)
  expect(() =>
    previewBundle(
      { model: yaml.replace("display_name: 编号", "display_name: 编号\n        ai_context: {synonyms: [运费]}") },
      model,
      actor,
    ),
  ).toThrow(/model.yaml.*fields\/0\/ai_context/)
  expect(() =>
    previewBundle({ model: yaml.replace("vendor_name: CHATBI", "vendor_name: OTHER") }, model, actor),
  ).toThrow(/model.yaml.*metrics\/0\/nonportable_extensions/)
})

test("六笔订单关联客户后，通过三份导出文件在另一空间重建相同口径", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  const source = client(route)
  const target = client(route)
  async function linked(user: ReturnType<typeof client>) {
    await user.call("auth/session")
    async function upload(name: string) {
      const text = await Bun.file(new URL(`../docs/prompts/fixtures/${name}.csv`, import.meta.url)).text()
      const [columns, ...rows] = text
        .trim()
        .split(/\r?\n/)
        .map((r) => r.split(","))
      return user.call<Dataset>("import", { name, columns, rows })
    }
    const customers = await upload("客户")
    const orders = await upload("订单")
    const input = { id: orders.id, version: orders.version }
    const preview = await user.call<RevisionPreview>("revisions/preview", {
      ...input,
      link: { source: customers.id, version: customers.version, field: "c3", key: "c1" },
    })
    return user.call<Dataset>("revisions/publish", { ...input, previewId: preview.id })
  }
  const original = await linked(source)
  const fresh = await linked(target)
  const input = { id: original.id, version: original.version }
  const metric = { ...original.model.metrics[0], aliases: ["成交收入"] }
  const proposal = await source.call<RevisionPreview>("revisions/preview", { ...input, metric })
  const model = await source.call<Dataset>("revisions/publish", { ...input, previewId: proposal.id })
  async function bundle(user: ReturnType<typeof client>, id: string) {
    const files = await Promise.all(
      ["model", "ontology", "mapping"].map(async (kind) => {
        const result = await user.call<{ yaml: string }>(`export?id=${id}&kind=${kind}`)
        return [kind, result.yaml]
      }),
    )
    return Object.fromEntries(files)
  }
  const files = await bundle(source, model.id)
  const publish = { id: fresh.id, version: fresh.version }
  const preview = await target.call<RevisionPreview>("revisions/preview", { ...publish, files })
  const rebuilt = await target.call<Dataset>("revisions/publish", { ...publish, previewId: preview.id })
  expect(await bundle(target, rebuilt.id)).toEqual(files)
  expect(rebuilt.model.metrics[0].aliases).toEqual(["成交收入"])
  const plan = {
    metric: "sum_c6",
    filters: [],
    group: "dim_2.c2",
    start: "2026-01-01",
    end: "2026-02-28",
    compare: "year" as const,
  }
  const result = execute(rebuilt.model, plan)
  expect(result.total).toBe(450)
  expect(result.previous).toBe(300)
  expect(result.rows.map((r) => [r.label, r.value])).toEqual([
    ["华东", 400],
    ["华南", 50],
  ])
  expect(result.rows).toEqual(execute(model.model, plan).rows)
})
