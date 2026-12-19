import { z } from "zod"
import type { Answer } from "../../shared/model"
import type { PublicData, PublicQuery, PublicResult } from "../../shared/public"
import { isAnnual } from "./period"

const safeYear = /^\d{4}$/
const date = z.iso.date()
export function prepare(query: PublicQuery, data: PublicData): PublicResult {
  const annual = isAnnual(query.provider)
  const start = annual ? query.start.slice(0, 4) : query.start
  const end = annual ? query.end.slice(0, 4) : query.end
  if (!data.series.length || !data.sources.length || data.sources.some((s) => !s.url.startsWith("https://")))
    throw new Error("公开数据缺少可核对的来源，已停止分析。")
  const series = data.series.map((s) => {
    const seen = new Set<string>()
    const points = s.points
      .filter((p) => {
        if (!(annual ? safeYear.test(p.date) : date.safeParse(p.date).success) || !Number.isFinite(p.value))
          throw new Error("公开序列存在无效日期或非数值，已停止计算。")
        if (p.date < start || p.date > end) return false
        if (seen.has(p.date)) throw new Error("公开序列在同一日期有多条记录，无法确定唯一观测。")
        seen.add(p.date)
        return true
      })
      .sort((a, b) => a.date.localeCompare(b.date))
    if (!points.length) throw new Error(`${s.label}在所查期间没有已发布数据。请扩大时间范围或查询最新可用值。`)
    return { label: s.label, points }
  })
  const common = commonDates(series).at(-1)
  if (!start && series.length > 1 && !common)
    throw new Error("所选对象的最新数据没有共同日期，请指定较长的时间区间。")
  const latest = series
    .map((s) => s.points.at(-1)?.date ?? "")
    .sort()
    .at(-1)
  const lower = query.recent ? String(Number(latest) - query.recent + 1) : start || common
  const selected = series.map((s) => ({
    label: s.label,
    points: s.points.filter((p) => (!lower || p.date >= lower) && (start || p.date === common)),
  }))
  if (selected.some((s) => !s.points.length))
    throw new Error("部分对象在近期没有已发布数据，请扩大范围或减少比较对象。")
  const missing = annual
    ? selected
        .map((s) => {
          const from = Number(query.recent ? lower : start || common)
          const to = Number(query.recent ? latest : start ? end : common)
          const observed = new Set(s.points.map((p) => p.date))
          const vacant = Array.from({ length: to - from + 1 }, (_, i) => String(from + i)).filter(
            (year) => !observed.has(year),
          )
          return vacant.length
            ? `${s.label}缺 ${vacant.slice(0, 4).join("、")}${vacant.length > 4 ? ` 等 ${vacant.length} 年` : ""}`
            : ""
        })
        .filter(Boolean)
    : []
  const coverage = missing.length ? `${missing.join("，")}，未以零补齐。` : ""
  const notice = query.recent
    ? `按最近发布年份回看 ${query.recent} 年。`
    : !start
      ? "展示最近可用的共同观测期。"
      : ""
  return {
    ...data,
    query,
    sourceNote: data.note,
    series: selected,
    fetchedAt: Date.now(),
    insights: [],
    note: [notice, coverage, data.note].filter(Boolean).join(" "),
  }
}

function commonDates(series: PublicData["series"]) {
  const others = series.slice(1).map((s) => new Set(s.points.map((p) => p.date)))
  return series[0].points.map((p) => p.date).filter((d) => others.every((set) => set.has(d)))
}

function fmt(n: number) {
  return n.toLocaleString("zh-CN", { maximumFractionDigits: Math.abs(n) >= 100 ? 2 : 6 })
}
function amount(n: number, unit: string) {
  if (!unit.startsWith("亿") && Math.abs(n) >= 1e8 && /^(人|美元|国际元|次|吨)$/.test(unit))
    return Math.abs(n) >= 1e12 ? `${fmt(n / 1e12)} 万亿${unit}` : `${fmt(n / 1e8)} 亿${unit}`
  return `${fmt(n)}${unit ? ` ${unit}` : ""}`
}
function movement(a: number, b: number, unit: string) {
  if (a === b) return "持平"
  const delta = `${b > a ? "增加" : "减少"} ${amount(Math.abs(b - a), unit === "%" ? "个百分点" : unit)}`
  return unit === "%" || a <= 0 || b < 0
    ? delta
    : `${delta}（${b > a ? "+" : ""}${(((b - a) / a) * 100).toLocaleString("zh-CN", { maximumFractionDigits: 3 })}%）`
}

