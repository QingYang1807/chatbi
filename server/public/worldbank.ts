import { z } from "zod"
import { QueryClarification } from "../../shared/intent"
import type { GetJson, PublicData, PublicQuery } from "../../shared/public"
import { countryLabel, economies, requireCoverage } from "./countries"

// Specific concepts precede their shorter forms. Only a verified WDI series ID is sent to the API.
const indicators: [string, string, string, RegExp][] = [
  [
    "GB.XPD.RSDV.GD.ZS",
    "研发支出占 GDP 比重",
    "%",
    /研发(?:经费|支出|投入|费用)?(?:强度|占(?:国内生产总值|gdp)(?:比例|比重)?)/i,
  ],
  [
    "SE.XPD.TOTL.GD.ZS",
    "政府教育支出占 GDP 比重",
    "%",
    /(?:政府)?教育(?:经费|支出|投入)占(?:国内生产总值|gdp)(?:比例|比重)?/i,
  ],
  [
    "SH.XPD.CHEX.GD.ZS",
    "经常性卫生支出占 GDP 比重",
    "%",
    /(?:医疗|卫生)(?:费用|支出|投入)占(?:国内生产总值|gdp)(?:比例|比重)?/i,
  ],
  ["NE.TRD.GNFS.ZS", "货物和服务贸易占 GDP 比重", "%", /贸易(?:总额)?占(?:国内生产总值|gdp)(?:比例|比重)?/i],
  [
    "NY.GDP.PCAP.KD.ZG",
    "人均实际 GDP 年增长率",
    "%",
    /人均(?:实际)?(?:gdp|国内生产总值)(?:的)?(?:年|同比)?(?:增长率|增速)|gdppercapitagrowth/i,
  ],
  [
    "NY.GDP.MKTP.KD.ZG",
    "实际 GDP 年增长率",
    "%",
    /(?:实际)?(?:gdp|国内生产总值|经济)(?:的)?(?:年|同比)?(?:增长率|增速|growth)/i,
  ],
  [
    "NY.GDP.PCAP.PP.CD",
    "人均 GDP（购买力平价，现价国际元）",
    "国际元/人",
    /(?:购买力平价|ppp)(?:口径)?人均(?:gdp|国内生产总值)|人均(?:gdp|国内生产总值)(?:购买力平价|ppp)/i,
  ],
  [
    "NY.GDP.MKTP.PP.CD",
    "GDP（购买力平价，现价国际元）",
    "国际元",
    /(?:购买力平价|ppp)(?:口径)?(?:gdp|国内生产总值)|(?:gdp|国内生产总值)(?:购买力平价|ppp)/i,
  ],
  [
    "NY.GDP.PCAP.KD",
    "实际人均 GDP（2015 年不变价）",
    "美元/人",
    /(?:实际人均|人均实际|不变价人均)(?:gdp|国内生产总值)|realgdppercapita/i,
  ],
  ["NY.GDP.MKTP.KD", "实际 GDP（2015 年不变价）", "美元", /(?:实际|不变价|real)(?:gdp|国内生产总值)/i],
  [
    "NY.GDP.PCAP.CD",
    "人均 GDP（现价美元）",
    "美元/人",
    /人均(?:名义)?(?:gdp|国内生产总值)|gdppercapita|percapitagdp/i,
  ],
  [
    "NY.GDP.MKTP.CD",
    "GDP（现价美元）",
    "美元",
    /(?:名义|nominal)?(?:gdp|国内生产总值|经济总量|grossdomesticproduct)/i,
  ],
  ["SP.POP.65UP.TO.ZS", "65 岁及以上人口占比", "%", /老龄化率|(?:65岁(?:及)?以上|老年)人口(?:占比|比例|比重)/],
  [
    "SP.URB.TOTL.IN.ZS",
    "城镇人口占比",
    "%",
    /城市化率|城镇化率|(?:城镇|城市)人口(?:占比|比例|比重)|urbanizationrate/i,
  ],
  ["SP.URB.TOTL", "城镇人口", "人", /(?:城镇|城市)人口|urbanpopulation/i],
  ["SP.RUR.TOTL", "农村人口", "人", /(?:农村|乡村)人口|ruralpopulation/i],
  ["SP.POP.GROW", "人口年增长率", "%", /人口(?:年)?(?:增长率|增速)|populationgrowth/i],
  ["EN.POP.DNST", "人口密度", "人/平方公里", /人口密度|populationdensity/i],
  ["SP.POP.TOTL", "总人口", "人", /(?:总人口|人口总数|人口数量|人口数?|(?:total)?population)/i],
  ["SP.DYN.LE00.IN", "出生时预期寿命", "岁", /(?:出生时)?(?:人均|平均)?(?:预期)?寿命|lifeexpectancy/i],
  ["SP.DYN.TFRT.IN", "总和生育率", "孩/女性", /(?:总和|总)?生育率|fertilityrate/i],
  ["SP.DYN.CBRT.IN", "粗出生率", "‰", /粗?出生率|birthrate/i],
  ["SP.DYN.CDRT.IN", "粗死亡率", "‰", /粗?死亡率|deathrate/i],
  ["SL.UEM.TOTL.ZS", "失业率（国际劳工组织模型估计）", "%", /失业率|unemploymentrate/i],
  [
    "FP.CPI.TOTL.ZG",
    "通货膨胀率（消费价格年涨幅）",
    "%",
    /通(?:货膨)?胀率?|cpi(?:同比|涨幅|增速)|inflation(?:rate)?/i,
  ],
  ["FP.CPI.TOTL", "消费者价格指数（2010 = 100）", "点", /cpi|消费者价格指数|居民消费价格指数/i],
  ["SI.POV.GINI", "基尼系数（0–100）", "点", /基尼(?:系数|指数)|gini(?:index)?/i],
  [
    "IT.NET.USER.ZS",
    "互联网使用者占总人口比例",
    "%",
    /(?:互联网|网络|因特网)(?:普及率|渗透率|使用率)|internetpenetration/i,
  ],
  ["EG.USE.ELEC.KH.PC", "人均耗电量", "千瓦时/人", /人均(?:用电量|耗电量|电力消费量)/],
  ["EG.FEC.RNEW.ZS", "可再生能源占最终能源消费比重", "%", /可再生能源(?:消费)?占比/],
  ["AG.LND.FRST.ZS", "森林面积占土地面积比例", "%", /森林(?:覆盖率|面积占比)/],
  ["AG.LND.FRST.K2", "森林面积", "平方公里", /森林面积/],
  [
    "EN.GHG.CO2.PC.CE.AR5",
    "人均 CO₂ 排放（不含土地利用变化和林业）",
    "吨 CO₂e/人",
    /人均(?:二氧化碳|碳|co2)排放量?/i,
  ],
  [
    "EN.GHG.CO2.MT.CE.AR5",
    "CO₂ 总排放（不含土地利用变化和林业）",
    "百万吨 CO₂e",
    /(?:二氧化碳|碳|co2)总?排放(?:量|总量)?/i,
  ],
  ["NE.EXP.GNFS.CD", "货物和服务出口（现价美元）", "美元", /货物和服务出口(?:总额|额)?/],
  ["NE.IMP.GNFS.CD", "货物和服务进口（现价美元）", "美元", /货物和服务进口(?:总额|额)?/],
  ["TX.VAL.MRCH.CD.WT", "商品出口（现价美元）", "美元", /(?:商品|货物)出口(?:总额|额)?/],
  ["TM.VAL.MRCH.CD.WT", "商品进口（现价美元）", "美元", /(?:商品|货物)进口(?:总额|额)?/],
  ["FI.RES.TOTL.CD", "总储备（含黄金，现价美元）", "美元", /总储备(?:含黄金)?/],
]

