import { expect, test } from "bun:test"
import type { PublicQuery } from "../shared/public"
import { discoverChart, fetchChart, knownTopic, shortlist } from "../server/public/catalog"
import { publicCountries } from "../server/public/countries"
import { dailyIntent, fetchDaily } from "../server/public/daily"
import { windowFor } from "../server/public/period"
import { discoverWorldBank, fetchWorldBank, worldBankIntent } from "../server/public/worldbank"

const now = "2026-12-18"
const both = worldBankIntent("中美近十年人均 GDP 对比")
if (!both) throw new Error("预期识别出比较人均 GDP 的问题")
const gdp: PublicQuery = { ...both, start: "2022-01-01", end: "2023-12-31" }

test("国家和指标按真实粒度解析，保留比较对象的顺序", () => {
  expect(gdp).toMatchObject({ indicator: "NY.GDP.PCAP.CD", unit: "美元/人", entities: ["CHN", "USA"] })
  expect(publicCountries("中国香港、中国澳门、印度尼西亚、南苏丹")).toEqual(["HKG", "MAC", "IDN", "SSD"])
  expect(publicCountries("世界银行中国的总人口")).toEqual(["CHN"])
  expect(worldBankIntent("人均GDP增速呢", gdp)).toMatchObject({
    indicator: "NY.GDP.PCAP.KD.ZG",
    entities: ["CHN", "USA"],
    unit: "%",
  })
  expect(worldBankIntent("再加上日本", gdp)?.entities).toEqual(["CHN", "USA", "JPN"])
  expect(worldBankIntent("印度和印尼对比", gdp)?.entities).toEqual(["IND", "IDN"])
  expect(worldBankIntent("年份改成2022年", gdp)?.indicator).toBe("NY.GDP.PCAP.CD")
  expect(worldBankIntent("中国GDP同比增长率")?.indicator).toBe("NY.GDP.MKTP.KD.ZG")
  expect(worldBankIntent("中国的研发投入占 GDP 比重")?.indicator).toBe("GB.XPD.RSDV.GD.ZS")
  expect(worldBankIntent("我的订单有多少", gdp)).toBeUndefined()
  expect(worldBankIntent("加拿大的苹果产量", gdp)).toBeUndefined()
})

test("不能把区域、分组、未知比较对象或其他币种替换成已知总量", () => {
  for (const q of [
    "中国和东南亚人口",
    "中国与亚特兰蒂斯GDP",
    "中国GDP和出口额",
    "全球按国家统计GDP",
    "中国季度GDP",
    "中国人民币GDP",
    "中国上海人口",
    "中国城镇人口增长率",
    "中国青少年失业率",
    "中国出生人口",
    "中国GDP预测",
    "印度与中国人口和寿命对比",
  ])
    expect(() => worldBankIntent(q)).toThrow()
})

test("日期区间保留边界，拒绝无效和多义时间", () => {
  expect(windowFor("近十年", "worldbank", undefined, now)).toMatchObject({ recent: 10, end: now })
  expect(windowFor("last 5 years", "worldbank", undefined, now)).toMatchObject({ recent: 5, end: now })
  expect(windowFor("这两家呢", "worldbank", gdp, now)).toMatchObject({ start: gdp.start, end: gdp.end })
  expect(windowFor("2020年至2023年", "filings", undefined, now)).toMatchObject({
    start: "2020-01-01",
    end: "2023-12-31",
  })
  expect(windowFor("近一个月", "fred", undefined, "2024-03-31")).toMatchObject({
    start: "2024-03-01",
    end: "2024-03-31",
  })
  expect(windowFor("去年和今年", "worldbank", undefined, now)).toMatchObject({ start: "2025-01-01", end: now })
  expect(windowFor("2024年2月", "fred", undefined, now)).toMatchObject({ start: "2024-02-01", end: "2024-02-29" })
  expect(windowFor("2024-02-29 至 2024-03-05", "fred", undefined, now)).toMatchObject({
    start: "2024-02-29",
    end: "2024-03-05",
  })
  for (const q of [
    "2025-02-29",
    "2023-02-28至2023-02-27",
    "2028年",
    "近三十年",
    "2023年1至3月",
    "2022年和近两周",
    "明年",
  ])
    expect(() => windowFor(q, "fred", undefined, now)).toThrow()
  for (const q of ["本月", "2025年1月", "2024 Q1", "今年上半年", "最近30天", "2024年和近5年"])
    expect(() => windowFor(q, "worldbank", undefined, now)).toThrow()
})

