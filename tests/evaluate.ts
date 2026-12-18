import { Database } from "bun:sqlite"
import { budgetUsage, configureBudgets, setBudget } from "../server/budget"
import { fromSheet } from "../server/import"
import { ask, QueryClarification } from "../server/query"
import type { Answer, Model, Plan } from "../shared/model"

type Case = {
  question: string
  category: string
  source: string
  split: string
  previous?: Plan
  expected: {
    action: "ready" | "clarify" | "reject"
    metric?: string
    total?: number
    previous?: number
    start?: string
    end?: string
    filters?: string[]
    group?: string
    grain?: string
    order?: string
    limit?: number
    compare?: string
    values?: Record<string, number>
  }
}
type Observation = {
  action: string
  exact: boolean
  numeric: boolean
  elapsed: number
  category: string
  split: string
  source: string
  expected: string
  id: number
}

async function sheet(name: string) {
  const text = await Bun.file(new URL(`../docs/prompts/fixtures/${name}.csv`, import.meta.url)).text()
  const rows = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(","))
  return fromSheet({ name, columns: rows[0], rows: rows.slice(1) })
}
const source = await sheet("订单")
const customers = (await sheet("客户")).tables[0]
const full: Model = {
  ...source,
  tables: [source.tables[0], { ...customers, id: "customers" }],
  relations: [{ from: "data", field: "c3", to: "customers", key: "c1" }],
}
const restricted = {
  ...full,
  metrics: full.metrics.filter((m) => m.id !== "sum_c7"),
  tables: full.tables.map((t) => ({
    ...t,
    fields: t.fields.filter((f) => f.id !== "c7"),
    rows: t.rows.map((row) => Object.fromEntries(Object.entries(row).filter(([id]) => id !== "c7"))),
  })),
}
const cases: Case[] = (await Bun.file(new URL("./eval/queries.jsonl", import.meta.url)).text())
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
if (cases.length < 100) throw new Error("评估题不足 100 条")
const development = Bun.argv.includes("--development")
const budget = { context: 4096, dailyCalls: 200, allowRemote: false, dailyCost: 0 }
using db = new Database(":memory:")
configureBudgets(db)
// The evaluation process is hermetic: never inherit a remote provider or attach a key.
delete process.env.CHATBI_MODEL_KEY
delete process.env.CHATBI_CODEX_BIN
process.env.CHATBI_MODEL_URL = "http://127.0.0.1:11434/v1"
process.env.CHATBI_MODEL = "qwen3.5:9b"
const available = Bun.argv.includes("--offline")
  ? ""
  : await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(1500), redirect: "error" })
      .then((r) => r.text())
      .catch(() => "")
const live = available.includes("qwen3.5:9b")
const compared = (n: number | undefined, expected: number | undefined) =>
  expected === undefined ? n === undefined : n !== undefined && Math.abs(n - expected) < 1e-7
const ordered = (items: unknown[]) => JSON.stringify([...items].sort())
function compare(entry: Case, answer?: Answer) {
  if (!answer || entry.expected.action !== "ready") return { numeric: false, exact: false }
  const expected = entry.expected
  const plan = answer.plan
  const numeric =
    compared(answer.total, expected.total) &&
    compared(answer.previous, expected.previous) &&
    (!expected.values ||
      (Object.keys(expected.values).length === answer.rows.length &&
        answer.rows.every((row) => compared(row.value, expected.values?.[row.label]))))
  const exact =
    plan.metric === expected.metric &&
    plan.start === expected.start &&
    plan.end === expected.end &&
    plan.group === expected.group &&
    plan.grain === expected.grain &&
    plan.order === expected.order &&
    plan.limit === expected.limit &&
    plan.compare === expected.compare &&
    !plan.contribution &&
    !plan.measures &&
    ordered(plan.filters.map((f) => f.value)) === ordered(expected.filters ?? [])
  return { numeric, exact }
}

