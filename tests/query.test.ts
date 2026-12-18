import { describe, expect, test } from "bun:test"
import { ask, execute } from "../server/query"
import { seed } from "../server/seed"
import { fromSheet } from "../server/import"
import type { Model, Plan } from "../shared/model"

const model: Model = {
  name: "测试商店",
  tables: [
    {
      id: "orders",
      label: "订单",
      fields: [
        { id: "id", label: "订单号", type: "text" },
        { id: "day", label: "日期", type: "date" },
        { id: "cust", label: "用户编号", type: "text" },
        { id: "channel", label: "渠道", type: "text", aliases: ["平台"] },
        { id: "amount", label: "金额", type: "number" },
      ],
      rows: [
        { id: "a", day: "2024-03-01", cust: "u1", channel: "网店", amount: 25 },
        { id: "b", day: "2024-04-01", cust: "u1", channel: "门店", amount: 15 },
        { id: "c", day: "2025-02-28", cust: "u3", channel: "门店", amount: 5 },
        { id: "d", day: "2025-03-01", cust: "u1", channel: "门店", amount: 40 },
        { id: "e", day: "2025-03-30", cust: "u2", channel: "网店", amount: 85 },
        { id: "f", day: "2025-04-01", cust: "u1", channel: "网店", amount: 10 },
        { id: "g", day: "2025-04-29", cust: "u3", channel: "O'Reilly", amount: 30 },
        { id: "h", day: "2025-04-30", cust: "u3", channel: "网店", amount: 30 },
      ],
    },
    {
      id: "customers",
      label: "客户",
      key: "id",
      fields: [
        { id: "id", label: "编号", type: "text" },
        { id: "region", label: "地区", type: "text", aliases: ["大区"] },
      ],
      rows: [
        { id: "u1", region: "华东" },
        { id: "u2", region: "华北" },
        { id: "u3", region: "华南" },
      ],
    },
  ],
  relations: [{ from: "orders", field: "cust", to: "customers", key: "id" }],
  metrics: [
    {
      id: "sales",
      table: "orders",
      field: "amount",
      agg: "sum",
      label: "销售额",
      unit: "元",
      aliases: ["营收", "GMV"],
    },
    { id: "ticket", table: "orders", field: "amount", agg: "avg", label: "客单价", unit: "元" },
    { id: "buyers", table: "orders", field: "cust", agg: "distinct", label: "客户数", unit: "人" },
    { id: "n", table: "orders", field: "id", agg: "count", label: "订单量", unit: "单" },
  ],
}

describe("按已注册的指标口径问数", () => {
  test("相对月份锚定数据末日，去年同期逐月对齐", async () => {
    const result = await ask(model, "近 2 个月销售额趋势，与去年同期对比")
    expect(result.plan).toMatchObject({ start: "2025-03-01", end: "2025-04-30", compare: "year", grain: "month" })
    expect(result.chart).toBe("line")
    expect(result.total).toBe(195)
    expect(result.previous).toBe(40)
    expect(result.rows).toEqual([
      { label: "2025-03", value: 125, previous: 25 },
      { label: "2025-04", value: 70, previous: 15 },
    ])
  })

  test("多轮追问切换维度、筛选、指标并继承日期", async () => {
    const trend = await ask(model, "最近两个月 GMV 走势")
    const region = await ask(model, "按大区拆解", trend.plan)
    expect(region.plan.group).toBe("customers.region")
    expect(region.plan.grain).toBeUndefined()
    expect(region.rows).toEqual([
      { label: "华北", value: 85 },
      { label: "华南", value: 60 },
      { label: "华东", value: 50 },
    ])
    expect(region.sql).toContain("JOIN")
    const east = await ask(model, "只看华东", region.plan)
    expect(east.total).toBe(50)
    expect(east.params).toContain("华东")
    expect(east.sql).not.toContain("华东")
    const orders = await ask(model, "订单量呢？", east.plan)
    expect(orders.total).toBe(2)
    expect((await ask(model, "上月按平台排名前 3", orders.plan)).rows).toEqual([{ label: "门店", value: 1 }])
  })

  test("环比取上个自然月，排名只截断分组，合计仍独立计算", async () => {
    const result = await ask(model, "本月各地区营收 Top 1，环比")
    expect(result.previous).toBe(125)
    expect(result.total).toBe(70)
    expect(result.rows).toEqual([{ label: "华南", value: 60 }])
    expect((await ask(model, "2025年4月客单价")).total).toBeCloseTo(70 / 3)
    expect((await ask(model, "2025年4月按渠道统计客户数")).total).toBe(2)
  })

  test("指定日区间首尾都包含，单引号按值绑定", async () => {
    const result = await ask(model, "2025-04-29 至 2025-04-30 按天看营收")
    expect(result.total).toBe(60)
    expect(result.rows).toHaveLength(2)
    const filter = await ask(model, "O'Reilly 销售额")
    expect(filter.total).toBe(30)
    expect(filter.params).toContain("O'Reilly")
    expect(filter.sql).not.toContain("Reilly")
  })

  test("未知问题、一问多指标、未命中筛选、无数据及日期错误不返回无关数字", async () => {
    for (const text of [
      "预测明年营收",
      "订单量与营收",
      "南极地区销售额",
      "昨天的天气",
      "按地区和渠道分析营收",
      "2025-02-30销售额",
      "2020年销售额",
      "销售额大于1000的订单量",
    ]) {
      await expect(ask(model, text)).rejects.toThrow()
    }
  })

  test("结构化输入同样拒绝未知字段、指标、上限越界和不合法窗口", () => {
    const base: Plan = { metric: "sales", group: "orders.channel", filters: [] }
    expect(execute(model, base).total).toBe(240)
    for (const input of [
      { group: "orders.channel; SELECT 1" },
      { metric: "bogus" },
      { limit: -1 },
      { end: "2024-01-01", start: "2024-01-02" },
    ]) {
      expect(() => execute(model, { ...base, ...input })).toThrow()
    }
    expect(() => execute({ ...model, relations: [] }, { ...base, group: "customers.region" })).toThrow()
  })
})

