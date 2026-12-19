import { z } from "zod"
import { QueryClarification } from "../../shared/intent"
import type { GetJson, PublicData, PublicQuery } from "../../shared/public"

// Revenue tags vary by issuer, and some issuers changed tags after adopting ASC 606.
const contract = "RevenueFromContractWithCustomerExcludingAssessedTax"
const revenue = "Revenues"
const sales = "SalesRevenueNet"
const companies = [
  ["AAPL", "苹果", "apple", 320193, contract, [2016, revenue]],
  ["MSFT", "微软", "microsoft", 789019, contract, [2015, sales]],
  ["NVDA", "英伟达", "nvidia|英偉達|辉达", 1045810, revenue, [2019, contract]],
  ["GOOGL", "谷歌母公司 Alphabet", "谷歌|google|goog|alphabet", 1652044, revenue, [2022, contract]],
  ["TSLA", "特斯拉", "tesla", 1318605, revenue],
  ["AMZN", "亚马逊", "amazon", 1018724, contract, [2015, sales]],
  ["META", "Meta", "facebook|脸书", 1326801, contract, [2015, revenue]],
  ["NFLX", "奈飞", "netflix|网飞", 1065280, revenue],
  ["AMD", "AMD", "超威半导体|美国超微", 2488, contract],
  ["INTC", "英特尔", "intel", 50863, contract],
  ["ORCL", "甲骨文", "oracle", 1341439, contract],
  ["WMT", "沃尔玛", "walmart", 104169, revenue],
  ["COST", "好市多", "costco|开市客", 909832, contract],
  ["IBM", "IBM", "国际商业机器", 51143, revenue],
  ["ADBE", "Adobe", "奥多比", 796343, revenue],
  ["AVGO", "博通", "broadcom", 1730168, contract],
  ["KO", "可口可乐", "coca[ -]?cola", 21344, revenue],
  ["NKE", "耐克", "nike", 320187, contract],
  ["MCD", "麦当劳", "mcdonald'?s", 63908, revenue],
  ["DIS", "迪士尼", "disney|迪斯尼", 1744489, revenue],
  ["PYPL", "PayPal", "贝宝", 1633917, revenue],
] as const

const issuers = companies.map(([ticker, name, names, cik, tag, legacy]) => ({
  ticker,
  name,
  cik,
  tag,
  legacy,
  match: new RegExp(
    [ticker, name, ...names.split("|")]
      .map((alias) => (/[a-z]/i.test(alias) ? `(?<![a-z])${alias}(?![a-z])` : alias))
      .join("|"),
    "i",
  ),
}))
const metrics = [
  { id: "revenue", label: "营收", match: /营收|营业收入|营业总收入|总收入|净销售额|\brevenues?\b/i },
  {
    id: "netIncome",
    label: "净利润",
    match: /净利(?:润)?|净收益|净亏损|net (?:income|profit|earnings)/i,
    tag: "NetIncomeLoss",
  },
  {
    id: "operatingIncome",
    label: "营业利润",
    match: /营业利润|经营利润|运营利润|operating (?:income|profit)/i,
    tag: "OperatingIncomeLoss",
  },
  { id: "grossProfit", label: "毛利润", match: /毛利润?|gross profit/i, tag: "GrossProfit" },
  {
    id: "rd",
    label: "研发费用",
    match: /研发(?:开支|费用|支出|投入)|r&d|research and development/i,
    tag: "ResearchAndDevelopmentExpense",
  },
]