function summarize(rows: Observation[]) {
  const times = rows.map((r) => r.elapsed).sort((a, b) => a - b)
  const answers = rows.filter((r) => r.expected === "ready")
  const refusals = rows.filter((r) => r.expected !== "ready")
  const rate = (yes: number, total: number) => ({
    count: yes,
    of: total,
    rate: total ? Number((yes / total).toFixed(4)) : null,
  })
  return {
    total: rows.length,
    numeric: rate(answers.filter((r) => r.numeric).length, answers.length),
    semantic: rate(answers.filter((r) => r.exact).length, answers.length),
    both: rate(answers.filter((r) => r.numeric && r.exact).length, answers.length),
    coverage: rate(answers.filter((r) => r.action === "ready").length, answers.length),
    refusal: rate(refusals.filter((r) => r.action === "reject" || r.action === "clarify").length, refusals.length),
    refusalType: rate(refusals.filter((r) => r.action === r.expected).length, refusals.length),
    clarified: rows.filter((r) => r.action === "clarify").length,
    errors: rows.filter((r) => r.action === "error").length,
    p50ms: Number(times[Math.ceil(rows.length * 0.5) - 1].toFixed(2)),
    p95ms: Number(times[Math.ceil(rows.length * 0.95) - 1].toFixed(2)),
    missed: rows
      .filter((r) => (r.expected === "ready" ? !r.exact || !r.numeric : r.action !== r.expected))
      .map((r) => r.id),
  }
}
const results = []
for (const mode of ["rules", "model", "hybrid"] as const) {
  if (mode !== "rules" && !live) continue
  const rows: Observation[] = []
  setBudget(mode, budget, db)
  for (const [i, entry] of cases.entries()) {
    if (development && entry.split !== "development") continue
    const start = performance.now()
    let action = "ready"
    let answer: Answer | undefined
    try {
      answer = await ask(entry.category === "权限" ? restricted : full, entry.question, entry.previous, {
        space: mode,
        mode,
        provider: "api",
        db,
      })
    } catch (error) {
      action =
        error instanceof QueryClarification
          ? "clarify"
          : error instanceof Error &&
              error.name === "Error" &&
              !/模型不可用|额度|超时|无效|预算|限额/.test(error.message)
            ? "reject"
            : "error"
    }
    rows.push({
      id: i + 1,
      category: entry.category,
      source: entry.source,
      split: entry.split,
      expected: entry.expected.action,
      action,
      ...compare(entry, answer),
      elapsed: performance.now() - start,
    })
  }
  const usage = budgetUsage(mode, db)
  const all = summarize(rows)
  const sections = Object.fromEntries(
    [
      "development",
      ...(development ? [] : ["holdout"]),
      "synthetic",
      "manual-example",
      "kit",
      ...new Set(cases.map((c) => c.category)),
    ].map((key) => [key, summarize(rows.filter((r) => [r.source, r.category, r.split].includes(key)))]),
  )
  const record = {
    mode,
    all,
    sections,
    usage,
    costPerSuccess: all.both.count ? usage.cost / all.both.count : null,
  }
  if (!Bun.argv.includes("--stdout-only")) console.log(mode, JSON.stringify(all), JSON.stringify(usage))
  results.push(record)
}
if (!live) console.warn("未检测到指定的本地模型或已选择离线模式。仅完成规则评估。")
const data = {
  generatedAt: new Date().toISOString(),
  model: live ? "Ollama qwen3.5:9b" : null,
  source: "六笔合成订单。kit 为项目验收题，manual-example 为逐条编写题，synthetic 为模板题，非真实客户数据。",
  currency: "CNY，模型 API 增量费用，不含本机电费与硬件。",
  results,
}
if (Bun.argv.includes("--stdout-only")) console.log(JSON.stringify(data))
else if (!development)
  await Bun.write(
    new URL(live ? "./eval/results.json" : "./eval/results-offline.json", import.meta.url),
    `${JSON.stringify(data, null, 2)}\n`,
  )
