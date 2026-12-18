import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { api } from "../server/api"
import { askOntology, ontologyContext } from "../server/ontology-reasoning"
import { seed } from "../server/seed"
import { QueryClarification } from "../shared/intent"
import type { Result } from "../shared/app"
import type { Model } from "../shared/model"
import type { OntologyEvidence } from "../shared/ontology"
import type { Session } from "../shared/session"

function fixture(): Model {
  return {
    name: "门店归属",
    tables: [
      {
        id: "sales",
        label: "销售",
        key: "id",
        fields: [
          { id: "id", label: "流水号", type: "text" },
          { id: "store", label: "网点", type: "text" },
          { id: "area", label: "片区", type: "text" },
          { id: "value", label: "实收", type: "number" },
        ],
        rows: [
          { id: "01", store: "A", area: "x", value: 35 },
          { id: "02", store: "A", area: "x", value: 40 },
          { id: "03", store: "B", area: "z", value: 13 },
          { id: "04", store: "A", area: "y", value: 23 },
        ],
      },
      {
        id: "stores",
        label: "门店",
        key: "id",
        fields: [
          { id: "id", label: "门店编号", type: "text" },
          { id: "city", label: "城市", aliases: ["地市"], type: "text" },
        ],
        rows: [
          { id: "A", city: "临安" },
          { id: "B", city: "开封" },
          { id: "C", city: "临安" },
        ],
      },
      {
        id: "areas",
        label: "片区表",
        key: "id",
        fields: [
          { id: "id", label: "片区编号", type: "text" },
          { id: "zone", label: "大区", type: "text" },
        ],
        rows: [
          { id: "x", zone: "东区" },
          { id: "y", zone: "东区" },
          { id: "z", zone: "中区" },
        ],
      },
    ],
    relations: [
      { from: "sales", field: "store", to: "stores", key: "id" },
      { from: "sales", field: "area", to: "areas", key: "id" },
    ],
    metrics: [{ id: "revenue", table: "sales", field: "value", label: "销售额", unit: "元", agg: "sum" }],
  }
}

test("跨分支层级逐段独立核对，首尾可归并仍可在中间层出现实际冲突", () => {
  const model = fixture()
  const q = "检查层级：地市 → 片区 → 大区"
  const proof = askOntology(model, q)?.ontology
  expect(proof?.hierarchy?.status).toBe("conflict")
  expect(proof?.hierarchy?.steps).toMatchObject([
    {
      source: "城市",
      target: "片区",
      scope: "销售",
      matched: 4,
      conflicts: 1,
      status: "conflict",
      audit: { conflictRows: 3, examples: [{ first: 1, second: 4, rows: 3 }] },
    },
    {
      source: "片区",
      target: "大区",
      scope: "销售",
      matched: 4,
      status: "supported",
      audit: { reverseConflicts: 1, reverseDistinct: 2 },
    },
  ])
  expect(proof?.hierarchy?.endpoints).toMatchObject({ source: "城市", target: "大区", status: "supported" })
  expect(proof?.paths.map((p) => [p.from, p.to])).toEqual([
    ["销售", "门店"],
    ["销售", "销售"],
    ["销售", "片区表"],
  ])
  expect(proof?.summary).toContain("片区")
  for (const value of ["临安", "开封", "东区", "中区"]) {
    expect(JSON.stringify(proof)).not.toContain(value)
    expect(JSON.stringify(ontologyContext(model))).not.toContain(value)
  }
  expect(model.relations).toHaveLength(2)
})

test("显式事实表限制证据范围。重复与空白按可见行计数，无法反向扇出", () => {
  const model = fixture()
  const pair = "地市能唯一确定门店编号吗？"
  expect(askOntology(model, pair)?.ontology?.dependency).toMatchObject({
    status: "conflict",
    scope: "门店",
    matched: 3,
  })
  expect(askOntology(model, `以销售为粒度，${pair}`)?.ontology?.dependency).toMatchObject({
    status: "supported",
    scope: "销售",
    matched: 4,
    distinct: 2,
  })
  expect(() => askOntology(model, "以门店为粒度，城市能唯一确定片区吗？")).toThrow("没有唯一")
  model.tables[0].rows[1].store = null
  model.tables[0].rows[2].area = null
  model.tables[0].rows[3].area = null
  model.tables[1].rows[0].city = "  "
  const check = askOntology(model, "城市可以上卷到片区吗？")?.ontology?.dependency
  expect(check).toMatchObject({
    matched: 0,
    empty: 4,
    status: "incomplete",
    audit: { missingSource: 2, missingTarget: 1, missingBoth: 1 },
  })
  expect(JSON.stringify(check)).not.toContain("临安")
})

test("空值逐段隔离，首尾可配对不代表整条链已有证据", () => {
  const model = fixture()
  model.tables[0].rows[3].area = null
  const proof = askOntology(model, "网点 -> 片区 -> 城市 的层级成立吗")?.ontology?.hierarchy
  expect(proof?.status).toBe("incomplete")
  expect(proof?.steps.map((s) => s.empty)).toEqual([1, 1])
  expect(proof?.endpoints).toMatchObject({ matched: 4, empty: 0, status: "supported" })
})

function clarifiedProofs(model: Model, question: string) {
  try {
    askOntology(model, question)
  } catch (failure) {
    expect(failure).toBeInstanceOf(QueryClarification)
    if (!(failure instanceof QueryClarification)) throw failure
    return failure.choices.map((choice) => askOntology(model, choice)?.ontology?.dependency)
  }
  throw new Error(`没有请用户澄清问题「${question}」`)
}