export const worldBankIndicators = indicators.map(([indicator, label, unit]) => ({ indicator, label, unit }))
type Indicator = Pick<PublicQuery, "indicator" | "label" | "unit">
const code = /(?<![a-z.])[a-z]{2,4}(?:\.[a-z0-9_]{1,12}){2,8}(?![a-z.])/i
const unrelated =
  /我们|我司|本公司|工作区|这份表|订单|销售额|营收|客户|本地数据|样例数据|下载量|股票|股价|天气|气温|汇率|油价/
function normalized(q: string) {
  return q.normalize("NFKC").replace(/[\s()]/g, "")
}

function topic(rest: string) {
  return rest
    .normalize("NFKC")
    .replace(
      /(?:19|20)\d\d年?|(?:近|过去|最近的?|过去的|前)[零一二两三四五六七八九十\d]+个?年|最新|历年|最近|今年|去年|前年|这几年|至今|以来|历史|逐年|按年|年度|年均|每年/g,
      "",
    )
    .replace(
      /\b(compare|the|show|me|of|and|or|for|in|from|to|between|vs|last|years?|trend|data|latest|please|what|is|was)\b/gi,
      "",
    )
    .replace(
      /联网|在线|网上|上网|公开|查找|查询|查一下|查一查|查查|搜索|数据源|数据|指标|目录|趋势|变化|增长情况|走势|对比|比较|比一比|分析|看看|看下|情况|多少|怎么[样了]|如何|分别|现在|目前|最新|图表|折线图|柱状图|画图|绘制|显示|展示|请问|请|帮我|给我|一下|年份|换成|换为|改成|改为|改看|只看|再加上?|加入|加上|再看|一起|之间|以及|对照|提供|至|到|和|与|跟|的|了|呢|是|吧|吗|看|查/g,
      "",
    )
    .replace(/[\s\p{P}\p{S}]/gu, "")
    .toLowerCase()
}

