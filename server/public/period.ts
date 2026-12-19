import type { PublicQuery } from "../../shared/public"

export const isAnnual = (provider: string) => ["worldbank", "filings", "owid"].includes(provider)
const iso = (d: Date) => d.toISOString().slice(0, 10)
const daysBefore = (end: string, n: number) => iso(new Date(Date.parse(end) - n * 86400000))
export const today = () => iso(new Date(Date.now() + 8 * 3600000))

function amount(value: string) {
  if (/^\d+$/.test(value)) return Number(value)
  const n = (c: string) => (c === "两" ? 2 : "零一二三四五六七八九".indexOf(c))
  const parts = value.split("十")
  return parts.length === 2 ? (parts[0] ? n(parts[0]) : 1) * 10 + (parts[1] ? n(parts[1]) : 0) : n(value)
}
export function windowFor(
  q: string,
  provider: string,
  previous?: PublicQuery,
  now = provider === "npm" ? iso(new Date()) : today(),
) {
  const annual = isAnnual(provider)
  const year = Number(now.slice(0, 4))
  // npm computes yesterday's UTC download logs once per day. Its API may return zero for today.
  const available = provider === "npm" ? daysBefore(now, 1) : now
  const question = q
    .normalize("NFKC")
    .replace(
      /\b(?:past|last)\s+(\d+)\s+(year|month|week|day)s?\b/gi,
      (_s, n: string, unit: string) =>
        `近${n}${{ year: "年", month: "月", week: "周", day: "天" }[unit.toLowerCase()] ?? ""}`,
    )
    .replace(/\s/g, "")
  const dates = [...question.matchAll(/((?:19|20)\d\d)[年./-](\d{1,2})(?:月|[./-])(\d{1,2})日?/g)].map(
    (m) => `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`,
  )
  const years = [...question.matchAll(/(?:19|20)\d\d/g)].map((m) => Number(m[0]))
  const intervals = [
    ...question.matchAll(/(?:近|过去|最近的?|过去的|前|这)([零一二两三四五六七八九十\d]+)个?(年|天|日|周|月)/g),
  ]
  const relative = intervals[0]
  const named = [
    ...new Set(
      [...question.matchAll(/今年|本年|去年|前年/g)].map(
        (m) => year - (m[0] === "前年" ? 2 : m[0] === "去年" ? 1 : 0),
      ),
    ),
  ]
  if (/明年|后年|明天|未来|下个?月|下一季度|预测|forecast|nextyear/i.test(question))
    throw new Error("公开序列只包含已公布观测，不提供未来预测。")
  if (intervals.length > 1 || (relative && (years.length || named.length)) || named.length > 2)
    throw new Error("请只指定一个时间范围。")
  function range(start: string, end: string, recent?: number) {
    if (provider === "npm" && start > available)
      throw new Error("npm 每日更新上一 UTC 日的下载量，请选择已结束的日期。")
    if (
      [start, end].some((d) => !Number.isFinite(Date.parse(d)) || iso(new Date(d)) !== d) ||
      end < start ||
      start > now
    )
      throw new Error("请检查时间范围，起止日期须有效，且不能只查询未来。")
    const stop = end > available ? available : end
    const limit = provider === "npm" ? 365 : 1826
    if (
      annual
        ? Number(stop.slice(0, 4)) - Number(start.slice(0, 4)) > 100
        : Date.parse(stop) - Date.parse(start) >= limit * 86400000
    )
      throw new Error(annual ? "单次年度跨度请控制在 100 年以内。" : `单次日度查询请控制在 ${limit} 天内。`)
    return { start, end: stop, recent }
  }
  if (
    /季度|季报|按季|第?[一二三四1-4]季|Q[1-4]|按月|逐月|月度|按周|环比|半年|quarterly|monthly/i.test(question) ||
    (annual && (/月份|月报|\d月|半年|昨天|今天|今日|本月|上月/.test(question) || dates.length))
  )
    throw new Error(
      annual ? "此指标只有年度数据，请按年查询。" : "当前来源按日提供数据，请指定日历日期范围查看日度走势。",
    )
  if (dates.length) {
    if (dates.length > 2 || years.length !== dates.length) throw new Error("请提供一个明确的日期区间。")
    return range(dates[0], dates[1] ?? dates[0])
  }
  if (years.length + named.length > 2 || (years.length && named.length && !/到今年|至今年/.test(question)))
    throw new Error("请只指定一个时间范围。")
  if (years.length || named.length) {
    const from = years[0] ?? Math.min(...named)
    const until =
      years[1] ??
      (/至今|以来|到现在|到今年|至今年/.test(question) ? year : named.length ? Math.max(...named) : from)
    const month = question.match(/(?:\d{4}年|今年|去年|前年)(\d{1,2})月/)
    if (!annual && month) {
      if (years.length > 1 || (question.match(/\d月/g)?.length ?? 0) > 1)
        throw new Error("跨月请提供完整日期范围，例如 2025-01-01 至 2025-03-31。")
      return range(`${from}-${month[1].padStart(2, "0")}-01`, iso(new Date(Date.UTC(from, Number(month[1]), 0))))
    }
    if (/\d月/.test(question)) throw new Error("请提供完整的年月或起止日期。")
    return range(`${from}-01-01`, `${until}-12-31`)
  }
  if (!annual && /昨天|昨日|今日|今天/.test(question)) {
    const day = /昨/.test(question) ? daysBefore(now, 1) : now
    return range(day, day)
  }
  if (relative) {
    const n = amount(relative[1])
    if (n < 1 || n > 2000) throw new Error("请明确需要查看的有效时间范围。")
    if (annual) {
      if (relative[2] !== "年") throw new Error("此指标只有年度数据，请按年查询。")
      // Fetch extra years for publication lag. Trimming uses the latest observed year.
      return range(`${year - n - 4}-01-01`, now, n)
    }
    if (relative[2] === "月" || relative[2] === "年") {
      const months = relative[2] === "年" ? 12 * n : n
      const d = new Date(available)
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months + 1, 0))
      last.setUTCDate(Math.min(d.getUTCDate(), last.getUTCDate()))
      return range(daysBefore(iso(last), -1), available)
    }
    return range(daysBefore(available, (relative[2] === "周" ? 7 : 1) * n - 1), available)
  }
  if (!annual && /本月|上月/.test(question)) {
    const month = Number(now.slice(5, 7)) - (/上月/.test(question) ? 1 : 0)
    return range(iso(new Date(Date.UTC(year, month - 1, 1))), iso(new Date(Date.UTC(year, month, 0))))
  }
  if (/最新|最近一期|目前|现在|当前/.test(question) && !/趋势|历年|走势/.test(question))
    return { start: "", end: available, recent: undefined }
  if (previous && previous.provider === provider && !/历年|历史|趋势|走势/.test(question))
    return { start: previous.start, end: previous.end, recent: previous.recent }
  if (!/趋势|变化|走势|历年|历史|增长|涨幅|涨跌|分析|同比|波动|增长率|年均|增速/.test(question))
    return { start: "", end: available, recent: undefined }
  return annual ? range(`${year - 14}-01-01`, now, 10) : range(daysBefore(available, 29), available)
}

export function dailyStart(query: PublicQuery) {
  return query.start || daysBefore(query.end, 14)
}