describe("内置零售模型与导入表", () => {
  const retail = seed()
  test("默认问题年对年窗口完整对齐，超出数据覆盖范围时明确警告", async () => {
    const a = await ask(retail, "近 12 个月的销售额趋势如何？与去年同期对比")
    expect(a.total).toBeCloseTo(5_739_492.31)
    expect(a.rows).toHaveLength(12)
    expect(a.rows.every((row) => row.previous !== undefined)).toBe(true)
    expect(a.params).toContain("2024-12-01")
    expect(a.plan.start).toBe("2025-12-01")
    expect(a.plan.end).toBe("2026-11-30")
    expect(a.warning).toBeUndefined()
    const b = await ask(retail, "近24个月销售额趋势同比")
    expect(b.warning).toContain("没有覆盖完整对比范围")
    expect(b.previous).toBeUndefined()
    expect(b.summary).not.toContain("增长")
  })
  test("实体别名、同名词片段与饼图所需的可加总性", async () => {
    const categories = await ask(retail, "哪个产品类别销量最高？")
    expect(categories.rows).toEqual([{ label: "美妆个护", value: 3681 }])
    expect((await ask(retail, "企业客户收入")).plan.filters).toEqual([
      { field: "customers.segment", value: "企业客户" },
    ])
    expect((await ask(retail, "今年各渠道销售额排名")).rows[0].label).toBe("天猫")
    expect((await ask(retail, "销售额最高的3个商品")).rows).toHaveLength(3)
    expect((await ask(retail, "今年各渠道销售额占比")).chart).toBe("pie")
    await expect(ask(retail, "按地区看客单价占比")).rejects.toThrow()
    await expect(ask(retail, "销售额环比和同比")).rejects.toThrow()
    await expect(ask(retail, "按渠道看销售额同比增长率排名")).rejects.toThrow()
  })
  test("中文日期区间、季度及与时间词重叠的商品名称", async () => {
    const firstHalf = await ask(retail, "2026年1月至6月销售额")
    expect(firstHalf.plan).toMatchObject({ start: "2026-01-01", end: "2026-06-30" })
    expect((await ask(retail, "2025年第二季度营收")).plan).toMatchObject({
      start: "2025-04-01",
      end: "2025-06-30",
    })
    expect((await ask(retail, "每日坚果的销量")).chart).toBe("number")
    expect((await ask(retail, "商品编号P101销售额")).plan.filters).toEqual([
      { field: "products.id", value: "P101" },
    ])
  })
  test("按导入时的真实字段提问，支持英文名、空值与记录计数", async () => {
    const imported = fromSheet({
      name: "test",
      columns: ["Sales Date", "Region", "Amount"],
      rows: [
        ["2024-03-01", "West", 3],
        ["2024-04-03", "East", 7],
        ["2024-04-04", null, 4],
      ],
    })
    const result = await ask(imported, "Total Amount by Region")
    expect(result.rows).toEqual([
      { label: "East", value: 7 },
      { label: "（空值）", value: 4 },
      { label: "West", value: 3 },
    ])
    expect((await ask(imported, "West Amount")).total).toBe(3)
    expect((await ask(imported, "这个数据集有多少行数据？")).total).toBe(3)
    expect((await ask(imported, "monthly Amount trends")).rows).toHaveLength(2)
  })
  test("跨越闰年时不重复使用对比年二月末的值", async () => {
    const imported = fromSheet({
      name: "leap",
      columns: ["日期", "费用"],
      rows: [
        ["2023-02-28", 1],
        ["2024-02-28", 2],
        ["2024-02-29", 3],
      ],
    })
    const result = await ask(imported, "2024-02-28至2024-02-29费用按天同比")
    expect(result.rows).toEqual([
      { label: "2024-02-28", value: 2, previous: 1 },
      { label: "2024-02-29", value: 3 },
    ])
  })
})