test("两个可用事实表或重名字段时返回可执行消歧选择，拒绝隐藏或重复层级", () => {
  const model = fixture()
  model.tables.push({ ...model.tables[0], id: "refunds", label: "退款", rows: model.tables[0].rows.slice(0, 1) })
  model.relations.push(...model.relations.map((r) => ({ ...r, from: "refunds" })))
  for (const question of ["城市能唯一确定大区吗？", "网点能唯一确定城市吗？"]) {
    expect(clarifiedProofs(model, question).map((proof) => proof?.matched)).toEqual([4, 1])
  }
  expect(() => askOntology(model, "检查层级：城市 → 隐藏列 → 大区")).toThrow("字段")
  expect(() => askOntology(model, "以隐藏表为粒度，城市能唯一确定大区吗？")).toThrow("实体")
  expect(() => askOntology(model, "检查层级：城市 → 门店编号 → 地市")).toThrow("不同")
  expect(() => askOntology(model, "检查层级：城市 → → 大区")).toThrow("字段")
  expect(() => askOntology(model, "今年城市能唯一确定大区吗？")).toThrow("字段")
})

test("本体接口与对话在真实受限成员权限下使用同一投影，反例不含未授权数据", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  function client() {
    let cookie = ""
    return async <T>(path: string, body?: unknown, status = 200): Promise<T> => {
      const response = await route(
        new Request(`http://localhost/api/${path}`, {
          method: body ? "POST" : "GET",
          headers: { cookie, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      )
      expect(response.status, path).toBe(status)
      cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie
      return response.json()
    }
  }
  const owner = client()
  const reader = client()
  await owner("auth/session")
  await reader("auth/session")
  await owner("auth/register", { email: "owner@example.test", password: "hierarchy-test-2026" })
  const member = await reader<Session>("auth/register", {
    email: "viewer@example.test",
    password: "hierarchy-test-2026",
  })
  await owner("spaces/create", { name: "分区经营" })
  await reader("spaces/join", await owner("spaces/invite", { role: "viewer" }))
  await owner("access/set", {
    id: member.user.id,
    dataset: "retail",
    version: 1,
    hidden: ["products.price"],
    filter: { field: "customers.region", value: "华东" },
  })
  const input = { id: "retail", version: 1, question: "以订单为粒度，检查层级：买家编号 → 城市 → 地区" }
  const direct = await reader<OntologyEvidence>("ontology/reason", input)
  const answer = await reader<Result>("ask", input)
  expect(answer.item.answer.ontology).toEqual(direct)
  const retail = seed()
  const east = retail.tables[1].rows.filter((r) => r.region === "华东").map((r) => r.id)
  const total = retail.tables[0].rows.filter((r) => east.includes(r.customer_id)).length
  expect(total).toBeGreaterThan(0)
  expect(direct.hierarchy?.status).toBe("supported")
  expect(direct.hierarchy?.steps.map((step) => step.matched)).toEqual([total, total])
  expect(direct.hierarchy?.steps[1].audit?.reverseDistinct).toBe(1)
  expect(JSON.stringify(direct)).not.toContain("华东")
  const hidden = { ...input, question: "检查层级：货品编号 → products.price → 品类" }
  await reader("ontology/reason", hidden, 400)
  await reader("ask", hidden, 400)
})

test("从上级下钻和从下级上卷按相同方向核对，零值有效，空白跳过", () => {
  const model = fixture()
  const answer = askOntology(model, "请检查一下城市是否能上卷到大区？")?.ontology?.dependency
  expect(answer).toMatchObject({ source: "城市", target: "大区", status: "supported" })
  expect(askOntology(model, "大区能否下钻到城市？")?.ontology?.dependency).toEqual(answer)
  expect(askOntology(model, "大区是否函数依赖于城市？")?.ontology?.dependency).toEqual(answer)
  model.tables[0].rows[0].value = 0
  model.tables[0].rows[1].value = 0
  expect(askOntology(model, "实收是否可以唯一确定片区？")?.ontology?.dependency).toMatchObject({
    status: "supported",
    distinct: 3,
    matched: 4,
  })
  model.tables[0].rows[3].value = null
  const proof = askOntology(model, "检查层级：网点 → 实收 → 片区")?.ontology?.hierarchy
  expect(proof?.status).toBe("conflict")
  expect(proof?.steps.map((step) => step.status)).toEqual(["incomplete", "incomplete"])
  expect(proof?.endpoints).toMatchObject({ status: "conflict", conflicts: 1, matched: 4 })
})

test("字段间未指定依赖方向时提供两个可执行问题，不默认按提问顺序", () => {
  const model = seed()
  expect(clarifiedProofs(model, "城市与地区是否存在函数依赖？").map((proof) => proof?.status)).toEqual([
    "supported",
    "conflict",
  ])
})

test("检查多级依赖保持在同一粒度，字段按物理路径定位，超过五级时拒绝", () => {
  const model = seed()
  const proof = askOntology(model, "检查层级：订单编号 → 买家编号 → 客户编号 → 城市 → 地区")?.ontology?.hierarchy
  expect(proof?.steps.map((step) => step.scope)).toEqual(["订单", "订单", "订单", "订单"])
  expect(proof?.steps[2]).toMatchObject({
    matched: 13035,
    audit: { sourceRef: "customers.id", targetRef: "customers.city" },
  })
  expect(proof?.endpoints.status).toEqual("supported")
  expect(() => askOntology(model, "检查层级：订单编号 → 买家编号 → 客户编号 → 城市 → 地区 → 渠道")).toThrow("5")
})
