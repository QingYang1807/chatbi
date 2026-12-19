import Papa from "papaparse"
import { z } from "zod"
import type { PublicData, PublicQuery } from "../../shared/public"
import { QueryClarification } from "../../shared/intent"
import { dailyStart } from "./period"
import type { Reader } from "./network"

const currencies: Record<string, string> = {
  美元: "USD",
  美金: "USD",
  人民币: "CNY",
  欧元: "EUR",
  日元: "JPY",
  日圆: "JPY",
  港币: "HKD",
  港元: "HKD",
  英镑: "GBP",
  瑞郎: "CHF",
  瑞士法郎: "CHF",
  加元: "CAD",
  澳元: "AUD",
  韩元: "KRW",
  新加坡元: "SGD",
  新元: "SGD",
  新西兰元: "NZD",
  泰铢: "THB",
  印度卢比: "INR",
  瑞典克朗: "SEK",
  丹麦克朗: "DKK",
  挪威克朗: "NOK",
  巴西雷亚尔: "BRL",
}
const currency = new RegExp([...Object.keys(currencies), ...Object.values(currencies)].join("|"), "gi")
const benchmarks = [
  {
    test: /布伦特|brent/i,
    code: "DCOILBRENTEU",
    label: "布伦特",
    eia: "RBRTE",
    title: "Europe Brent Spot Price FOB",
  },
  {
    test: /美(?:国)?原油|西德克萨斯|WTI/i,
    code: "DCOILWTICO",
    label: "WTI",
    eia: "RWTC",
    title: "Cushing, OK WTI Spot Price FOB",
  },
]
export function dailyIntent(q: string): PublicQuery | undefined {
  const window = { start: "", end: "" }
  if (/\bnpm\b/i.test(q) && /下载|downloads?/i.test(q)) {
    const terms =
      q
        .toLowerCase()
        .replace(/\b(?:19|20)\d\d[-./]\d\d[-./]\d\d\b/g, " ")
        .replace(
          /(?<![a-z0-9._-])(?:npm|downloads?|trend|last|past|days?|weeks?|months?|and|versus|vs|compare|over|in|the|for|of|packages?)(?![a-z0-9._-])/g,
          " ",
        )
        .match(/[a-z0-9._-]+/g) ?? []
    const entities = [...new Set(terms.filter((term) => /[a-z]/.test(term)))]
    if (
      !entities.length ||
      entities.length > 4 ||
      /[@/]|[a-z0-9._-]{65,}/i.test(q) ||
      entities.some((s) => !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(s))
    )
      throw new Error("请指定 1 到 4 个公开、无作用域的 npm 包，例如「React 和 Vue 近 30 天 npm 下载量」。")
    return { ...window, provider: "npm", indicator: "downloads", entities, label: "npm 每日下载量", unit: "次" }
  }
  if (/布伦特|原油|WTI|brent|国际油价/i.test(q)) {
    if (
      /期货|库存|产量|进口|出口|开采|汽油|柴油|元每升|人民币|预测|实时|需求|消费|成品油|销量|成交量|供给|欧佩克/.test(
        q,
      )
    )
      throw new Error("此来源提供布伦特和 WTI 原油每日现货价格，单位为美元/桶。")
    const items = benchmarks.filter((b) => b.test.test(q))
    const entities = (items.length ? items : benchmarks).map((b) => b.code)
    return { ...window, provider: "fred", indicator: "oil", entities, label: "原油现货价格", unit: "美元/桶" }
  }
  const entities = (q.match(currency) ?? []).map((n) => currencies[n] ?? n.toUpperCase())
  if (
    /汇率|外汇|exchange rate/i.test(q) ||
    (entities.length >= 2 && /兑|换|\/|USD[CJ]|EURUSD|对人民币/i.test(q))
  ) {
    if (/离岸|中间价|即期交易|远期|实时|预测|换算|美元指数|比特币/.test(q))
      throw new Error("当前可查欧洲央行公布的日度参考汇率，无法提供实时价格或中间价。")
    if (entities.length !== 2 || entities[0] === entities[1])
      throw new QueryClarification("请明确报价方向和两种货币。", [
        "近30天美元兑人民币汇率走势",
        "近30天欧元兑美元汇率走势",
      ])
    const [base, quote] = entities
    return {
      ...window,
      provider: "frankfurter",
      indicator: "fx",
      entities,
      label: `${base} 兑 ${quote} 参考汇率`,
      unit: `${quote}/${base}`,
    }
  }
}

