import { ask } from "../server/query"
import { fromSheet } from "../server/import"
import { budgetUsage } from "../server/budget"
import type { Answer, Plan } from "../shared/model"

const directory = new URL("./eval/", import.meta.url)
const fixture = await Bun.file(new URL("distributor.csv", directory)).text()
const text = await Bun.file(new URL("business.jsonl", directory)).text()
const fingerprint = Bun.SHA256.hash(fixture + text, "hex")
const rows = fixture
  .trim()
  .split("\n")
  .map((line) => line.split(","))
export const business = fromSheet({ name: "分销订单", columns: rows[0], rows: rows.slice(1) })
const dates = {
  quarter: ["2026-01-01", "2026-03-31"],
  firstTwo: ["2026-01-01", "2026-02-28"],
  february: ["2026-02-01", "2026-02-28"],
  march: ["2026-03-01", "2026-03-31"],
}
const base = { metric: "sum_c6", start: dates.quarter[0], end: dates.quarter[1], relative: "今年" }
const parents = {
  east: { ...base, filters: [{ field: "data.c4", value: "华东" }] },
  north: { ...base, grain: "month", filters: [{ field: "data.c4", value: "华北" }] },
  regions: { ...base, group: "data.c4", compare: "year", filters: [] },
} satisfies Record<string, Plan>
type Label = {
  q: string
  holdout?: boolean
  context?: keyof typeof parents
  reject?: boolean
  metric?: string
  total?: number
  prior?: number
  period?: keyof typeof dates
  group?: string
  grain?: Plan["grain"]
  filters?: string[]
  rows?: Record<string, number>
  asc?: boolean
  n?: number
  compare?: Plan["compare"]
  rank?: Plan["rankBy"]
  scores?: [string, number][]
}
type Attempt = {
  id: number
  holdout: boolean
  negative: boolean
  action: string
  exact: boolean
  numeric: boolean
  elapsed: number
}
const equal = (value?: number, expected?: number) =>
  expected === undefined ? value === undefined : value !== undefined && Math.abs(value - expected) < 1e-7

function compare(item: Label, answer: Answer) {
  const plan = answer.plan
  const range = dates[item.period ?? "quarter"]
  const group = business.tables[0].fields.find((f) => `data.${f.id}` === plan.group)?.label
  const filters = (item.filters ?? []).map((v) => [v.startsWith("华") ? "data.c4" : "data.c5", v]).sort()
  const exact =
    !item.reject &&
    answer.metric.label === item.metric &&
    !plan.measures &&
    !plan.contribution &&
    !plan.drivers &&
    group === item.group &&
    plan.grain === item.grain &&
    plan.limit === item.n &&
    plan.compare === (item.compare ?? (item.prior === undefined ? undefined : "year")) &&
    plan.rankBy === item.rank &&
    (!item.rank || plan.order === (item.asc ? "asc" : "desc")) &&
    plan.start === range[0] &&
    plan.end === range[1] &&
    JSON.stringify(plan.filters.map((f) => [f.field, f.value]).sort()) === JSON.stringify(filters)
  const numeric =
    !item.reject &&
    equal(answer.total, item.total) &&
    equal(answer.previous, item.prior) &&
    (!item.rows ||
      (Object.keys(item.rows).length === answer.rows.length &&
        answer.rows.every((r) => equal(r.value, item.rows?.[r.label])))) &&
    (!item.scores ||
      (item.scores.length === answer.ranking?.items.length &&
        item.scores.every(
          ([label, score], i) =>
            answer.ranking?.items[i].label === label && equal(answer.ranking.items[i].score, score),
        )))
  return { exact, numeric }
}