function plan(q: string, metric: Indicator, ids: string[], previous?: PublicQuery): PublicQuery {
  const entities = ids.length ? ids : (previous?.entities ?? [])
  const targets =
    previous &&
    ids.length &&
    (/再加|加上|加入|也加|再与|再和/.test(q) || (ids.length === 1 && /一起比|[和与跟].+比/.test(q)))
      ? [...new Set([...previous.entities, ...entities])]
      : entities
  requireCoverage(q, targets)
  if (!targets.length)
    throw new QueryClarification(
      "请说明国家或地区，可以用全球汇总或指定经济体。",
      ["中国", "全球", "中美"].map((place) => `${place} ${q}`),
    )
  if (targets.length > 6) throw new Error("世界银行数据一次最多比较六个国家或地区。")
  if (/预测|预估|未来|forecast|projection/i.test(q)) throw new Error("世界银行历史序列不能用作未来预测值。")
  if (/季度|季度末|按季|第[一二三四1-4]季|Q[1-4]|按月|月度|quarterly|monthly/i.test(q))
    throw new Error("世界发展指标提供年度资料，请按年查询。")
  if (targets.length > 1 && /本币|LCU/i.test(metric.label))
    throw new Error("各国本币金额不能直接比较，请改为美元口径。")
  return {
    provider: "worldbank",
    indicator: metric.indicator,
    label: metric.label,
    unit: metric.unit,
    entities: targets,
    start: "",
    end: "",
  }
}

