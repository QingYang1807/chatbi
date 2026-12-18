// Independent, frozen holdout. Do not use these cases for prompt tuning.
import assert from "node:assert/strict"
import { fromSheet } from "../server/import"
import { ask } from "../server/query"
import type { Answer, Plan } from "../shared/model"

const files = new URL("./eval/independent/", import.meta.url)
const csv = await Bun.file(new URL("./eval/distributor.csv", import.meta.url)).text()
const raw = await Bun.file(new URL("questions.jsonl", files)).text()
assert.equal(Bun.SHA256.hash(csv, "hex"), "668b2ed17cd90a6496545af359a088701315b061e80bf26f9512c93bf8fe0d93")
assert.equal(Bun.SHA256.hash(raw, "hex"), "edcddcba89bd25c944b6ad977e5b55d4c9f2ba9d8def11cc73ccbe83783b048e")
const periods = {
  Q1: ["2026-01-01", "2026-03-31"],
  prior: ["2025-01-01", "2025-03-31"],
  Jan: ["2026-01-01", "2026-01-31"],
  Feb: ["2026-02-01", "2026-02-28"],
  Mar: ["2026-03-01", "2026-03-31"],
  JanFeb: ["2026-01-01", "2026-02-28"],
} as const
type Case = {
  id: string
  family: string
  question: string
  parent?: string
  period: keyof typeof periods
  metrics: string[]
  group?: "地区" | "渠道" | "月份"
  filter?: Record<string, string>
  yoy?: boolean
  top?: number
  analysis?: "growth" | "delta" | "contribution" | "drivers"
  direction?: "down"
  reject?: boolean
}
const cases: Case[] = raw
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
assert.equal(new Set(cases.map((c) => c.id)).size, 28)
const [columns, ...rows] = csv
  .trim()
  .split(/\r?\n/)
  .map((line) => line.split(","))
assert.equal(rows.length, 14)
const orders = rows.map((cells) => Object.fromEntries(columns.map((key, i) => [key, cells[i]])))
type Row = (typeof orders)[number]

function amount(source: Row[], label: string) {
  const sum = (key: string) => source.reduce((acc, r) => acc + Math.round(100 * Number(r[key])), 0) / 100
  if (label === "销售额" || label === "毛利润") return sum(label)
  if (label === "订单量") return source.length
  if (label === "去重客户数") return new Set(source.map((row) => row.客户编号)).size
  if (label === "客单价") return sum("销售额") / source.length
  if (label === "毛利率") return (100 * sum("毛利润")) / sum("销售额")
  throw new Error("Unknown reference metric")
}
function select(c: Case, previous = false) {
  const [start, end] = periods[c.period]
  const date = (text: string) => (previous ? text.replace("2026", "2025") : text)
  return orders.filter(
    (row) =>
      row.日期 >= date(start) &&
      row.日期 <= date(end) &&
      Object.entries(c.filter ?? {}).every(([k, v]) => row[k] === v),
  )
}
function buckets(c: Case, previous = false) {
  const group = c.group
  if (!group) return new Map<string, Row[]>()
  const data = new Map<string, Row[]>()
  for (const row of select(c, previous)) {
    const label = group === "月份" ? row.日期.slice(0, 7).replace("2025-", "2026-") : row[group]
    data.set(label, [...(data.get(label) ?? []), row])
  }
  return data
}
const close = (actual: number | undefined | null, want: number) =>
  typeof actual === "number" && Math.abs(actual - want) < 0.0051