const rates = z.array(
  z.object({ date: z.string(), base: z.string(), quote: z.string(), rate: z.number().positive() }),
)
const downloads = z.object({
  start: z.iso.date(),
  end: z.iso.date(),
  package: z.string(),
  downloads: z.array(z.object({ day: z.iso.date(), downloads: z.int().nonnegative() })),
})
export async function fetchDaily(query: PublicQuery, get: Reader): Promise<PublicData> {
  const start = dailyStart(query)
  const end = query.end
  if (query.provider === "frankfurter") {
    const [base, quote] = query.entities
    const url = `https://api.frankfurter.dev/v2/rates?from=${start}&to=${end}&base=${base}&quotes=${quote}&providers=ECB`
    const data = rates.safeParse(await get.json(url))
    if (!data.success || data.data.some((r) => r.base !== base || r.quote !== quote))
      throw new Error("参考汇率与预期货币对不一致，已停止。")
    return {
      series: [{ label: `${base}/${quote}`, points: data.data.map((p) => ({ date: p.date, value: p.rate })) }],
      sources: [{ name: "欧洲央行 · Frankfurter", url, note: "ECB 日度参考汇率" }],
      note: `每 1 ${base} 对应的 ${quote} 数量。仅显示发布日，非实时交易报价。`,
    }
  }
  if (query.provider === "npm") {
    const items = await Promise.all(
      query.entities.map(async (label) => {
        const url = `https://api.npmjs.org/downloads/range/${start}:${end}/${label}`
        const data = downloads.safeParse(await get.json(url))
        if (
          !data.success ||
          data.data.package !== label ||
          data.data.start !== start ||
          data.data.end !== end ||
          data.data.downloads.some((r) => r.day < start || r.day > end)
        )
          throw new Error("npm 未返回可核对的包下载量。")
        return {
          source: { name: `npm · ${label}`, url },
          series: { label, points: data.data.downloads.map((d) => ({ date: d.day, value: d.downloads })) },
        }
      }),
    )
    return {
      sources: items.map((r) => r.source),
      series: items.map((r) => r.series),
      note: "仅统计已结束的 UTC 日，最新数据可能滞后。下载请求可能包含自动构建和重复下载，不能等同于独立用户数。",
    }
  }
  const items = await Promise.all(
    query.entities.map(async (code) => {
      const item = benchmarks.find((b) => b.code === code)
      if (!item) throw new Error("未知的原油现货价格序列。")
      const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${code}&cosd=${start}&coed=${end}`
      const text = await get.text(url).catch((error: unknown) => {
        if (!(error instanceof Error) || !/暂时无法连接|返回 (?:403|50[0234])/.test(error.message)) throw error
        return undefined
      })
      if (text === undefined) {
        const source = `https://www.eia.gov/dnav/pet/hist/${item.eia}d.htm`
        const points = oilObservations(await get.text(source), item.title, start, end)
        return {
          series: { label: item.label, points },
          source: { name: `EIA · ${item.label}`, url: source, note: `日度现货价格 · ${item.eia}` },
        }
      }
      const csv = Papa.parse<string[]>(text, { skipEmptyLines: true, delimiter: "," })
      if (csv.errors.length || csv.data[0]?.[1] !== code || csv.data[0][0] !== "observation_date")
        throw new Error("原油现货数据字段已变更，无法核对。")
      const points = csv.data
        .slice(1)
        .filter((r) => r[1]?.trim() && r[1] !== ".")
        .map((r) => ({ date: r[0], value: Number(r[1]) }))
      return {
        series: { label: item.label, points },
        source: { name: `FRED · ${item.label}`, url, note: `美国能源信息署 EIA · ${code}` },
      }
    }),
  )
  return {
    sources: items.map((r) => r.source),
    series: items.map((r) => r.series),
    note: "美国能源信息署公布的日度现货价格。休市、暂缺和未发布日不补值。",
  }
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
// EIA publishes the complete series as a Monday–Friday table with blank holidays.
function oilObservations(html: string, title: string, start: string, end: string) {
  const cells = [...html.matchAll(/<td class='B[36]'>([^<]{0,100})<\/td>/g)].map((m) => m[1].trim())
  if (!html.includes(`<table SUMMARY='${title}  (Dollars per Barrel)'`) || cells.length < 6 || cells.length % 6)
    throw new Error("无法核对 EIA 的原油现货序列。")
  return cells.flatMap((value, index) => {
    if (index % 6) return []
    const date = value.match(/^&nbsp;&nbsp;(\d{4}) ([A-Z][a-z]{2})-\s*(\d{1,2}) to ([A-Z][a-z]{2})-\s*(\d{1,2})$/)
    if (!date) throw new Error("EIA 的现货日期表格式已变更。")
    const monday = new Date(Date.UTC(Number(date[1]), months.indexOf(date[2]), Number(date[3])))
    const friday = new Date(monday.getTime() + 4 * 86400000)
    if (
      monday.getUTCDay() !== 1 ||
      monday.getUTCDate() !== Number(date[3]) ||
      months[friday.getUTCMonth()] !== date[4] ||
      friday.getUTCDate() !== Number(date[5])
    )
      throw new Error("EIA 的现货日期与工作日列无法对齐。")
    return cells.slice(index + 1, index + 6).flatMap((cell, day) => {
      const date = new Date(monday.getTime() + day * 86400000).toISOString().slice(0, 10)
      if (date < start || date > end || !cell) return []
      if (!/^-?\d+(?:\.\d+)?$/.test(cell)) throw new Error("EIA 返回非数值的日度现货价格。")
      return [{ date, value: Number(cell) }]
    })
  })
}