export function worldBankIntent(q: string, previous?: PublicQuery): PublicQuery | undefined {
  if (unrelated.test(q)) return
  const prior = previous?.provider === "worldbank" ? previous : undefined
  const scope = economies(q)
  const text = normalized(scope.rest)
  const id = scope.rest.match(code)?.[0].toUpperCase()
  if (id) {
    const exact = worldBankIndicators.find((m) => m.indicator === id)
    if (!exact) return
    if (code.test(scope.rest.replace(code, ""))) throw new Error("一次只能查询一个世界银行指标代码。")
    return plan(q, exact, scope.entities, prior)
  }
  const entry = indicators.find((m) => m[3].test(text))
  if (!entry) {
    if (prior && !topic(scope.rest) && (scope.entities.length || /年|最新|趋势|走势/.test(q)))
      return plan(q, prior, scope.entities, prior)
    return
  }
  const [indicator, label, unit, pattern] = entry
  const remaining = text.replace(pattern, "")
  if (indicators.some((m) => m[3].test(remaining)))
    throw new Error("一次请选择一个世界银行指标，可同时比较多个国家或地区。")
  if (
    /人民币|欧元|日元|本币|英镑|港元|CNY|JPY|EUR|RMB|PPP|购买力|不变价|实际|名义|人均|平减|percapita|constant|real|localcurrency/i.test(
      remaining,
    )
  )
    throw new Error("未能核对指定计价或统计口径。请明确指标，例如“人均 GDP（现价美元）”或提供世界银行指标代码。")
  if (
    /占|比例|比重|老龄|年龄|每万|每千|农村|贫困|女性|男性|青年|青少年|儿童|就业|劳动|净流|出生|死亡|少儿|青壮|迁入|常住|流动|城镇|移民|失业|婴儿|少数民族|行业|制造业|服务业|第一产业|第二产业|第三产业|分布|结构|中位数|增量占|自然增长|增长率|出口额|进口额|\d+岁|male|youth|female|share|percentage/i.test(
      remaining,
    )
  )
    throw new Error("请指定可核对的细分指标或世界银行代码，不能用整体数据代替细分数据。")
  return plan(q, { indicator, label, unit }, scope.entities, prior)
}

const api = "https://api.worldbank.org/v2"
const seriesId = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,39}$/i)
const header = z.object({
  pages: z.literal(1),
  total: z.number().int().positive(),
  lastupdated: z.iso.date().optional(),
})
const catalog = z.tuple([
  header,
  z.array(
    z.object({
      id: seriesId,
      name: z.string().max(500),
      source: z.object({ id: z.literal("2") }),
    }),
  ),
])
const catalogCache = new Map<string, { expires: number; items: Indicator[] }>()

function inferUnit(label: string) {
  if (/百分比|百分数|比例|占.*比重|[%％]/.test(label)) return "%"
  const unit = label.match(
    /[（(](百万吨-公里|百万乘客-公里|平方公里|公顷|千瓦时|公吨|吨|立方米|米|公里|岁|人|千人|每千人|km|sq\. km|hectares|metric tons)数?[）)]/,
  )?.[1]
  if (unit) return unit
  if (/[（(](?:按)?现[价值]美元(?:计)?[）)]|\(current US\$\)/.test(label)) return "美元"
  // Some official titles contain compound units or indexes. Preserve the full title and don't guess.
  return ""
}

async function directory(get: GetJson, english: boolean) {
  const url = `${api}/${english ? "" : "zh/"}indicator?source=2&format=json&per_page=2000`
  const old = catalogCache.get(url)
  if (old && old.expires > Date.now()) return old.items
  const result = catalog.safeParse(await get(url))
  if (!result.success || result.data[0].total !== result.data[1].length)
    throw new Error("世界银行指标目录不完整，无法核对当前指标。")
  const items = result.data[1].flatMap((row) => {
    const label = row.name.trim()
    return label ? [{ indicator: row.id, label, unit: inferUnit(label) }] : []
  })
  catalogCache.set(url, { expires: Date.now() + 6 * 3600 * 1000, items })
  return items
}

