import { Database } from "bun:sqlite"
import type { Session } from "../shared/session"
import type { Dataset, Result } from "../shared/app"
import type { OntologyEvidence } from "../shared/ontology"
import type { RevisionPreview } from "../shared/revisions"
import { api } from "../server/api"
import { expect, test } from "bun:test"
import type { Model, Plan } from "../shared/model"
import { askOntology, ontologyEvidence, ontologyContext, resolvePath } from "../server/ontology-reasoning"
import { seed } from "../server/seed"
import { execute } from "../server/query"

function chain(): Model {
  return {
    name: "订单归属",
    tables: [
      {
        id: "orders",
        label: "订单",
        key: "id",
        fields: [
          { id: "id", label: "订单编号", type: "text" },
          { id: "client", label: "客户编号", type: "text" },
          { id: "amount", label: "实付金额", type: "number" },
        ],
        rows: [
          { id: "01", client: "C1", amount: 25 },
          { id: "02", client: "C1", amount: 45 },
          { id: "03", client: "C2", amount: 35 },
          { id: "04", client: null, amount: 50 },
        ],
      },
      {
        id: "clients",
        label: "客户",
        key: "id",
        fields: [
          { id: "id", label: "客户编号", type: "text" },
          { id: "office", label: "门店编号", type: "text" },
        ],
        rows: [
          { id: "C1", office: "A" },
          { id: "C2", office: "B" },
        ],
      },
      {
        id: "offices",
        label: "门店",
        key: "id",
        fields: [
          { id: "id", label: "门店编号", type: "text" },
          { id: "area", label: "地区", type: "text", aliases: ["大区"] },
        ],
        rows: [
          { id: "A", area: "华东" },
          { id: "B", area: "华南" },
        ],
      },
    ],
    relations: [
      { from: "orders", field: "client", to: "clients", key: "id" },
      { from: "clients", field: "office", to: "offices", key: "id" },
    ],
    metrics: [
      {
        id: "revenue",
        label: "销售额",
        agg: "sum",
        unit: "元",
        field: "amount",
        table: "orders",
        aliases: ["GMV"],
      },
    ],
  }
}
const plan: Plan = { metric: "revenue", group: "offices.area", filters: [] }

test("两跳路径的基数审计与实际查询一致，空外键不丢订单", () => {
  const model = chain()
  const trail = resolvePath(model, "orders", "offices")
  expect(trail).toEqual(model.relations)
  const data = execute(model, plan)
  expect(data.total).toBe(155)
  expect(data.rows.some((r) => r.label === "华东" && r.value === 70)).toBeTrue()
  const evidence = ontologyEvidence(model, plan)
  expect(evidence.paths[0].links.map((l) => [l.matched, l.empty, l.unique])).toEqual([
    [3, 1, 2],
    [2, 0, 2],
  ])
  expect(evidence.metrics[0].formula).toBe("SUM(orders.amount)")
  const result = askOntology(model, "为什么 GMV 可以按大区分析？")
  expect(result?.ontology?.kind).toBe("explanation")
  expect(result?.ontology?.paths[0].links).toHaveLength(2)
  expect(result?.summary).toContain("门店")
})

test("拒绝无路径、反向扇出、多条路径、悬空外键、空主键和类型冲突", () => {
  const model = chain()
  expect(() => resolvePath(model, "clients", "orders")).toThrow("没有唯一")
  const diamond = chain()
  diamond.relations.push({ from: "orders", to: "offices", field: "client", key: "id" })
  expect(() => resolvePath(diamond, "orders", "offices")).toThrow("没有唯一")
  const orphan = chain()
  orphan.tables[0].rows[0].client = "未知"
  expect(() => resolvePath(orphan, "orders", "clients")).toThrow("外键")
  const ambiguous = chain()
  ambiguous.tables[1].rows[0].id = "C2"
  expect(() => resolvePath(ambiguous, "orders", "clients")).toThrow("主键不唯一")
  const missing = chain()
  missing.tables[2].rows[0].id = null
  expect(() => resolvePath(missing, "orders", "offices")).toThrow("主键")
  const type = chain()
  type.tables[1].fields[1].type = "number"
  expect(() => resolvePath(type, "orders", "offices")).toThrow("类型")
})

test("语义问题解释指标、别名与路径，普通求值、归因与同比查询留给分析引擎", () => {
  const model = seed()
  expect(askOntology(model, "毛利率怎么算？")?.ontology?.metrics[0].formula).toContain("SUM(orders.profit)")
  expect(askOntology(model, "客户数是什么口径")?.summary).toContain("去重")
  expect(askOntology(model, "它的计算公式是什么？", { metric: "revenue", filters: [] })?.summary).toContain(
    "实付金额",
  )
  expect(askOntology(model, "订单和客户之间如何关联")?.ontology?.paths[0].to).toBe("客户")
  expect(askOntology(model, "销售额可以按哪些维度分析")?.ontology?.paths.some((p) => p.to === "商品")).toBeTrue()
  expect(askOntology(model, "为什么销售额下降了")).toBeUndefined()
  expect(askOntology(model, "按地区看销售额")).toBeUndefined()
  expect(askOntology(model, "去年销售额同比是多少")).toBeUndefined()
  expect(askOntology(model, "统计订单和客户数")).toBeUndefined()
})