test("世界银行按指标、经济体、年份核验并保留真实的零值，拒绝错列、缺页和重复值", async () => {
  const observation = { indicator: { id: gdp.indicator }, date: "2022", countryiso3code: "CHN", value: 0 }
  const records = [
    observation,
    { ...observation, countryiso3code: "USA", value: 11 },
    { ...observation, date: "2023", value: null },
  ]
  const page = { pages: 1, total: 3, sourceid: "2" }
  const valid = await fetchWorldBank(gdp, async (url) => {
    expect(url).toContain("CHN;USA/indicator/NY.GDP.PCAP.CD?")
    expect(url).toContain("date=2022:2023")
    return [page, records]
  })
  expect(valid.series).toEqual([
    { label: "中国", points: [{ date: "2022", value: 0 }] },
    { label: "美国", points: [{ date: "2022", value: 11 }] },
  ])
  for (const mismatch of [
    { date: "2021" },
    { indicator: { id: "NY.GDP.MKTP.CD" } },
    { countryiso3code: "CAN" },
    { value: "1" },
  ])
    await expect(
      fetchWorldBank(gdp, async () => [page, [{ ...observation, ...mismatch }, ...records.slice(1)]]),
    ).rejects.toThrow()
  await expect(fetchWorldBank(gdp, async () => [{ ...page, pages: 2 }, records])).rejects.toThrow()
  await expect(fetchWorldBank(gdp, async () => [page, [observation, records[1], observation]])).rejects.toThrow()
})

test("本地目录按确切指标名或代码检索，查询原文不出站", async () => {
  const catalog = [
    { id: "AG.LND.AGRI.ZS", name: "农业用地（占土地面积的百分比）", source: { id: "2" } },
    { id: "AG.LND.TOTL.K2", name: "土地面积（平方公里）", source: { id: "2" } },
  ]
  const query = await discoverWorldBank("中美土地面积趋势", async (url) => {
    expect(url).toBe("https://api.worldbank.org/v2/zh/indicator?source=2&format=json&per_page=2000")
    return [{ pages: 1, total: catalog.length }, catalog]
  })
  expect(query).toMatchObject({ indicator: "AG.LND.TOTL.K2", entities: ["CHN", "USA"], unit: "平方公里" })
})

test("OWID 目录定位必须匹配真实记录，整数销量按国家过滤，不把空值当作零", async () => {
  const id = "electric-car-sales"
  const base = `https://ourworldindata.org/grapher/${id}`
  const doc = {
    chart: { title: "Number of new electric cars sold", originalChartUrl: base },
    columns: { sales: { type: "Integer", unit: "cars" } },
  }
  const csv = [
    "Entity,Code,Year,Sales",
    "China,CHN,2020,10",
    "China,CHN,2021,",
    "United States,USA,2020,0",
    "Japan,JPN,2020,888",
  ].join("\n")
  const get = {
    text: async (url: string) => (url.endsWith("sitemap.xml") ? `<loc>${base}</loc>` : csv),
    json: async () => doc,
  }
  const query = await discoverChart("中美2020年电动汽车销量对比", get, undefined)
  if (!query) throw new Error("未检索到电动汽车销量")
  const answer = await fetchChart(query, get)
  expect(answer.query.indicator).toBe(id)
  expect(answer.query.unit).toBe("辆")
  expect(answer.data.series.map((s) => s.points)).toEqual([
    [{ date: "2020", value: 10 }],
    [{ date: "2020", value: 0 }],
  ])
  await expect(
    fetchChart(query, {
      ...get,
      json: async () => ({ ...doc, chart: { ...doc.chart, originalChartUrl: `${base}-share` } }),
    }),
  ).rejects.toThrow()
  await expect(fetchChart(query, { ...get, text: async () => csv.replace("Year", "Day") })).rejects.toThrow()
  await expect(fetchChart(query, { ...get, text: async () => `${csv},5` })).rejects.toThrow()
  await expect(discoverChart("中国 OWID incorrect-data", get, undefined)).rejects.toThrow()
  expect(
    shortlist(new Set(["car-sales", "electric-car-sales", "electric-motors"]), ["electric car sales"])[0],
  ).toBe(id)
  expect(knownTopic("中国新能源汽车出口销量")).toBeUndefined()
})