// Search the official catalog locally. No text from the question is passed to the data service.
export async function discoverWorldBank(
  q: string,
  get: GetJson,
  previous?: PublicQuery,
): Promise<PublicQuery | undefined> {
  const prior = previous?.provider === "worldbank" ? previous : undefined
  const scope = economies(q)
  const id = scope.rest.match(code)?.[0].toUpperCase()
  if (unrelated.test(q) || (!id && !prior && !scope.entities.length)) return
  if (id && code.test(scope.rest.replace(code, ""))) throw new Error("一次只能查询一个世界银行指标代码。")
  const keyword = topic(scope.rest)
  if (!id && (keyword.length < 2 || keyword.length > 80 || /^[\d.]+$/.test(keyword))) return
  const english = !!id || /^[a-z0-9]+$/.test(keyword)
  const items = await directory(get, english)
  const matches = items.filter((m) => (id ? m.indicator.toUpperCase() === id : topic(m.label).includes(keyword)))
  if (!matches.length) {
    if (id) throw new Error("在世界发展指标目录中未找到该代码，请核对拼写。")
    return
  }
  const exact = matches.find((m) => topic(m.label) === keyword)
  const qualified = matches.filter((m) => topic(m.label.replace(/[（(].*$/, "")) === keyword)
  const resolved = exact ?? (qualified.length === 1 ? qualified[0] : undefined)
  if (!resolved && matches.length > 1) {
    const options = (qualified.length ? qualified : matches).slice(0, 3)
    const choices = options.map((m) => `${q} ${m.indicator}`)
    throw new QueryClarification(
      `世界银行目录有多个相近口径。${options.map((m) => `${m.indicator} ${m.label}`).join("、")}`,
      choices,
    )
  }
  const match = resolved ?? matches[0]
  return plan(q, worldBankIndicators.find((m) => m.indicator === match.indicator) ?? match, scope.entities, prior)
}

const records = z.tuple([
  header.extend({ sourceid: z.literal("2").optional() }),
  z.array(
    z.object({
      indicator: z.object({ id: seriesId }),
      countryiso3code: z.string().length(3),
      date: z.string().regex(/^\d{4}$/),
      value: z.number().nullable(),
    }),
  ),
])

export async function fetchWorldBank(query: PublicQuery, get: GetJson): Promise<PublicData> {
  const ids = query.entities
  if (
    !ids.length ||
    ids.length > 6 ||
    new Set(ids).size !== ids.length ||
    !seriesId.safeParse(query.indicator).success
  )
    throw new Error("请核对世界银行指标及国家列表。")
  const series: PublicData["series"] = ids.map((id) => ({ label: countryLabel(id), points: [] }))
  const start = query.start ? query.start.slice(0, 4) : "1960"
  const end = query.end.slice(0, 4)
  if (!/^\d{4}$/.test(start) || !/^\d{4}$/.test(end) || start > end) throw new Error("请指定有效年份。")
  const base = `${api}/country/${ids.join(";")}/indicator/${query.indicator}?format=json`
  const dated = `${base}&date=${start}:${end}&per_page=1000`
  const undated = `${base}&per_page=1000`
  const retrieved = await get(dated)
    .then((payload) => ({ url: dated, payload }))
    .catch((error: unknown) => {
      if (!(error instanceof Error) || !/暂时无法连接|返回 50[0234]/.test(error.message)) throw error
      return get(undated).then((payload) => ({ url: undated, payload }))
    })
  const payload = retrieved.payload
  if (Array.isArray(payload) && payload[1] === null)
    throw new Error("世界银行在指定年份还没有发布此指标的数据，请查询较早年份或最新可用值。")
  const result = records.safeParse(payload)
  if (!result.success || result.data[0].total !== result.data[1].length)
    throw new Error("世界银行数据不完整或格式已变，无法可靠分析。")
  const seen = new Set<string>()
  for (const item of result.data[1]) {
    const index = ids.indexOf(item.countryiso3code)
    const key = item.countryiso3code + item.date
    if (
      index < 0 ||
      item.indicator.id !== query.indicator ||
      (retrieved.url === dated && (item.date < start || item.date > end)) ||
      seen.has(key)
    )
      throw new Error("世界银行返回的国家、年份或指标与请求不一致，已停止分析。")
    seen.add(key)
    if (item.value !== null && item.date >= start && item.date <= end)
      series[index].points.push({ date: item.date, value: item.value })
  }
  for (const s of series) {
    if (!s.points.length)
      throw new Error(`世界银行在此时间范围内没有发布${s.label}的“${query.label}”，请换个年份或指标。`)
    s.points.sort((a, b) => a.date.localeCompare(b.date))
  }
  const updated = result.data[0].lastupdated
  const note = [query.indicator, updated && `数据库更新于 ${updated}`].filter(Boolean).join(" · ")
  return {
    series,
    sources: [{ name: "世界银行 · 世界发展指标（WDI）", url: retrieved.url, note }],
    note:
      query.indicator.endsWith(".CD") && query.unit.startsWith("美元")
        ? "按现价美元计，未剔除价格和汇率变化的影响。"
        : "采用世界银行公布的年度数据，可能滞后于当前年份。",
  }
}