test("仅使用已投影模型，不把行数据、水位、样例值或自定义描述送给模型", () => {
  const model = chain()
  model.metrics[0].description = "内部备注"
  model.tables[2].fields = model.tables[2].fields.filter((f) => f.id !== "area")
  const context = JSON.stringify(ontologyContext(model))
  expect(context).toContain("GMV")
  expect(context).not.toContain("地区")
  expect(context).not.toContain("华东")
  expect(context).not.toContain("内部备注")
  expect(context).not.toContain("C1")
  expect(() => ontologyEvidence(model, plan)).toThrow("字段")
  expect(() => askOntology(model, "销售额如何按地区分析？")).toThrow("字段")
})

test("主聊天、路径检查和行列权限共享同一条两跳关系", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  function session(name: string) {
    let cookie = ""
    async function call<T>(path: string, body?: unknown): Promise<T> {
      const res = await route(
        new Request(`http://localhost/api/${path}`, {
          method: body ? "POST" : "GET",
          headers: { cookie, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      )
      const value = await res.json()
      expect(res.status, `${path}: ${value.error ?? ""}`).toBe(200)
      cookie = res.headers.get("Set-Cookie")?.split(";")[0] ?? cookie
      return value
    }
    async function register() {
      await call("auth/session")
      return call<Session>("auth/register", { email: `${name}@example.test`, password: "ontology-only-2026" })
    }
    return { call, register }
  }
  const owner = session("curator")
  const reader = session("reader")
  await owner.register()
  const member = await reader.register()
  await owner.call("spaces/create", { name: "经营分析" })
  await reader.call("spaces/join", await owner.call("spaces/invite", { role: "viewer" }))
  const data = await owner.call<Dataset>("import", {
    name: "订单",
    columns: ["订单编号", "客户编号", "销售额", "毛利润"],
    rows: [
      ["O1", "C1", 15, 3],
      ["O2", "C1", 30, 5],
      ["O3", "C2", 20, 1],
    ],
  })
  const customers = await owner.call<Dataset>("import", {
    name: "客户",
    columns: ["客户编号", "门店编号"],
    rows: [
      ["C1", "A"],
      ["C2", "B"],
    ],
  })
  const branches = await owner.call<Dataset>("import", {
    name: "门店",
    columns: ["门店编号", "地区"],
    rows: [
      ["A", "华东"],
      ["B", "华南"],
    ],
  })
  async function attach(parent: Dataset, from: string, source: Dataset) {
    const input = { id: parent.id, version: parent.version }
    const draft = await owner.call<RevisionPreview>("revisions/preview", {
      ...input,
      link: { from, source: source.id, field: "c2", key: "c1", version: 1 },
    })
    return owner.call<Dataset>("revisions/publish", { ...input, previewId: draft.id })
  }
  const added = await attach(data, "data", customers)
  const complete = await attach(added, "dim_2", branches)
  const input = { id: complete.id, version: complete.version }
  const question = "为什么销售额可以按地区分析？"
  const before = await owner.call<OntologyEvidence>("ontology/reason", { ...input, question })
  expect(before.paths[0].links.map((p) => p.matched)).toEqual([3, 2])
  await owner.call("access/set", {
    id: member.user.id,
    dataset: input.id,
    version: input.version,
    hidden: ["data.c4"],
    filter: { field: "dim_3.c2", value: "华南" },
  })
  const visible = await reader.call<OntologyEvidence>("ontology/reason", { ...input, question })
  expect(visible.paths[0].links.map((p) => p.matched)).toEqual([1, 1])
  const list = await reader.call<OntologyEvidence>("ontology/reason", { ...input, question: "有哪些指标？" })
  expect(JSON.stringify(list)).not.toContain("毛利")
  const answer = await reader.call<Result>("ask", { ...input, question })
  expect(answer.item.answer.ontology?.paths).toEqual(visible.paths)
  const regular = await reader.call<Result>("ask", { ...input, question: "按地区看销售额" })
  expect(regular.item.answer.total).toBe(20)
  expect(regular.item.answer.ontology?.paths[0].links.map((l) => l.matched)).toEqual([1, 1])
})

test("函数依赖按可见行验证，支持、冲突、空值和跨表证据不能提升为新关联", () => {
  const model = seed()
  const proof = askOntology(model, "城市能唯一确定地区吗？")?.ontology
  expect(proof?.dependency).toMatchObject({ status: "supported", matched: 1600, empty: 0, conflicts: 0 })
  expect(askOntology(model, "地区能唯一确定城市吗？")?.ontology?.dependency).toMatchObject({
    status: "conflict",
    conflicts: 7,
  })
  expect(JSON.stringify(proof)).not.toContain("南京")
  const linked = askOntology(chain(), "orders.client 能唯一确定 offices.area 吗？")?.ontology
  expect(linked?.dependency).toMatchObject({ status: "incomplete", matched: 3, empty: 1, conflicts: 0 })
  expect(linked?.paths.some((path) => path.links.length === 2)).toBeTrue()
  expect(() => askOntology(model, "城市能唯一确定未知字段吗？")).toThrow("字段")
  expect(model.relations).toHaveLength(2)
})
