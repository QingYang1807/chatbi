import { expect, test } from "bun:test"
import { fromSheet } from "../server/import"
import { ask, QueryClarification, refreshPlan, validateProposal } from "../server/query"
import { seed } from "../server/seed"

const csv = await Bun.file(new URL("./eval/calendar/orders.csv", import.meta.url)).text()
const [columns, ...rows] = csv
  .trim()
  .split("\n")
  .map((line) => line.split(","))
const model = fromSheet({ name: "跨年订单", columns, rows })
const updated = fromSheet({
  name: "新快照",
  columns,
  rows: [...rows, ["X24", "2026-07-02", "U06", "华东", "门店", "828", "99"]],
})
const mode = { mode: "rules" } as const

test("前天、上个季度和去年下半年都按数据末日回推，刷新跨年时重算", async () => {
  const prev = await ask(model, "那前天呢", (await ask(model, "昨天的毛利润", undefined, mode)).plan, mode)
  expect(prev.total).toBe(80)
  expect(refreshPlan(updated, prev.plan)).toMatchObject({ start: "2026-06-30", end: "2026-06-30" })
  const quarter = await ask(model, "上个季度直营毛利润", undefined, mode)
  expect(quarter.total).toBe(99)
  expect(refreshPlan(updated, quarter.plan)).toMatchObject({ start: "2026-04-01", end: "2026-06-30" })
  const half = await ask(model, "去年下半年西南直营毛利润", undefined, mode)
  expect(half.total).toBe(-18)
  expect(refreshPlan(updated, half.plan)).toMatchObject({ start: "2025-07-01", end: "2025-12-31" })
  expect((await ask(updated, "今年下半年销售额", undefined, mode)).plan.end).toBe("2026-07-02")
})

test("明确年份及承接上一问年份的半年和日区间不会随刷新漂移", async () => {
  const base = await ask(model, "2024年下半年直营销售额", undefined, mode)
  expect(base.total).toBe(1675)
  const first = await ask(model, "上半年呢", base.plan, mode)
  expect(first.total).toBe(1001)
  const leap = await ask(model, "2月28号到3月1号呢", first.plan, mode)
  expect(leap.total).toBe(470)
  expect(leap.plan).toMatchObject({ start: "2024-02-28", end: "2024-03-01" })
  for (const plan of [base.plan, first.plan, leap.plan]) {
    expect(plan.relative).toBeUndefined()
    expect(refreshPlan(updated, plan)).toEqual(plan)
  }
  expect((await ask(model, "去年2月28日至29日销售额", undefined, mode)).total).toBe(720)
  expect((await ask(model, "2024年12月31日至2025年1月1日销售额", undefined, mode)).total).toBe(875)
  for (const q of [
    "今年2月28日至29日销售额",
    "2024年3月31日至3月1日销售额",
    "2024年12月31日至1月1日销售额",
    "2024年4月1日至31日销售额",
  ])
    await expect(ask(model, q, undefined, mode)).rejects.toThrow()
})

test("跨年周按周一对齐，显式周几和相对日区间都包含两端", async () => {
  const current = await ask(model, "本周一到昨天销售额", undefined, mode)
  expect(current.plan).toMatchObject({ start: "2024-12-30", end: "2025-01-01" })
  expect(current.total).toBe(1195)
  const last = await ask(model, "上星期五到周日销售额", undefined, mode)
  expect(last.plan).toMatchObject({ start: "2024-12-27", end: "2024-12-29" })
  expect(last.total).toBe(188)
  expect((await ask(model, "前天至今日销售额", undefined, mode)).total).toBe(1250)
  expect((await ask(model, "这周一共几笔订单", undefined, mode)).total).toBe(5)
  await expect(ask(model, "本周一到周日销售额", undefined, mode)).rejects.toThrow("数据截至")
  await expect(ask(model, "本周二至周一销售额", undefined, mode)).rejects.toThrow("开始日期")
})

test("人数、笔数与可见分组数量分别核对，不把指定组数解释成前几名", async () => {
  expect((await ask(model, "今年有几笔订单", undefined, mode)).total).toBe(3)
  expect((await ask(model, "今年有几位客户下过单", undefined, mode)).total).toBe(2)
  expect((await ask(model, "今年两个地区各卖多少", undefined, mode)).rows).toEqual([
    { label: "西南", value: 263 },
    { label: "华东", value: 210 },
  ])
  await expect(ask(model, "去年两个地区各卖多少", undefined, mode)).rejects.toThrow("3 个地区")
  await expect(ask(model, "近8个月两个地区各卖多少", undefined, mode)).rejects.toThrow("3 个地区")
  expect((await ask(model, "去年销售额最高的两个地区", undefined, mode)).rows).toHaveLength(2)
  expect((await ask(model, "上月按渠道看谁家录得最高的销售额", undefined, mode)).rows[0].label).toBe("直营")
})

test("商家口语仅绑定明确的金额或利润，有多种口径时请求澄清", async () => {
  const profit = await ask(model, "今年门店赚了多少钱", undefined, mode)
  expect(profit.metric.label).toBe("毛利润")
  expect(profit.total).toBe(55)
  const alternatives = fromSheet({
    name: "两种利润",
    columns: ["日期", "销售额", "毛利润", "净利润"],
    rows: [["2024-01-01", 100, 40, 12]],
  })
  await expect(ask(alternatives, "今年赚多少钱", undefined, mode)).rejects.toBeInstanceOf(QueryClarification)
  await expect(ask(seed(), "今年各地区卖多少", undefined, mode)).rejects.toBeInstanceOf(QueryClarification)
  expect((await ask(seed(), "今年各地区卖多少件", undefined, mode)).metric.id).toBe("units")
})

test("改看与移除条件沿用原口径，模型不能删掉时间、地区或渠道", async () => {
  const a = await ask(model, "上月华东直营销售额", undefined, mode)
  const b = await ask(model, "换成门店呢", a.plan, mode)
  const c = await ask(model, "改看毛利润", b.plan, mode)
  const d = await ask(model, "去掉渠道条件", c.plan, mode)
  expect([a.total, b.total, c.total, d.total]).toEqual([965, 320, 42, 141])
  expect(c.plan.filters).toEqual(b.plan.filters)
  expect(d.plan).toMatchObject({
    start: "2024-12-01",
    end: "2024-12-31",
    filters: [{ field: "data.c4", value: "华东" }],
  })
  for (const wording of ["上月华东毛利润", "上月门店毛利润", "华东门店毛利润"]) {
    expect(() =>
      validateProposal(model, "改看毛利润", { op: "setMetric", metric: "毛利润", wording }, b.plan),
    ).toThrow()
  }
})