test("npm 截止上一个完整 UTC 日，保留包名内的 npm、and、day 等片段", async () => {
  const query = dailyIntent("npm commander 和 standard-version 近七天下载量")
  if (!query) throw new Error("没有识别 npm 下载量")
  expect(query.entities).toEqual(["commander", "standard-version"])
  expect(dailyIntent("npm npm-check-updates 和 dayjs 下载量")?.entities).toEqual(["npm-check-updates", "dayjs"])
  expect(dailyIntent("npm react and vue downloads last 30 days")?.entities).toEqual(["react", "vue"])
  expect(() => dailyIntent("npm @team/private 下载量")).toThrow()
  expect(windowFor("近七天", "npm", undefined, now)).toMatchObject({ start: "2026-12-11", end: "2026-12-17" })
  expect(windowFor("昨天", "npm", undefined, now)).toMatchObject({ start: "2026-12-17", end: "2026-12-17" })
  expect(() => windowFor("今天", "npm", undefined, now)).toThrow()
  const period = { start: "2024-06-01", end: "2024-06-01" }
  const payload = { ...period, package: "react", downloads: [{ day: period.start, downloads: 0 }] }
  const get = { json: async () => payload, text: async () => "" }
  await expect(fetchDaily({ ...query, ...period }, get)).rejects.toThrow()
  const result = await fetchDaily({ ...query, ...period, entities: ["react"] }, get)
  expect(result.series[0].points).toEqual([{ date: period.start, value: 0 }])
})

test("公开汇率核对报价方向，原油价格只取观测数据，不接受库存和期货问题", async () => {
  const fx = dailyIntent("人民币兑美元近七天汇率")
  const oil = dailyIntent("WTI 原油现货价格")
  if (!fx || !oil) throw new Error("未识别日度指标")
  expect(fx.entities).toEqual(["CNY", "USD"])
  expect(fx.unit).toBe("USD/CNY")
  expect(() => dailyIntent("美元汇率")).toThrow()
  expect(() => dailyIntent("原油库存")).toThrow()
  expect(() => dailyIntent("WTI 期货")).toThrow()
  const period = { start: "2024-06-01", end: "2024-06-03" }
  const get = {
    json: async () => [{ date: period.end, base: "USD", quote: "CNY", rate: 7.3 }],
    text: async () => "observation_date,DCOILWTICO\n2024-06-01,.\n2024-06-02,\n2024-06-03,74.1",
  }
  await expect(fetchDaily({ ...fx, ...period }, get)).rejects.toThrow()
  const result = await fetchDaily({ ...oil, ...period }, get)
  expect(result.series[0].points).toEqual([{ date: "2024-06-03", value: 74.1 }])
})

test("FRED 不可用时核对 EIA 原报的工作日和价格，不替空白日补零", async () => {
  const q = dailyIntent("WTI 原油现货价格")
  if (!q) throw new Error("应识别原油价格序列")
  const data = await fetchDaily(
    { ...q, start: "2024-01-01", end: "2024-01-05" },
    {
      json: async () => null,
      text: async (url) => {
        if (url.includes("fred.stlouisfed.org")) throw new Error("公开来源返回 403")
        expect(url).toBe("https://www.eia.gov/dnav/pet/hist/RWTCd.htm")
        return `<table SUMMARY='Cushing, OK WTI Spot Price FOB  (Dollars per Barrel)'>
        <tr><td class='B6'>&nbsp;&nbsp;2024 Jan- 1 to Jan- 5</td>
        <td class='B3'></td><td class='B3'>70.62</td><td class='B3'>72.97</td><td class='B3'>72.38</td><td class='B3'>74.00</td></tr></table>`
      },
    },
  )
  expect(data.sources[0].name).toBe("EIA · WTI")
  expect(data.series[0].points).toEqual([
    { date: "2024-01-02", value: 70.62 },
    { date: "2024-01-03", value: 72.97 },
    { date: "2024-01-04", value: 72.38 },
    { date: "2024-01-05", value: 74 },
  ])
})