export function filingsIntent(q: string, previous?: PublicQuery): PublicQuery | undefined {
  if (
    /我们|我司|本公司|工作区|这份表|订单|渠道|门店|品类|商品|品种|店铺|店内|客户|经销商|销售员|业务员|(?<!净)销售额/.test(
      q,
    )
  )
    return
  const prior = previous?.provider === "filings" ? previous : undefined
  const hits = issuers
    .flatMap((c) => {
      const position = q.search(c.match)
      return position < 0 ? [] : [{ issuer: c, position }]
    })
    .sort((a, b) => a.position - b.position)
  const entities: string[] = hits.map((h) => h.issuer.ticker)
  const matches = metrics.filter((m) => m.match.test(q))
  if (!entities.length && (!matches.length || !prior)) return
  if (!matches.length && !/财报|年报|利润|财年|10-K/i.test(q) && !prior) return
  if (/季度|季报|[一二三四1-4]季|Q[1-4]|半年|月度|按月|按周|按日|每日|TTM|quarter|monthly|预测|预期|估计/i.test(q))
    throw new Error("SEC 数据仅含实际披露的完整财年，请用年份或近几年查询。")
  if (
    /利(?:润)?率|收益率|现金流|市值|股价|每股|EPS|占比|份额|扣非|毛利率|调整后|Non[- ]?GAAP|margin|人民币|港元|欧元|日元|净亏损|净销售额/i.test(
      q,
    )
  )
    throw new Error("请查询美元口径的年度营收、净利润、营业利润、毛利润或研发费用。")
  if (
    /分部|按地区|按产品|中国区|大中华|云业务|广告收入|海外|硬件|软件|服务收入|iPhone|iPad|AWS|Azure|YouTube|数据中心|汽车业务/i.test(
      q,
    )
  )
    throw new Error("目前可核对公司合并年报，尚无法按地区、产品或业务分部拆分。")
  if (prior && (!entities.length || !matches.length) && matches.length <= 1) {
    // Never silently attribute a new, unrecognized company or measure to the previous question.
    const remainder = hits
      .reduce((text, hit) => text.replace(hit.issuer.match, ""), q)
      .replace(matches[0]?.match ?? /^$/, "")
      .replace(
        /换成?|改成?|对比|比较|再加上?|加上|加入|一起|与|和|跟|分析|一下|趋势|走势|对照|同比|增速|增长|变化|再|看|查|比|那|也|只|呢|吗|请|这几家|这两家|这些|它们?|公司|的|最近|近|过去|最新|去年|今年|前年|年度|财年|财报|年报|[零一二两三四五六七八九十\d年\s，,、。？?-]/g,
        "",
      )
    if (remainder) return
  }
  if (prior && /再加|也加|加上|加入|一起比|对比一下|[和与跟].+比|再与|再和/.test(q) && entities.length === 1)
    entities.unshift(...prior.entities.filter((t) => !entities.includes(t)))
  if (entities.length > 4) throw new Error("一次最多比较四家公司的年报。")
  const separators = q.match(/(?:与|和|跟|、|vs\.?\s)(?!同比|增速|趋势|走势|去年|前年|今年|上年|往年|\d{4}年)/gi)
  if (separators && separators.length >= entities.length + Math.max(0, matches.length - 1))
    throw new Error("未能识别全部公司，请用支持的公司名或股票代码，例如 AAPL 和 MSFT。")
  const symbols = entities.length ? entities : (prior?.entities ?? [])
  const metric = matches[0] ?? (prior && metrics.find((m) => m.id === prior.indicator))
  if (!metric || matches.length > 1) {
    const period =
      q.match(
        /(?:近|过去)[一二两三四五六七八九十\d]+年|(?:19|20)\d\d年?(?:[至到-](?:19|20)\d\d年?)?|去年|今年|最新/,
      )?.[0] ?? ""
    const choices = (matches.length ? matches : metrics).map((m) => `${symbols.join("、")}${period}${m.label}`)
    throw new QueryClarification("请一次指定一个年报指标，可以同时比较多家公司。", choices)
  }
  return {
    provider: "filings",
    indicator: metric.id,
    entities: symbols,
    start: "",
    end: "",
    label: `财年${metric.label}`,
    unit: "亿美元",
  }
}

const filing = z.object({
  form: z.enum(["10-K", "10-K/A"]),
  fp: z.literal("FY"),
  start: z.iso.date(),
  end: z.iso.date(),
  filed: z.iso.date(),
  val: z.number().finite(),
})