function summarize(results: Attempt[]) {
  const ready = results.filter((r) => !r.negative)
  const refused = results.filter((r) => r.negative)
  const times = results.map((r) => r.elapsed).sort((a, b) => a - b)
  const correct = (r: Attempt) => r.exact && r.numeric
  return {
    total: results.length,
    answerable: ready.length,
    both: ready.filter(correct).length,
    semantic: ready.filter((r) => r.exact).length,
    numeric: ready.filter((r) => r.numeric).length,
    covered: ready.filter((r) => r.action === "answer").length,
    expectedRefusal: refused.length,
    refused: refused.filter((r) => r.action === "reject").length,
    unexpectedAnswers: results.filter((r) => !correct(r) && r.action === "answer").length,
    errors: results.filter((r) => r.action === "error").length,
    p50ms: Number(times[Math.ceil(times.length * 0.5) - 1].toFixed(2)),
    p95ms: Number(times[Math.ceil(times.length * 0.95) - 1].toFixed(2)),
    misses: results.filter((r) => (r.negative ? r.action !== "reject" : !correct(r))).map((r) => r.id),
  }
}
if (import.meta.main) {
  const development = Bun.argv.includes("--development")
  const baseline = Bun.argv.includes("--baseline")
  const hybrid = Bun.argv.includes("--hybrid")
  if (hybrid) {
    if (baseline) throw new Error("仅允许冻结离线规则基线。")
    delete process.env.CHATBI_MODEL_KEY
    delete process.env.CHATBI_CODEX_BIN
    process.env.CHATBI_MODEL_URL = "http://127.0.0.1:11434/v1"
    process.env.CHATBI_MODEL = "qwen3.5:9b"
    const available = await fetch("http://127.0.0.1:11434/api/tags", {
      signal: AbortSignal.timeout(1500),
      redirect: "error",
    })
    if (!(await available.text()).includes("qwen3.5:9b")) throw new Error("缺少所需的本机评估模型。")
  }
  const mode = hybrid ? "hybrid" : "rules"
  const path = new URL("business-baseline.json", directory)
  if (baseline && (await Bun.file(path).exists())) throw new Error("基线已经冻结。")
  if (!baseline && (await Bun.file(path).json()).fingerprint !== fingerprint) throw new Error("评估样本已变更。")
  const attempts: Attempt[] = []
  const data: Label[] = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  for (const [index, item] of data.entries()) {
    if (development && item.holdout) continue
    const start = performance.now()
    let action = "answer"
    let reason = ""
    let answer: Answer | undefined
    try {
      answer = await ask(business, item.q, item.context ? parents[item.context] : undefined, {
        mode,
        space: "distribution",
        provider: "api",
      })
    } catch (error) {
      reason = error instanceof Error ? error.message : "未知错误"
      action =
        error instanceof Error &&
        error.name === "Error" &&
        !/模型不可用|额度|超时|无效|预算|限额|尚未配置/.test(reason)
          ? "reject"
          : "error"
    }
    const match = answer ? compare(item, answer) : { numeric: false, exact: false }
    if (item.reject ? action !== "reject" : !match.exact || !match.numeric)
      console.error(index + 1, item.q, reason || answer?.plan)
    attempts.push({
      id: index + 1,
      holdout: !!item.holdout,
      negative: !!item.reject,
      action,
      ...match,
      elapsed: performance.now() - start,
    })
  }
  const usage = budgetUsage("distribution")
  const result = {
    generatedAt: new Date().toISOString(),
    fingerprint,
    source: "14 笔自拟分销样本。56 道题均已用于公开回归。原先的留出分区仅用于核对前后变化，不能代表新业务。",
    mode,
    modelCalls: usage.calls,
    model: hybrid ? "Ollama qwen3.5:9b" : undefined,
    usage: hybrid ? usage : undefined,
    all: summarize(attempts),
    development: summarize(attempts.filter((r) => !r.holdout)),
    formerHoldout: development ? undefined : summarize(attempts.filter((r) => r.holdout)),
  }
  console.log(JSON.stringify(result))
  if (!development && !Bun.argv.includes("--stdout-only"))
    await Bun.write(
      baseline ? path : new URL(hybrid ? "business-hybrid.json" : "business-results.json", directory),
      `${JSON.stringify(result, null, 2)}\n`,
    )
}
