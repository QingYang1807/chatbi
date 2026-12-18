import { seed } from "../server/seed"
import { describe, expect, test } from "bun:test"
import { ask, execute, refreshPlan } from "../server/query"
import { fromSheet } from "../server/import"
import type { Model } from "../shared/model"
import { planMeasures } from "../server/analysis"
import { reconcile } from "../server/reconcile"
import { resolveIntent } from "../shared/intent"

async function sheet(name: string) {
  const text = await Bun.file(new URL(`../docs/prompts/fixtures/${name}.csv`, import.meta.url)).text()
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(","))
  return fromSheet({ name, columns: lines[0], rows: lines.slice(1) })
}
const source = await sheet("订单")
const dim = (await sheet("客户")).tables[0]
const model: Model = {
  ...source,
  tables: [source.tables[0], { ...dim, id: "customers" }],
  relations: [{ from: "data", field: "c3", to: "customers", key: "c1" }],
}
const base = { metric: "sum_c6", start: "2026-01-01", end: "2026-02-28", filters: [] }

describe("独立的六笔订单验收数据", () => {
  test("部分追问、移除字段和显式重置不会覆盖父状态", async () => {
    const a = await ask(model, "今年华东天猫销售额")
    const b = await ask(model, "改成毛利润", a.plan)
    const c = await ask(model, "去掉天猫限制", b.plan)
    expect([a.total, b.total, c.total, execute(model, b.plan).total]).toEqual([320, 76, 92, 76])
    expect((await ask(model, "只看京东", a.plan)).total).toBe(80)
    expect((await ask(model, "去掉地区限制", a.plan)).plan.filters).toEqual([{ field: "data.c4", value: "天猫" }])
    expect((await ask(model, "从头看全部订单量", a.plan)).total).toBe(6)
    expect(resolveIntent(b.plan, { type: "removeFilter", field: "data.c4" }, model)).toMatchObject({
      kind: "ready",
      plan: c.plan,
    })
    expect(resolveIntent(b.plan, { type: "setFilter", field: "unknown", value: "none" }, model)).toMatchObject({
      kind: "unsupported",
    })
    expect((await ask(model, "本周销售额")).plan.relative).toBe("本周")
  })
  test("销售额同比、订单数、跨组去重、客单价和比率分开控制", async () => {
    const sale = await ask(model, "2026年1至2月销售额，与去年同期比")
    expect(sale.total).toBe(450)
    expect(sale.previous).toBe(300)
    expect(sale.summary).toContain("50.0%")
    const count = await ask(model, "重新查询全量2026年1至2月订单量及去重客户数")
    expect(count.measures?.map((m) => m.total)).toEqual([4, 3])
    const ticket = await ask(model, "同期客单价与毛利率", count.plan)
    expect(ticket.measures?.[0].total).toBe(112.5)
    expect(ticket.measures?.[1].total).toBeCloseTo((100 * 97) / 450)
    const ratio = await ask(model, "今年毛利率")
    expect(ratio.total).toBeCloseTo((100 * 97) / 450)
    expect(execute(model, ratio.plan).total).toEqual(ratio.total)
    expect((await ask(model, "今年按品类统计去重客户数")).total).toBe(3)
    expect((await ask(model, "2026年1月销售额")).total).toBe(200)
    expect((await ask(model, "今年销售额最低的地区")).rows).toEqual([{ label: "华南", value: 50 }])
  })
  test("拆解、尾部合并和独立对账", async () => {
    const a = await ask(model, "今年销售额同比增量按品类拆解")
    expect(a.contribution?.rows.map((r) => [r.label, r.delta])).toEqual([
      ["数码", 220],
      ["家居", -70],
    ])
    expect(a.contribution?.delta).toBe(150)
    expect(a.contribution?.growth).toBe(50)
    const top = await ask(model, "今年销售额同比贡献按品类前1")
    expect(top.contribution?.rows[1]).toMatchObject({ label: "其他", delta: -70 })
    expect(reconcile({ total: 450, previous: 300 }, { total: 449, previous: 300 })).toEqual({
      ok: false,
      difference: 1,
      previousDifference: 0,
    })
    const why = await ask(model, "今年销售额为什么下降，按品类分析")
    expect(why.contribution?.notice).toContain("未下降")
  })
  test("订单量与客单价按两种替换顺序平均，独立总数对账", async () => {
    const change = await ask(model, "今年销售额同比变化，拆成订单量和客单价两个因素")
    expect(change.drivers).toMatchObject({
      orders: { current: 4, previous: 2, effect: 262.5 },
      ticket: { current: 112.5, previous: 150, effect: -112.5 },
      delta: 150,
      difference: 0,
    })
    expect(change.total).toBe(450)
    expect(change.previous).toBe(300)
    expect(execute(model, change.plan).drivers).toEqual(change.drivers)
    const region = await ask(model, "只看华东", change.plan)
    expect(region.drivers?.delta).toBe(300)
    expect(region.drivers?.orders.effect).toBeCloseTo(700 / 3)
    expect(region.drivers?.ticket.effect).toBeCloseTo(200 / 3)
    expect((await ask(model, "取消量价分解", change.plan)).drivers).toBeUndefined()
    const missing = {
      ...model,
      tables: [
        { ...model.tables[0], rows: model.tables[0].rows.map((r, i) => (i === 3 ? { ...r, c6: null } : r)) },
        model.tables[1],
      ],
    }
    await expect(ask(missing, "今年销售额同比量价分解")).rejects.toThrow()
    await expect(ask(model, "今年毛利润同比量价分解")).rejects.toThrow()
    await expect(ask(model, "今年各地区销售额同比量价分解")).rejects.toThrow()
    await expect(ask(model, "今年销售额量价分解")).rejects.toThrow()
  })
  test("键并集保留两边无记录，缺失来源、零分母、缺月和多币种不发布错误数字", async () => {
    const sample = (values: number[]) => ({
      ...model,
      tables: [
        { ...model.tables[0], rows: model.tables[0].rows.filter((_, i) => values.includes(i)) },
        model.tables[1],
      ],
    })
    const a = await ask(sample([0, 3, 5]), "今年销售额同比贡献按品类")
    expect(a.contribution?.rows.find((r) => r.label === "数码")).toMatchObject({
      current: null,
      previous: 100,
      delta: -100,
    })
    expect(a.contribution?.rows.find((r) => r.label === "家居")).toMatchObject({
      current: 130,
      previous: null,
      delta: 130,
    })
    await expect(ask(sample([2, 3, 4, 5]), "今年销售额同比贡献按品类")).rejects.toThrow()
    await expect(
      ask(fromSheet({ name: "零额", columns: ["销售额", "毛利润"], rows: [[0, 4]] }), "毛利率"),
    ).rejects.toThrow()
    await expect(ask(model, "2026年3月销售额")).rejects.toThrow()
    await expect(
      ask(
        fromSheet({
          name: "币种",
          columns: ["销售额", "币种"],
          rows: [
            [10, "USD"],
            [20, "CNY"],
          ],
        }),
        "销售额",
      ),
    ).rejects.toThrow()
    expect(
      (await ask(fromSheet({ name: "金额", columns: ["销售额"], rows: [[0.1], [0.2], [-0.1]] }), "销售额")).total,
    ).toBe(0.2)
  })
  test("多事实先分别聚合再按公共键归并，不同粒度和越权指标拒绝", () => {
    const returns = { ...source.tables[0], id: "returns", rows: source.tables[0].rows.slice(2, 4) }
    const catalog: Model = {
      ...model,
      tables: [...model.tables, returns],
      relations: [...model.relations, { ...model.relations[0], from: "returns" }],
      metrics: [...model.metrics, { ...source.metrics[0], id: "refund", table: "returns", label: "退款额" }],
    }
    const request = { ...base, group: "customers.c2", measures: ["sum_c6", "refund"] }
    const grants = { metrics: ["sum_c6", "refund"] }
    expect(planMeasures(request, catalog, grants).measures?.map((m) => m.total)).toEqual([450, 200])
    const currencies = {
      ...catalog,
      tables: catalog.tables.map((table) =>
        table.id === "customers"
          ? table
          : {
              ...table,
              fields: [...table.fields, { id: "currency", label: "币种", type: "text" as const }],
              rows: table.rows.map((row) => ({ ...row, currency: table.id === "returns" ? "USD" : "CNY" })),
            },
      ),
    }
    expect(() => planMeasures(request, currencies, grants)).toThrow("币种")
    expect(() => planMeasures({ ...request, group: "data.c5" }, catalog, grants)).toThrow()
    expect(() => planMeasures(request, catalog, { metrics: ["refund"] })).toThrow()
    expect(refreshPlan(model, { ...base, relative: "今年" }).end).toBe("2026-02-28")
  })
})