function verify(c: Case, a: Answer) {
  const bad = new Set<string>()
  function check(ok: boolean, name: string) {
    if (!ok) bad.add(name)
  }
  const range = periods[c.period]
  const main = c.metrics[0]
  const total = amount(select(c), main)
  const previous = amount(select(c, true), main)
  const current = buckets(c)
  const prior = buckets(c, true)
  const label = (id: string) => (id === "data.c4" ? "地区" : id === "data.c5" ? "渠道" : id)
  const group = a.plan.grain === "month" ? "月份" : label(a.plan.group ?? "")
  const filters = Object.entries(c.filter ?? {})
  check(a.plan.start === range[0] && a.plan.end === range[1], "dates")
  check(a.plan.compare === (c.yoy ? "year" : undefined), "comparison")
  check(
    a.plan.filters.length === filters.length &&
      filters.every(([k, v]) => a.plan.filters.some((f) => label(f.field) === k && f.value === v)),
    "filters",
  )
  check(group === (c.group ?? ""), "group")
  const values = a.measures?.length
    ? a.measures
    : [{ metric: a.metric, total: a.total, previous: a.previous, values: a.rows }]
  check(values.length === c.metrics.length, "metric-count")
  for (const metric of c.metrics) {
    const item = values.find((v) => v.metric.label === metric)
    check(!!item, "metric")
    if (!item) continue
    if (!c.top) {
      check(close(item.total, amount(select(c), metric)), "current")
      if (c.yoy) check(close(item.previous, amount(select(c, true), metric)), "previous")
    }
    if (!c.group || c.analysis) continue
    const entries = [...current]
      .map(([key, subset]) => ({ key, value: amount(subset, metric) }))
      .sort((x, y) => y.value - x.value)
    const wanted = c.top ? entries.slice(0, c.top) : entries
    check(item.values.length === wanted.length, "row-count")
    for (const expected of wanted) {
      const row = item.values.find((r) => r.label === expected.key)
      check(close(row?.value, expected.value), "grouped-values")
      if (c.yoy) check(close(row?.previous, amount(prior.get(expected.key) ?? [], metric)), "grouped-previous")
    }
  }
  const keys = new Set([...current.keys(), ...prior.keys()])
  const scores = [...keys].map((key) => {
    const now = amount(current.get(key) ?? [], main)
    const before = amount(prior.get(key) ?? [], main)
    const delta = now - before
    return { key, delta, now, before, score: c.analysis === "growth" ? (delta * 100) / before : delta }
  })
  if (c.analysis === "growth" || c.analysis === "delta") {
    const sorted = scores
      .filter((r) => Number.isFinite(r.score))
      .sort((x, y) => (c.direction === "down" ? x.score - y.score : y.score - x.score))
    const ranked = a.ranking?.items ?? []
    check(a.ranking?.by === c.analysis, "ranking-type")
    check(ranked.length === c.top, "rank-count")
    // If multiple channels tie, any channel with the correct score is acceptable.
    check(
      ranked.every(
        (r, i) =>
          close(r.score, sorted[i]?.score) && scores.some((s) => s.key === r.label && close(r.score, s.score)),
      ),
      "ranking-values",
    )
  }
  if (c.analysis === "contribution") {
    check(close(a.contribution?.delta, total - previous), "delta")
    check(close(a.contribution?.difference, 0), "reconcile")
    check(a.contribution?.rows.length === scores.length, "contribution-count")
    for (const ref of scores) {
      const part = a.contribution?.rows.find((row) => row.label === ref.key)
      check(
        close(part?.delta, ref.delta) &&
          close(part?.current ?? 0, ref.now) &&
          close(part?.previous ?? 0, ref.before),
        "contribution-values",
      )
    }
  }
  if (c.analysis === "drivers") {
    const orders = select(c).length
    const before = select(c, true).length
    const d = a.drivers
    check(close(d?.delta, total - previous) && close(d?.difference, 0), "drivers-total")
    check(
      close(d?.orders.current, orders) && close(d?.orders.previous, before) && close(d?.orders.effect, 0),
      "orders-effect",
    )
    check(
      close(d?.ticket.current, total / orders) &&
        close(d?.ticket.previous, previous / before) &&
        close(d?.ticket.effect, total - previous),
      "ticket-effect",
    )
  }
  return [...bad]
}

// Only run the rules engine against the frozen sample. No external endpoint, model or credentials.
delete Bun.env.CHATBI_MODEL_URL
delete Bun.env.CHATBI_MODEL_KEY
delete Bun.env.CHATBI_MODEL
delete Bun.env.CHATBI_CODEX_BIN
const data = fromSheet({ name: "经销商", columns, rows })
const history = new Map<string, Plan>()
async function score(c: Case): Promise<string[]> {
  const parent = c.parent ? history.get(c.parent) : undefined
  if (c.parent && !parent) return ["unavailable-parent"]
  const answer = await ask(data, c.question, parent, { mode: "rules" }).catch((error: unknown) => error)
  if (answer instanceof Error) {
    const userMessage =
      /[\u4e00-\u9fff]/.test(answer.message) && !(answer instanceof TypeError || answer instanceof ReferenceError)
    if (c.reject && userMessage) return []
    return [userMessage ? "unexpected-refusal" : "runtime-error"]
  }
  if (!answer || typeof answer !== "object" || !("plan" in answer)) return ["invalid-response"]
  const result = answer as Answer
  history.set(c.id, result.plan)
  return c.reject ? ["unsafe-answer"] : verify(c, result)
}
const results: { id: string; family: string; ok: boolean; reasons: string[] }[] = []
for (const c of cases) {
  const reasons = await score(c)
  results.push({ id: c.id, family: c.family, ok: !reasons.length, reasons })
}
function summary(group: typeof results) {
  const passed = group.filter((r) => r.ok).length
  return { passed, total: group.length, percent: Number(((100 * passed) / group.length).toFixed(2)) }
}
const outcome = {
  instant: new Date().toISOString(),
  total: summary(results),
  families: Object.fromEntries(
    [...new Set(results.map((r) => r.family))].map((k) => [k, summary(results.filter((r) => r.family === k))]),
  ),
  results,
}
const output = JSON.stringify(outcome, null, 2)
// Emit to stdout so the historical results stay immutable.
console.log(output)
