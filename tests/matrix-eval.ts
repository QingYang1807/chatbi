import assert from "node:assert/strict"
import { fromSheet } from "../server/import"
import { ask, QueryClarification } from "../server/query"
import type { Model, Plan } from "../shared/model"

const folder = new URL("./eval/matrix/", import.meta.url)
const manifest = await Bun.file(new URL("frozen.sha256", folder)).text()
async function read(name: string) {
  const text = await Bun.file(new URL(name, folder)).text()
  assert(manifest.includes(`${Bun.SHA256.hash(text, "hex")}  tests/eval/matrix/${name}\n`))
  return text.trim().split("\n")
}
const [columns, ...rows] = (await read("jobs.csv")).map((line) => line.split(","))
const [keys, ...clients] = (await read("clients.csv")).map((line) => line.split(","))
const source = fromSheet({ name: "制作订单", columns, rows })
const customer = fromSheet({ name: "委托方", columns: keys, rows: clients }).tables[0]
const model: Model = {
  ...source,
  tables: [source.tables[0], { ...customer, id: "buyers", key: "c1" }],
  relations: [{ from: "data", field: "c3", to: "buyers", key: "c1" }],
}
type Case = {
  q: string
  parent?: number
  metric?: string
  start?: string
  end?: string
  x?: string
  y?: string
  filter?: string
  total?: number
  previous?: number
  compare?: string
  stop?: string
}
const questions: Case[] = (await read("questions.jsonl")).map((line) => JSON.parse(line))
assert.equal(questions.length, 18)
assert.equal(rows.length, 13)
assert.equal(clients.length, 5)
// The reference values use only the raw cells and the frozen hand counts.
type Row = Record<string, string>
const jobs: Row[] = rows.map((row) => {
  const c = clients.find((r) => r[0] === row[2])
  assert(c)
  return Object.fromEntries([
    ...columns.map((key, i) => [key, row[i]]),
    ...keys.map((key, i) => [key, c[i]]),
    ["月", row[1].slice(0, 7)],
  ])
})
const history = new Map<number, Plan>()
const close = (a: number | null | undefined, b: number | null | undefined) =>
  a === b || (a != null && b != null && Math.abs(a - b) < 1e-7)
async function evaluate(item: Case, id: number) {
  const base = item.parent ? history.get(item.parent) : undefined
  if (item.parent && !base) return { ok: false, reason: "missing parent" }
  const start = item.start ?? "2026-04-01"
  const end = item.end ?? "2026-06-30"
  const select = (prior: boolean) =>
    jobs
      .filter((r) => {
        const date = prior ? r.日期.replace("2025", "2026") : r.日期
        return (
          r.日期.startsWith(prior ? "2025" : "2026") &&
          date >= start &&
          date <= end &&
          (!item.filter || r.行业 === item.filter || r.签约方式 === item.filter)
        )
      })
      .map((r) => ({ ...r, 月: r.月.replace("2025", "2026") }))
  const current: Row[] = select(false)
  const before: Row[] = item.compare ? select(true) : []
  function value(set: Row[]) {
    if (!set.length) return null
    const revenue = set.reduce((s, r) => s + Number(r.销售额), 0)
    const profit = set.reduce((s, r) => s + Number(r.毛利润), 0)
    switch (item.metric) {
      case "订单量":
        return set.length
      case "毛利润":
        return profit
      case "客单价":
        return revenue / set.length
      case "毛利率":
        return (100 * profit) / revenue
      case "去重客户数":
        return new Set(set.map((r) => r.客户编号)).size
      default:
        return revenue
    }
  }
  if (!item.stop) assert.equal(value(current), item.total)
  if (item.compare) assert.equal(value(before), item.previous)
  const a = await ask(model, item.q, base, { mode: "rules" }).catch((e: unknown) => {
    if (e instanceof QueryClarification || (e instanceof Error && e.name === "Error")) return e
    throw e
  })
  if (a instanceof Error) return { ok: !!item.stop, reason: a.message }
  history.set(id, a.plan)
  const grid = a.pivot
  const misses: string[] = []
  const plan = a.plan
  const filter = item.filter ? (item.filter === "餐饮" ? "buyers.c2" : "data.c5") : undefined
  if (
    plan.start !== start ||
    plan.end !== end ||
    plan.compare !== item.compare ||
    a.metric.label !== item.metric ||
    grid?.row !== item.y ||
    grid?.column !== item.x ||
    plan.filters.length !== (item.filter ? 1 : 0) ||
    plan.filters[0]?.field !== filter ||
    plan.filters[0]?.value !== item.filter
  )
    misses.push("scope")
  if (!close(a.total, item.total) || !close(a.previous, item.previous)) misses.push("total")
  const y = item.y ?? ""
  const x = item.x ?? ""
  const labels = (key: string, axis: { label: string }[]) => {
    const expected = new Set([...current, ...before].map((r) => r[key]))
    return axis.length === expected.size && axis.every((d) => expected.delete(d.label))
  }
  if (!grid || !labels(y, grid.rows) || !labels(x, grid.columns)) misses.push("axis")
  function verify(actual: { value: number | null; previous: number | null }, row?: string, col?: string) {
    const match = (r: Row) => (!row || r[y] === row) && (!col || r[x] === col)
    if (!close(actual.value, value(current.filter(match))) || !close(actual.previous, value(before.filter(match))))
      misses.push(`${row} × ${col}`)
  }
  grid?.rows.forEach((r, i) => {
    verify(r, r.label)
    grid.columns.forEach((c, j) => {
      verify(grid.cells[i][j], r.label, c.label)
    })
  })
  grid?.columns.forEach((c) => {
    verify(c, undefined, c.label)
  })
  return {
    ok: !item.stop && !misses.length,
    total: a.total,
    previous: a.previous,
    axes: [grid?.row, grid?.column],
    ...(misses.length ? { misses, plan } : {}),
  }
}
const results = []
for (const [i, q] of questions.entries())
  results.push({ id: i + 1, stop: !!q.stop, ...(await evaluate(q, i + 1)) })
console.log(
  JSON.stringify(
    {
      mode: "rules",
      answered: results.filter((r) => r.ok && !r.stop).length,
      refused: results.filter((r) => r.ok && r.stop).length,
      results,
    },
    null,
    2,
  ),
)
