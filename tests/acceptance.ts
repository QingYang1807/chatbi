import assert from "node:assert/strict"
import { fromSheet } from "../server/import"
import { ask } from "../server/query"
import type { Plan } from "../shared/model"

type Metric = "销售额" | "毛利润" | "毛利率" | "订单量" | "去重客户数" | "客单价"
type Case = {
  id: string
  kind: string
  question: string
  period: string
  metric: Metric
  parent?: string
  compare?: "year" | "previous"
  region?: string
  channel?: string
  best?: "地区"
}
type Value = { total: number; previous?: number; label?: string }
const folder = new URL("./eval/acceptance/", import.meta.url)
const csv = await Bun.file(new URL("orders.csv", folder)).text()
const raw = await Bun.file(new URL("questions.jsonl", folder)).text()
assert.equal(Bun.SHA256.hash(csv, "hex"), "19ea2a16d23178f4763bd1e575d36239926ce4ef7e5f9deeb49321a9a5b7ab88")
assert.equal(Bun.SHA256.hash(raw, "hex"), "85168dc97d01baa1101fc172db6a609fa87311c4d28f30bbdcd3b1d8b06773c0")
const [columns, ...rows] = csv
  .trim()
  .split(/\r?\n/)
  .map((line) => line.split(","))
const orders = rows.map((cells) => Object.fromEntries(columns.map((key, i) => [key, cells[i]])))
const cases: Case[] = raw
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
assert.equal(orders.length, 18)
assert.equal(new Set(cases.map((c) => c.id)).size, 16)

// Oracle uses only cell values and the explicit scope attached to each frozen case.
function expected(c: Case): Value {
  function compute(period: string, region = c.region) {
    const part = orders.filter((r) => {
      const date = r.日期
      const inside = period.endsWith("Q1")
        ? date >= `${period.slice(0, 4)}-01-01` && date <= `${period.slice(0, 4)}-03-31`
        : date.startsWith(`${period}-`)
      return inside && (!region || r.地区 === region) && (!c.channel || r.渠道 === c.channel)
    })
    assert(part.length > 0)
    const sum = (field: string) => part.reduce((acc, r) => acc + Number(r[field]), 0)
    switch (c.metric) {
      case "订单量":
        return part.length
      case "去重客户数":
        return new Set(part.map((r) => r.客户编号)).size
      case "毛利率":
        return (sum("毛利润") * 100) / sum("销售额")
      case "客单价":
        return sum("销售额") / part.length
      default:
        return sum(c.metric)
    }
  }
  if (c.best) {
    const ranked = [...new Set(orders.map((row) => row.地区))]
      .map((label) => ({ label, total: compute(c.period, label) }))
      .sort((a, b) => b.total - a.total)
    assert(ranked[0].total > ranked[1].total)
    return ranked[0]
  }
  const total = compute(c.period)
  if (!c.compare) return { total }
  const period =
    c.compare === "year"
      ? c.period.replace("2026", "2025")
      : `2026-${String(Number(c.period.slice(-2)) - 1).padStart(2, "0")}`
  return { total, previous: compute(period) }
}
const truth = cases.map(expected)
// Hand-counted independent checks keep a typo in the reference calculation from changing the score.
assert.deepEqual(
  truth.map((r) => r.total),
  [4500, 260, 1200, 3, 800, 20, 6, 600, 1400, 350, 225, 4500, 700, 280, 1800, 300],
)
assert.deepEqual(
  truth.flatMap((r) => (r.previous === undefined ? [] : [r.previous])),
  [3100, 200, 160, 1500, 260],
)
assert.equal(truth[4].label, "华南")

delete Bun.env.CHATBI_MODEL_URL
delete Bun.env.CHATBI_MODEL_KEY
delete Bun.env.CHATBI_MODEL
delete Bun.env.CHATBI_CODEX_BIN
const model = fromSheet({ name: "销售台账", columns, rows })
const history = new Map<string, Plan>()
const close = (got: number | undefined, want: number) => got !== undefined && Math.abs(got - want) < 0.0051
async function evaluate(c: Case, ref: Value) {
  const previous = c.parent ? history.get(c.parent) : undefined
  if (c.parent && !previous) return { ok: false, reason: "missing parent" }
  const result = await ask(model, c.question, previous, { mode: "rules" }).catch(() => undefined)
  if (!result) return { ok: false, reason: "no answer" }
  history.set(c.id, result.plan)
  const label = result.metric.label
  const metric = label === c.metric || (c.metric === "订单量" && label === "订单数")
  if (c.best) {
    const first = result.rows[0]
    return {
      ok: metric && first?.label === ref.label && close(first?.value, ref.total),
      actual: { metric: label, total: first?.value, label: first?.label },
    }
  }
  const compare = ref.previous === undefined || close(result.previous, ref.previous)
  return {
    ok: metric && close(result.total, ref.total) && compare,
    actual: { metric: label, total: result.total, previous: result.previous },
  }
}
const results: { id: string; kind: string; ok: boolean; expected: Value }[] = []
for (const [i, c] of cases.entries()) {
  results.push({ id: c.id, kind: c.kind, expected: truth[i], ...(await evaluate(c, truth[i])) })
}
const summary = (items: typeof results) => ({ pass: items.filter((r) => r.ok).length, total: items.length })
const report = {
  timestamp: new Date().toISOString(),
  mode: "rules",
  ...summary(results),
  groups: Object.fromEntries(
    [...new Set(results.map((r) => r.kind))].map((kind) => [
      kind,
      summary(results.filter((r) => r.kind === kind)),
    ]),
  ),
  results,
}
console.log(JSON.stringify(report, null, 2))
