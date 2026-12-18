import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { seed } from "../server/seed"
import { ask, execute, planSchema, QueryClarification, validateProposal } from "../server/query"
import { factSheet, respond } from "../server/assistant"
import { options, recommend } from "../shared/visual"
import type { Model, Plan } from "../shared/model"

const retail = seed()
const request = (q: string, previous?: Plan) => ask(retail, q, previous, { mode: "rules" })
const base = "今年按地区和渠道交叉看销售额同比"
const model: Model = {
  ...retail,
  tables: [
    {
      ...retail.tables[0],
      rows: [
        { id: "p1", date: "2025-01-01", channel: "停用", customer_id: "B", amount: 45, profit: 10 },
        { id: "p2", date: "2025-02-28", channel: "分销", customer_id: "A", amount: 60, profit: 18 },
        { id: "c1", date: "2026-01-01", channel: "直营", customer_id: "A", amount: 30, profit: 5 },
        { id: "c2", date: "2026-01-03", channel: "直营", customer_id: "A", amount: 20, profit: 7 },
        { id: "c3", date: "2026-01-12", channel: "分销", customer_id: "A", amount: 110, profit: 4 },
        { id: "c4", date: "2026-02-01", channel: "直营", customer_id: "C", amount: 0, profit: -5 },
        { id: "c5", date: "2026-02-28", channel: null, customer_id: "C", amount: 5, profit: 0 },
      ],
      fields: retail.tables[0].fields.filter((f) => !["product_id", "quantity"].includes(f.id)),
    },
    {
      ...retail.tables[1],
      fields: retail.tables[1].fields.filter((f) => ["id", "region"].includes(f.id)),
      rows: [
        { id: "A", region: "华东" },
        { id: "B", region: "西南" },
        { id: "C", region: "华南" },
      ],
    },
  ],
  relations: [retail.relations[0]],
}
const plan: Plan = {
  metric: "revenue",
  filters: [],
  group: "customers.region",
  pivot: "orders.channel",
  start: "2026-01-01",
  end: "2026-02-28",
  compare: "year",
}

test("二维透视复算行列与总计，区分空标签、零值、无记录、消失分组", () => {
  const answer = execute(model, plan)
  expect(answer.total).toBe(165)
  expect(answer.previous).toBe(105)
  const grid = answer.pivot
  expect(grid?.rows.map((r) => [r.label, r.value, r.previous])).toEqual([
    ["华东", 160, 60],
    ["华南", 5, null],
    ["西南", null, 45],
  ])
  expect(grid?.columns.map((r) => [r.key, r.value, r.previous])).toEqual([
    ["分销", 110, 60],
    ["直营", 50, null],
    [null, 5, null],
    ["停用", null, 45],
  ])
  expect(grid?.cells[1].map((c) => c.value)).toEqual([null, 0, 5, null])
  expect(grid?.cells[2][3]).toEqual({ value: null, previous: 45 })
  expect(grid?.cells[0][0]).toEqual({ value: 110, previous: 60 })
  expect(answer.params).toEqual(["2026-01-01", "2026-02-28", "2025-01-01", "2025-02-28"])
  expect(answer.sql).toContain("GROUP BY period, category, series")
  expect(answer.sql).not.toContain("华南")
  expect(answer.visual).toBe("matrix")
})

test("客户去重、平均值、比率均按事实表重新汇总，分母为零留空", () => {
  const people = execute(model, { ...plan, metric: "buyers" })
  expect(people.pivot?.columns.reduce((s, c) => s + (c.value ?? 0), 0)).toBe(4)
  expect(people.total).toBe(2)
  expect(people.pivot?.additive).toBe(false)
  expect(options(people)).not.toContain("stacked")
  const avg = execute(model, { ...plan, metric: "avg_order" })
  expect(avg.total).toBe(33)
  expect(avg.pivot?.rows[0].value).toBeCloseTo(160 / 3)
  const margin = execute(model, { ...plan, metric: "_margin" })
  expect(margin.total).toBeCloseTo((100 * 11) / 165)
  expect(margin.pivot?.rows.find((r) => r.label === "华东")?.value).toBe(10)
  const x = margin.pivot?.columns.findIndex((c) => c.label === "直营") ?? -1
  expect(margin.pivot?.cells[1][x].value).toBeNull()
  expect(() =>
    execute(model, {
      ...plan,
      metric: "_margin",
      ratio: { numerator: "avg_order", denominator: "revenue", scale: 100, label: "毛利率" },
    }),
  ).toThrow("定义")
})

test("跨表自然语言、单元格真值、换轴、继承和移除维度", async () => {
  const a = await request(base)
  expect(a.total).toBe(5261240.6)
  expect(a.previous).toBe(4200891)
  expect(a.pivot?.rows).toHaveLength(7)
  expect(a.pivot?.columns).toHaveLength(5)
  expect(a.pivot?.cells[0][0].value).toBe(512016.9)
  expect(factSheet(a).join(" ")).toContain("华东 × 天猫")
  expect(recommend(a)).toBe("matrix")
  expect(options(a)).toEqual(["matrix", "stacked", "grouped"])
  expect(planSchema.parse(a.plan).pivot).toBe("orders.channel")
  const transposed = await request("行列互换", a.plan)
  expect(transposed.pivot?.row).toBe("渠道")
  expect(transposed.pivot?.cells[0][0]).toEqual(a.pivot?.cells[0][0])
  const changed = await request("改成毛利润", a.plan)
  expect(changed.pivot?.columns).toHaveLength(5)
  expect(changed.metric.label).toBe("毛利润")
  const east = await request("只看华东", a.plan)
  expect(east.plan.group).toBe("orders.channel")
  expect(east.pivot).toBeUndefined()
  expect(east.rows.find((r) => r.label === "天猫")?.value).toBe(512016.9)
  expect((await request("取消透视", a.plan)).plan.pivot).toBeUndefined()
  expect((await request("今年按地区×品类看毛利率")).pivot?.columns).toHaveLength(6)
  expect((await request("今年按品类和渠道交叉统计客户数")).total).toBe(1578)
  expect((await request("今年按地区和渠道做销售额透视表")).total).toBe(a.total)
})

