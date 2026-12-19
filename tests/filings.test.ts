import { expect, test } from "bun:test"
import { fetchFilings, filingsIntent } from "../server/public/filings"

function intent(question: string) {
  const query = filingsIntent(question)
  if (!query) throw new Error("没有识别年报问题")
  return query
}

const net = intent("AAPL 的净利润")
const annual = {
  form: "10-K",
  fp: "FY",
  start: "2023-10-01",
  end: "2024-09-28",
  filed: "2024-11-01",
  fy: 2024,
  val: 93736000000,
}
const filing = {
  cik: 320193,
  tag: "NetIncomeLoss",
  taxonomy: "us-gaap",
  units: { USD: [annual] },
}

test("年报问题按提问顺序定位公司，区分股票别名与工作区问数", () => {
  expect(intent("苹果和微软近5年营收对比")).toMatchObject({
    provider: "filings",
    indicator: "revenue",
    entities: ["AAPL", "MSFT"],
    unit: "亿美元",
  })
  expect(intent("GOOG、Nvidia 和特斯拉营业利润").entities).toEqual(["GOOGL", "NVDA", "TSLA"])
  expect(intent("Amazon vs. META research and development").indicator).toBe("rd")
  expect(intent("苹果的毛利").indicator).toBe("grossProfit")
  for (const question of [
    "苹果销售额按渠道",
    "苹果品类的营收",
    "我们公司和微软签的订单",
    "介绍一下微软",
    "苹果价格",
    "中国GDP",
  ])
    expect(filingsIntent(question)).toBeUndefined()
})

test("年报追问能换指标、换公司和增加对照，避免错误沿用上一轮", () => {
  expect(filingsIntent("换成营业利润呢？", net)).toMatchObject({
    indicator: "operatingIncome",
    entities: ["AAPL"],
  })
  expect(filingsIntent("英伟达呢？", net)).toMatchObject({ indicator: "netIncome", entities: ["NVDA"] })
  expect(filingsIntent("再加上微软", net)?.entities).toEqual(["AAPL", "MSFT"])
  expect(filingsIntent("与特斯拉比呢", net)?.entities).toEqual(["AAPL", "TSLA"])
  expect(filingsIntent("另一家公司净利润", net)).toBeUndefined()
  expect(filingsIntent("苹果天气", net)).toBeUndefined()
  expect(filingsIntent("去年按渠道营收", net)).toBeUndefined()
})

test("年报不替代季度、分部、复合口径或缺失主体", () => {
  expect(() => intent("特斯拉今年一季度净利润")).toThrow("财年")
  expect(() => intent("苹果和微软净利率")).toThrow("美元口径")
  expect(() => intent("苹果和微软营收与净利润对比")).toThrow("一个年报指标")
  expect(() => intent("苹果和比亚迪营收对比")).toThrow("全部公司")
  expect(() => intent("苹果iPhone营收")).toThrow("合并年报")
  expect(() => intent("苹果年报")).toThrow("指定")
  expect(() => intent("苹果、微软、英伟达、谷歌和特斯拉的营业收入")).toThrow("四家")
})

test("按期末财年而非披露表单年度对齐，取最新披露，过滤季度、累计及异常日期", async () => {
  const result = await fetchFilings({ ...net, start: "2022-01-01", end: "2025-12-31" }, async (url) => {
    expect(url).toBe("https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/NetIncomeLoss.json")
    return {
      ...filing,
      units: {
        USD: [
          { ...annual, form: "10-K/A", filed: "2025-11-02", fy: 2025, val: 94000000000 },
          annual,
          { ...annual, start: "2024-06-30", val: 123 },
          { ...annual, start: "2024-01-01", val: 456 },
          { ...annual, start: "2024-02-30", val: 999 },
          { ...annual, start: "2022-09-25", end: "2023-09-30", val: -125000000 },
          { ...annual, form: "10-Q", fp: "Q3", val: 0 },
          { ...annual, filed: "2025-11-03", val: null },
        ],
      },
    }
  })
  expect(result.series[0].points).toEqual([
    { date: "2023", value: -1.25 },
    { date: "2024", value: 940 },
  ])
  expect(result.sources[0].note).toContain("2025-11-02")
})

test("按期选择历史标签补齐财年，同一财年在两个标签间不重复累加", async () => {
  const query = { ...intent("英伟达营收"), start: "2019-01-01", end: "2020-12-31" }
  const result = await fetchFilings(query, async (url) => {
    const current = url.endsWith("/Revenues.json")
    const newer = { ...annual, start: "2019-01-28", end: "2020-01-26", filed: "2022-03-18", val: 10918000000 }
    return {
      ...filing,
      cik: 1045810,
      tag: current ? "Revenues" : "RevenueFromContractWithCustomerExcludingAssessedTax",
      units: {
        USD: current
          ? [newer]
          : [
              { ...annual, start: "2018-01-29", end: "2019-01-27", filed: "2021-02-26", val: 11716000000 },
              { ...newer, filed: "2021-02-26", val: 5510000000 },
            ],
      },
    }
  })
  expect(result.series[0].points).toEqual([
    { date: "2019", value: 117.16 },
    { date: "2020", value: 109.18 },
  ])
  expect(result.sources).toHaveLength(2)
})

test("最新期不返回更早年份或将缺失记录填零，不接受错误公司、币种或冲突金额", async () => {
  const older = { ...annual, start: "2022-09-25", end: "2023-09-30", val: 0 }
  const result = await fetchFilings(net, async () => ({ ...filing, units: { USD: [older, annual] } }))
  expect(result.series[0].points).toEqual([{ date: "2024", value: 937.36 }])
  await expect(
    fetchFilings({ ...net, start: "2010-01-01", end: "2010-12-31" }, async () => filing),
  ).rejects.toThrow("未找到")
  await expect(fetchFilings(net, async () => ({ ...filing, cik: 1 }))).rejects.toThrow("不匹配")
  await expect(fetchFilings(net, async () => ({ ...filing, units: { CNY: [annual] } }))).rejects.toThrow("不匹配")
  await expect(
    fetchFilings(net, async () => ({ ...filing, units: { USD: [annual, { ...annual, val: 1 }] } })),
  ).rejects.toThrow("冲突")
})

test("最新比较按最近共同财年对齐，旧期间冲突不污染当前分析，来源保留实际结账日期", async () => {
  const query = intent("对比苹果和特斯拉最新净利润")
  const result = await fetchFilings(query, async (url) => {
    if (url.includes("1318605"))
      return {
        ...filing,
        cik: 1318605,
        units: {
          USD: [{ ...annual, start: "2024-01-01", end: "2024-12-31", filed: "2025-02-01", val: 7091000000 }],
        },
      }
    const old = { ...annual, start: "2009-01-01", end: "2009-12-31", filed: "2010-01-26" }
    return {
      ...filing,
      units: {
        USD: [
          old,
          { ...old, val: 0 },
          annual,
          { ...annual, start: "2024-09-29", end: "2025-09-27", filed: "2025-11-01", val: 112010000000 },
        ],
      },
    }
  })
  expect(result.series.map((s) => s.points)).toEqual([
    [{ date: "2024", value: 937.36 }],
    [{ date: "2024", value: 70.91 }],
  ])
  expect(result.sources[0].note).toContain("2024-09-28")
  expect(result.sources[1].note).toContain("2024-12-31")
})
