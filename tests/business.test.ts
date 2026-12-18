import { test, expect } from "bun:test"
import { business } from "./business-eval"
import { ask, execute, planSchema, refreshPlan, validateProposal } from "../server/query"
import { seed } from "../server/seed"

test("对比期按增长率、净增额分别排名，缺失与零基数不伪造增长率", async () => {
  const growth = await ask(business, "今年各渠道销售额同比增长率排名")
  expect(growth.ranking?.items.map((r) => r.label)).toEqual(["经销", "直销", "门店"])
  expect(growth.ranking?.items.map((r) => r.score)).toEqual([30, 10, -50])
  expect(growth.ranking?.excluded).toBe(3)
  expect(growth.rows.map((r) => [r.value, r.previous])).toEqual([
    [1300, 1000],
    [2200, 2000],
    [100, 200],
  ])
  expect(growth.total).toBe(4300)
  expect(growth.previous).toBe(3300)
  const delta = await ask(business, "改按净增额排名", growth.plan)
  expect(delta.ranking?.items).toEqual([
    { label: "社群", score: 400 },
    { label: "经销", score: 300 },
    { label: "直销", score: 200 },
    { label: "门店", score: -100 },
  ])
  expect(delta.ranking?.excluded).toBe(2)
  expect(execute(business, planSchema.parse(delta.plan)).ranking).toEqual(delta.ranking)
  const worst = await ask(business, "今年哪个渠道销售额同比跌幅最大")
  expect(worst.ranking?.items).toEqual([{ label: "门店", score: -50 }])
  await expect(ask(business, "今年哪个地区销售额同比跌幅最大")).rejects.toThrow()
  await expect(ask(business, "今年按地区毛利率同比增速排名")).rejects.toThrow()
  await expect(ask(business, "按渠道看销售额同比增长率排名")).rejects.toThrow()
})
test("对齐月份再排名，比较只覆盖本期和上期的共同窗口", async () => {
  const best = await ask(business, "今年按月统计销售额同比增长率最高的两个月")
  expect(best.ranking?.items.map((r) => r.label)).toEqual(["2026-03", "2026-01"])
  expect(best.ranking?.items[0].score).toBe(50)
  expect(best.ranking?.items[1].score).toBeCloseTo((100 * 400) / 1500)
  const retail = seed()
  const top = await ask(retail, "本月各渠道销售额环比增速排名")
  const groups = await ask(retail, "本月各渠道销售额环比")
  for (const item of top.ranking?.items ?? []) {
    const pair = groups.rows.find((r) => r.label === item.label)
    if (!pair?.previous) throw new Error("缺失对比期")
    expect(item.score).toBeCloseTo((100 * (pair.value - pair.previous)) / pair.previous, 8)
  }
  expect(top.ranking?.items).toHaveLength(5)
  expect(() =>
    validateProposal(retail, "今年各渠道销售额同比增长率排名", {
      op: "setMetric",
      metric: "销售额",
      wording: "今年各渠道销售额同比排名",
    }),
  ).toThrow()
})
test("序号追问直接读取父查询已验证的分组，保留时间范围", async () => {
  const growth = await ask(business, "今年各地区销售额同比增长率排名")
  const first = await ask(business, "只看排名第一的地区", growth.plan)
  expect(first.plan.filters).toEqual([{ field: "data.c4", value: "华北" }])
  expect(first.total).toBe(1700)
  expect(first.previous).toBe(1000)
  expect(first.plan.rankBy).toBeUndefined()
  await expect(ask(business, "只看排名第一的渠道", growth.plan)).rejects.toThrow()
  await expect(ask(business, "只看排名第四的地区", growth.plan)).rejects.toThrow()
  const trend = await ask(business, "按月展开", first.plan)
  const metric = await ask(business, "保持这个口径，改成毛利润", trend.plan)
  expect(metric.total).toBe(380)
  expect(metric.plan.grain).toBe("month")
  const clear = await ask(business, "把地区限制去掉", metric.plan)
  expect(clear.total).toBe(930)
  expect(clear.plan.grain).toBe("month")
  expect((await ask(business, "不看同比了", clear.plan)).previous).toBeUndefined()
})
test("相对季度、月份及连续日期追问可刷新且不误改固定日期", async () => {
  const first = await ask(business, "今年第一季度销售额")
  expect(first.plan.start).toBe("2026-01-01")
  expect(first.plan.end).toBe("2026-03-31")
  expect(refreshPlan(business, first.plan)).toEqual(first.plan)
  expect((await ask(business, "今年1月至2月销售额")).total).toBe(3400)
  const old = await ask(business, "去年第一季度销售额")
  expect(old.total).toBe(3300)
  expect((await ask(business, "三月呢", old.plan)).total).toBe(600)
  await expect(ask(business, "13月销售额")).rejects.toThrow()
})
test("原句中的去年同期不把上一问的华东筛选误带入新问题", async () => {
  const original = await ask(business, "今年华东销售额")
  expect((await ask(business, "今年各渠道毛利润与去年同期比较", original.plan)).total).toBe(930)
  expect((await ask(business, "同期毛利润", original.plan)).total).toBe(500)
  expect(() =>
    validateProposal(
      business,
      "只看华北",
      {
        op: "setMetric",
        metric: "毛利润",
        wording: "今年华北毛利润",
      },
      original.plan,
    ),
  ).toThrow()
})
test("维度、指标和筛选替换绑定原问题的实际条件，错误的来源不能被忽略", async () => {
  const a = await ask(business, "今年每个地区销售额跟去年同期相比")
  const b = await ask(business, "把上次那张图中的地区换为渠道", a.plan)
  expect(b.plan).toMatchObject({ group: "data.c5", compare: "year", start: "2026-01-01" })
  const c = await ask(business, "将销售额替换成毛利润", b.plan)
  expect(c.total).toBe(930)
  expect(c.plan.group).toBe("data.c5")
  const d = await ask(business, "只保留经销", c.plan)
  expect(d.total).toBe(260)
  expect(d.plan.group).toBeUndefined()
  const e = await ask(business, "把经销换成直销", d.plan)
  expect(e.total).toBe(500)
  expect(e.previous).toBe(300)
  await expect(ask(business, "把电商换为社群", e.plan)).rejects.toThrow()
  await expect(ask(business, "把原来的地区换成毛利润", a.plan)).rejects.toThrow()
  await expect(ask(business, "把渠道替换为地区", a.plan)).rejects.toThrow()
  await expect(ask(business, "把销售额换成京东", a.plan)).rejects.toThrow()
})
test("语气与补充条件可以组合，省略的指标、时间、粒度和比较照旧", async () => {
  const a = await ask(business, "麻烦帮我列出这个季度华北每个月的销售额")
  const b = await ask(business, "再增加一个筛选条件，渠道为经销", a.plan)
  expect(b.total).toBe(1300)
  expect(b.plan.filters.map((f) => f.value)).toEqual(["华北", "经销"])
  const c = await ask(business, "沿用上面的范围，看看成交单数", b.plan)
  expect(c.total).toBe(2)
  expect(c.plan.grain).toBe("month")
  const d = await ask(business, "订单数改成客单价，其他条件保持不变", c.plan)
  expect(d.total).toBe(650)
  await expect(ask(business, "再加上直销这个筛选", b.plan)).rejects.toThrow()
  await expect(ask(business, "再加上不存在的地区这个条件", b.plan)).rejects.toThrow()
})
test("差额金额与销量的指代不同，未说明单位时避免猜测", async () => {
  const a = await ask(business, "这个季度华南门店比去年同期少卖了多少钱")
  expect(a.total).toBe(100)
  expect(a.previous).toBe(200)
  expect(a.summary).toContain("-100元")
  const m = seed()
  await expect(ask(m, "今年天猫比去年同期多卖了多少")).rejects.toThrow()
  expect((await ask(m, "今年天猫比去年同期多卖了多少件")).metric.id).toBe("units")
  expect((await ask(m, "今年天猫比去年同期多卖了多少钱")).metric.id).toBe("revenue")
})
test("增减疑问优先使用原句和父问题明确的口径，同名公司字段不被当作语气词", async () => {
  const m = seed()
  const sales = await ask(m, "今年天猫销售额同比多卖了多少")
  expect(sales.metric.id).toBe("revenue")
  const more = await ask(m, "跟去年同期比，少卖了多少", sales.plan)
  expect(more.plan.filters).toEqual(sales.plan.filters)
  expect(more.total).toBe(sales.total)
  const orders = await ask(m, "过去半年每个月的订单量")
  expect(orders.rows).toHaveLength(6)
  const company = {
    ...business,
    tables: business.tables.map((t) => ({
      ...t,
      fields: t.fields.map((f) => (f.label === "地区" ? { ...f, label: "公司" } : f)),
    })),
  }
  expect((await ask(company, "公司今年销售额")).plan.group).toBe("data.c4")
})
test("语序和语气可变，仍以本体确定角色和日期", async () => {
  const q = await ask(business, "咱们今年头两个月，华北那边一共成交了几单")
  expect(q.total).toBe(2)
  expect(q.plan.end).toBe("2026-02-28")
  const c = await ask(business, "2026年2月份哪个渠道毛利润最高，跟上年同期比较")
  expect(c.rows[0]).toMatchObject({ label: "直销", value: 200, previous: 100 })
  const both = await ask(business, "放在一起看，今年第一季度的销售额和毛利润，环比也要")
  expect(both.measures?.map((m) => m.total)).toEqual([4300, 930])
  expect(both.plan.compare).toBe("previous")
  const d = await ask(business, "今年同比销售额，客单价与订单量分别贡献多少")
  expect(d.drivers?.ticket.effect).toBeCloseTo(1000)
  expect(d.drivers?.orders.effect).toBe(0)
  const drop = await ask(business, "今年销售额同比哪个地区净减少最多").catch(() => null)
  expect(drop).toBeNull()
})