test("时间交叉逐月按同期对齐，筛选值作为绑定参数，语义证据覆盖两个轴", async () => {
  const time = await request("今年各渠道每月销售额同比")
  expect(time.pivot?.rows).toHaveLength(11)
  expect(time.pivot?.row).toBe("月")
  expect(time.pivot?.rows[0].label).toBe("2026-01")
  expect(time.pivot?.cells[0][0].previous).toBe((await request("2025年1月天猫销售额")).total)
  using db = new Database(":memory:")
  const a = await respond({
    db,
    model: retail,
    question: "今年天猫按地区×品类统计销售额，用热力图展示",
    mode: "data",
    preview: true,
    space: "retail",
    signal: AbortSignal.timeout(5000),
    history: [],
  })
  expect(a.params).toContain("天猫")
  expect(a.sql).not.toContain("天猫")
  expect(a.visual).toBe("matrix")
  expect(a.ontology?.paths.map((v) => v.to).sort()).toEqual(["商品", "客户", "订单"])
})

test("拒绝不可核验的模型改写、歧义、越权、超大透视和错误口径", async () => {
  const proposal = { op: "setMetric", metric: "销售额", wording: "今年按地区看销售额同比" } as const
  expect(() => validateProposal(retail, base, proposal)).toThrow("条件")
  await expect(request("按地区和渠道分析销售额")).rejects.toThrow(QueryClarification)
  await expect(request("按地区渠道品类交叉看销售额")).rejects.toThrow("两个")
  for (const invalid of [
    { pivot: "customers.region" },
    { pivot: "orders.amount" },
    { pivot: "missing.c" },
    { limit: 1 },
    { measures: ["revenue", "avg_order"] },
    { group: undefined },
    { rankBy: "delta" as const },
    { pivot: "customers.id" },
  ]) {
    expect(() => execute(retail, { ...plan, ...invalid })).toThrow()
  }
  const restricted = {
    ...model,
    tables: [
      { ...model.tables[0], fields: model.tables[0].fields.filter((f) => f.id !== "channel") },
      model.tables[1],
    ],
  }
  expect(() => execute(restricted, plan)).toThrow("字段")
})

test("固定一条轴后缩为另一维，替换列维度仍保留原行和同比", async () => {
  const a = await request(base)
  const row = await request("再增加一个筛选条件，地区为华东", a.plan)
  expect(row.plan.group).toBe("orders.channel")
  expect(row.plan.pivot).toBeUndefined()
  const col = await request("再增加一个筛选条件，渠道为天猫", a.plan)
  expect(col.plan.group).toBe("customers.region")
  expect(col.plan.pivot).toBeUndefined()
  expect((await request("把渠道换成品类", a.plan)).plan).toMatchObject({
    group: "customers.region",
    pivot: "products.category",
    compare: "year",
  })
  expect((await request("今年按月分渠道统计销售额")).plan).toMatchObject({
    grain: "month",
    pivot: "orders.channel",
  })
  expect((await request("2025年1月按品类和渠道交叉分析销售额同比")).warning).toContain("对比期")
  await expect(request("2025年7月至12月按年按地区销售额环比")).rejects.toThrow("逐格对齐")
})

test("时间序列只对连续时间轴推荐多线图，自然语言可切换到堆叠图与热力图", async () => {
  const time = await request("今年按月分渠道统计销售额")
  expect(time.visual).toBe("multiLine")
  expect(options(time)).toContain("stacked")
  const sparse = execute(model, {
    ...plan,
    start: "2025-01-01",
    group: undefined,
    grain: "month",
    compare: undefined,
  })
  expect(options(sparse)).not.toContain("multiLine")
  expect(options(sparse)).not.toContain("stacked")
  using db = new Database(":memory:")
  const args = { model: retail, db, preview: true, space: "test", signal: AbortSignal.timeout(5000), history: [] }
  const a = await respond({ ...args, question: "今年按地区和渠道看销售额，用交叉热力图展示" })
  expect(a.visual).toBe("matrix")
  const b = await respond({ ...args, previous: a.plan, question: "换成堆叠图" })
  expect(b.visual).toBe("stacked")
  expect(b.plan).toEqual(a.plan)
  await expect(respond({ ...args, question: "按地区和渠道看客户数，用堆叠图展示" })).rejects.toThrow("不适合")
})

test("显式行列标签优先于口述顺序，重复或无效标签不能静默解释", async () => {
  const a = await request("请用渠道做列，地区作为行，帮我看下今年销售额")
  expect(a.plan).toMatchObject({ group: "customers.region", pivot: "orders.channel" })
  expect(a.pivot?.cells[0][0].value).toBe(512016.9)
  await expect(request("今年地区作为列，渠道做列，销售额")).rejects.toThrow("行维度")
  await expect(request("今年地区做列，未知字段做行，销售额")).rejects.toThrow()
})