function annualFacts(data: unknown, cik: number, tag: string) {
  const payload = z
    .object({
      cik: z.literal(cik),
      taxonomy: z.literal("us-gaap"),
      tag: z.literal(tag),
      units: z.object({ USD: z.array(z.unknown()) }),
    })
    .safeParse(data)
  if (!payload.success) throw new Error("SEC 返回的公司、指标或美元单位不匹配，已停止计算。")
  return payload.data.units.USD.flatMap((item) => {
    const result = filing.safeParse(item)
    if (!result.success) return []
    const row = result.data
    const days = (Date.parse(row.end) - Date.parse(row.start)) / 86400000 + 1
    if (days < 364 || days > 371 || row.filed < row.end) return []
    return [{ ...row, concept: tag }]
  })
}

export async function fetchFilings(query: PublicQuery, get: GetJson): Promise<PublicData> {
  const metric = metrics.find((m) => m.id === query.indicator)
  if (!metric || !query.entities.length || query.entities.length > 4)
    throw new Error("请指定有效的年报指标及一至四家公司。")
  const start = query.start.slice(0, 4)
  const end = query.end.slice(0, 4)
  const reports = await Promise.all(
    query.entities.map(async (symbol) => {
      const company = issuers.find((c) => c.ticker === symbol)
      if (!company) throw new Error("未找到该公司的 SEC 标识。")
      const base = `https://data.sec.gov/api/xbrl/companyconcept/CIK${String(company.cik).padStart(10, "0")}/us-gaap/`
      const tag = metric.tag ?? company.tag
      const older = company.legacy
      const tags = !metric.tag && older && start && Number(start) <= older[0] ? [tag, older[1]] : [tag]
      const rows = (
        await Promise.all(
          tags.map(async (concept) => annualFacts(await get(`${base}${concept}.json`), company.cik, concept)),
        )
      ).flat()
      // The same 12 months can appear in several later filings under different "fy" values.
      const dates = [...new Set(rows.map((r) => r.end.slice(0, 4)))]
        .filter((year) => (!start || year >= start) && (!end || year <= end))
        .sort()
      if (!dates.length)
        throw new Error(`SEC 未找到${company.name}在所选年份的完整财年${metric.label}，请更换年份或指标。`)
      return { company, base, tags, rows, dates }
    }),
  )
  const common = !start
    ? reports[0].dates.findLast((date) => reports.every((report) => report.dates.includes(date)))
    : undefined
  if (!start && !common) throw new Error("所选公司没有共同披露的财年，请更换比较对象。")
  const results = reports.map((report) => {
    const selected = (common ? [common] : report.dates).map((date) => {
      const facts = report.rows.filter((r) => r.end.startsWith(date))
      const latest = facts.toSorted((a, b) => b.filed.localeCompare(a.filed))[0]
      if (facts.some((row) => row.end !== latest.end || (row.filed === latest.filed && row.val !== latest.val)))
        throw new Error(`SEC 在 ${date} 年披露的财年区间或金额有冲突，请核对年报。`)
      return { date, ...latest }
    })
    const sources = report.tags.flatMap((concept) => {
      const item = selected.findLast((row) => row.concept === concept)
      return item
        ? [
            {
              name: `SEC EDGAR · ${report.company.name} (${report.company.ticker})`,
              url: `${report.base}${concept}.json`,
              note: `US GAAP · ${concept} · 区间内最近财年 ${item.start} 至 ${item.end}，披露于 ${item.filed}。`,
            },
          ]
        : []
    })
    return {
      series: {
        label: report.company.name,
        points: selected.map((row) => ({ date: row.date, value: row.val / 1e8 })),
      },
      sources,
    }
  })
  return {
    series: results.map((r) => r.series),
    sources: results.flatMap((r) => r.sources),
    note: "美国 SEC 10-K 及修订年报，取各完整财年最近披露的合并金额，以财年截止年份标记。各公司财年起止日可能不同。",
  }
}