export function toAnswer(data: PublicResult, usage?: Answer["usage"]): Answer {
  const q = data.query
  const annual = isAnnual(q.provider)
  const unit = q.unit
  const insights: string[] = []
  const latest = commonDates(data.series).at(-1)
  const together = latest
    ? data.series
        .map((s) => ({ label: s.label, value: s.points.find((p) => p.date === latest)?.value ?? Number.NaN }))
        .sort((a, b) => b.value - a.value)
    : []
  const values = together.map((s) => `${s.label} ${amount(s.value, unit)}`).join("，")
  if (data.series.length > 1 && latest) {
    const gap = together[0].value - together[together.length - 1].value
    insights.push(
      `${latest} 年期${q.label}，${values}。${gap > 0 ? `最高与最低相差 ${amount(gap, unit === "%" ? "个百分点" : unit)}。` : "所选对象数值相同。"}`.replace(
        " 年期",
        annual ? " 年" : " ",
      ),
    )
  }
  if (!latest) insights.push("各序列没有共同观测期，以下仅比较各自的期初与期末。")
  for (const s of data.series) {
    const first = s.points[0]
    const last = s.points.at(-1) ?? first
    const subject = `${s.label}${data.series.length === 1 ? ` · ${q.label}` : ""}`
    if (s.points.length === 1) {
      if (!latest || data.series.length === 1)
        insights.push(`${first.date}，${subject}为 ${amount(first.value, unit)}。`)
      continue
    }
    const span = Number(last.date) - Number(first.date)
    const rate =
      annual && span > 1 && first.value > 0 && last.value > 0 && unit !== "%"
        ? `，年均复合变化率 ${((last.value / first.value) ** (1 / span) * 100 - 100).toFixed(2)}%`
        : ""
    insights.push(
      `${subject}从 ${first.date} 的 ${amount(first.value, unit)} 到 ${last.date} 的 ${amount(last.value, unit)}，${movement(first.value, last.value, unit)}${rate}。`,
    )
    const previous = s.points.at(-2)
    if (annual && span > 1 && previous && Number(previous.date) + 1 === Number(last.date))
      insights.push(`${s.label} ${last.date} 年同比${movement(previous.value, last.value, unit)}。`)
    if (s.points.length >= 3 && data.series.length <= 2) {
      const ordered = s.points.toSorted((a, b) => a.value - b.value)
      const high = ordered[ordered.length - 1]
      const low = ordered[0]
      const sum = s.points.reduce((a, b) => a + b.value, 0)
      const extra =
        q.provider === "npm"
          ? `，有记录的 ${s.points.length} 天合计 ${amount(sum, unit)}`
          : annual
            ? ""
            : `，各观测日均值 ${amount(sum / s.points.length, unit)}`
      insights.push(
        `${s.label}区间高点为 ${high.date} 的 ${amount(high.value, unit)}，低点为 ${low.date} 的 ${amount(low.value, unit)}${extra}。`,
      )
    }
  }
  const rows = data.series[0].points.map((p) => ({ label: p.date, value: p.value }))
  return {
    publicData: { ...data, insights },
    title: `${data.series.map((s) => s.label).join("、")} · ${q.label}`,
    summary: insights[0],
    source: usage ? "llm" : "semantic",
    usage,
    metric: { id: q.indicator, label: q.label, unit, table: "", field: "", agg: "avg" },
    plan: { metric: "", filters: [] },
    rows: [],
    chart: rows.length > 1 ? "line" : data.series.length > 1 ? "bar" : "number",
    sql: "",
    params: [],
    total: rows[rows.length - 1].value,
  }
}