test("多指标同比逐键对齐，客单价与去重人数不能复用销售额的同比", async () => {
  const result = await ask(model, "今年按月统计销售额、毛利润、订单量、去重客户数、客单价及毛利率同比")
  expect(result.measures?.map((m) => m.values.map((v) => v.previous))).toEqual([
    [100, 200],
    [30, 60],
    [1, 1],
    [1, 1],
    [100, 200],
    [30, 30],
  ])
  const categories = await ask(model, "今年按品类统计销售额及毛利润同比")
  expect(categories.measures?.[1].values.find((v) => v.label === "数码")).toMatchObject({
    value: 76,
    previous: 30,
  })
  expect(categories.measures?.[1].values.find((v) => v.label === "家居")).toMatchObject({
    value: 21,
    previous: 60,
  })
  const followup = await ask(model, "按月看", categories.plan)
  expect(followup.measures?.map((m) => m.values.map((v) => v.previous))).toEqual([
    [100, 200],
    [30, 60],
  ])
  const filtered = await ask(model, "只看京东", followup.plan)
  expect(filtered.measures?.map((m) => m.values.map((v) => v.previous))).toEqual([
    [undefined, 200],
    [undefined, 60],
  ])
  const top = await ask(model, "今年按品类统计销售额及毛利润前1")
  expect(top.measures?.map((m) => m.values.map((v) => v.label))).toEqual([["数码"], ["数码"]])
})
test("口语问法仅使用可见指标，个性别名优先，误拼要求确认", async () => {
  expect((await ask(model, "今年哪个渠道最赚钱？")).metric.label).toBe("毛利润")
  expect((await ask(model, "去年华南地区哪个渠道的单子最多呢？")).total).toBe(1)
  expect((await ask(model, "帮我盘一盘今年各渠道到底卖了多少钱")).total).toBe(450)
  const custom = {
    ...model,
    metrics: model.metrics.map((m) => (m.label === "毛利润" ? { ...m, aliases: ["毛利金", "GP"] } : m)),
  }
  expect((await ask(custom, "今年天猫的 gP 是多少")).total).toBe(76)
  expect((await ask(custom, "帮我算算今年京东毛利金")).total).toBe(21)
  await expect(ask(model, "今年销售饿")).rejects.toMatchObject({ choices: ["今年销售额"] })
  await expect(
    ask({ ...model, metrics: model.metrics.filter((m) => m.label !== "毛利润") }, "今年哪个渠道最赚钱"),
  ).rejects.toThrow()
})
test("连续追问保持月粒度、同比和未修改的筛选", async () => {
  const m = seed()
  const trend = await ask(m, "今年各品类销售额同比增长贡献")
  const drill = await ask(m, "只看生活家电按月趋势", trend.plan)
  expect(drill.plan).toMatchObject({
    grain: "month",
    compare: "year",
    filters: [{ field: "products.category", value: "生活家电" }],
  })
  expect(drill.rows).toHaveLength(11)
  expect(drill.total).toBeCloseTo(1941332.77)
  const a = await ask(m, "今年华东天猫销售额")
  const monthly = await ask(m, "按月看", a.plan)
  const east = await ask(m, "只看京东", monthly.plan)
  const all = await ask(m, "去掉地区限制", east.plan)
  const profit = await ask(m, "改成毛利润", all.plan)
  const clear = await ask(m, "去掉渠道限制", profit.plan)
  for (const item of [monthly, east, all, profit, clear]) {
    expect(item.plan.grain).toBe("month")
    expect(item.plan.start).toBe("2026-01-01")
  }
  expect(east.plan.filters.map((f) => f.value).sort()).toEqual(["华东", "京东"].sort())
  expect(profit.plan.filters.map((f) => f.value)).toEqual(["京东"])
  expect(clear.plan.filters).toHaveLength(0)
  expect(clear.total).toBeCloseTo(1653043.98)
})
