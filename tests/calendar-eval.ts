import assert from "node:assert/strict"
import { fromSheet } from "../server/import"
import { ask, QueryClarification } from "../server/query"
import type { Plan } from "../shared/model"

const folder = new URL("./eval/calendar/", import.meta.url)
const csv = await Bun.file(new URL("orders.csv", folder)).text()
const raw = await Bun.file(new URL("questions.jsonl", folder)).text()
assert.equal(Bun.SHA256.hash(csv, "hex"), "4e96ad270bdb77268395959bd1445a96ec60d331d5dfb6805d3afee15ded048c")
assert.equal(Bun.SHA256.hash(raw, "hex"), "670c21d7fa9d9f7d31471b8fa33f616dc84849e4206a604996e16c797c808a27")
const [columns, ...rows] = csv
  .trim()
  .split("\n")
  .map((row) => row.split(","))
type Case = {
  id: number
  q: string
  parent?: number
  restricted?: boolean
  stop?: string
  metric?: string
  start?: string
  end?: string
  region?: string
  channel?: string
  total?: number
  previous?: number
  compare?: string
  by?: string
  limit?: number
  values?: Record<string, number>
}
const cases: Case[] = raw
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
assert.equal(rows.length, 23)
assert.equal(new Set(cases.map((item) => item.id)).size, 28)
const model = fromSheet({ name: "跨年订单", columns, rows })
const restricted = fromSheet({
  name: "有限权限",
  columns: columns.slice(0, -1),
  rows: rows.map((row) => row.slice(0, -1)),
})
const history = new Map<number, Plan>()
const equal = (a?: number, b?: number) =>
  a === b || (a !== undefined && b !== undefined && Math.abs(a - b) < 0.005)
async function evaluate(item: Case) {
  const previous = item.parent ? history.get(item.parent) : undefined
  if (item.parent && !previous) return { ok: false, reason: "missing parent" }
  const result = await ask(item.restricted ? restricted : model, item.q, previous, { mode: "rules" }).catch(
    (error: unknown) => {
      if (error instanceof QueryClarification || (error instanceof Error && error.name === "Error")) return error
      throw error
    },
  )
  if (result instanceof Error) return { ok: !!item.stop, reason: result.message }
  const plan = result.plan
  history.set(item.id, plan)
  const filters = [item.region && `data.c4=${item.region}`, item.channel && `data.c5=${item.channel}`].filter(
    Boolean,
  )
  const actual = {
    label: result.metric.label,
    total: result.total,
    previous: result.previous,
    values: Object.fromEntries(result.rows.map((row) => [row.label, row.value])),
  }
  const semantic =
    (item.metric === actual.label || (item.metric === "订单量" && actual.label === "订单数")) &&
    item.start === plan.start &&
    item.end === plan.end &&
    item.compare === plan.compare &&
    plan.group === (item.by === "地区" ? "data.c4" : item.by === "渠道" ? "data.c5" : undefined) &&
    item.limit === plan.limit &&
    plan.order === (item.limit ? "desc" : undefined) &&
    !plan.measures &&
    !plan.pivot &&
    !plan.grain &&
    !plan.drivers &&
    !plan.contribution &&
    !plan.rankBy &&
    JSON.stringify(filters) === JSON.stringify(plan.filters.map((f) => `${f.field}=${f.value}`).sort())
  const numeric =
    equal(item.total, actual.total) &&
    equal(item.previous, actual.previous) &&
    (!item.values ||
      (Object.keys(item.values).length === result.rows.length &&
        result.rows.every((row) => equal(item.values?.[row.label], row.value))))
  return { ok: !item.stop && semantic && numeric, semantic, numeric, actual, ...(!semantic ? { plan } : {}) }
}
const results: ({ id: number; stop: boolean } & Awaited<ReturnType<typeof evaluate>>)[] = []
for (const item of cases) results.push({ id: item.id, stop: !!item.stop, ...(await evaluate(item)) })
const summarize = (items: typeof results) => ({
  pass: items.filter((item) => item.ok).length,
  total: items.length,
  missed: items.filter((item) => !item.ok).map((item) => item.id),
})
console.log(
  JSON.stringify(
    {
      mode: "rules",
      answers: summarize(results.filter((r) => !r.stop)),
      refusals: summarize(results.filter((r) => r.stop)),
      results,
    },
    null,
    2,
  ),
)
