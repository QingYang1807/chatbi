import type { Database } from "bun:sqlite"
import type { Entry } from "../shared/app"
import type { Answer, Mode, Model, Plan, Provider } from "../shared/model"
import { statistics } from "../shared/statistics"
import { chartRequest, labels, options } from "../shared/visual"
import { briefingInstructions, verifyBrief } from "./brief"
import { diagnose } from "./diagnostics"
import { infer, modelAvailable } from "./model-router"
import { askOntology, ontologyEvidence } from "./ontology-reasoning"
import { filingsIntent } from "./public/filings"
import { publicAnswer } from "./public/search"
import { pivotFacts } from "./pivot"
import { ask, execute } from "./query"

function fmt(n: number, unit = "", signed = false) {
  return (
    n.toLocaleString("zh-CN", {
      maximumFractionDigits: unit === "元" ? 2 : 3,
      signDisplay: signed ? "exceptZero" : "auto",
    }) + unit
  )
}
export function factSheet(a: Answer) {
  const unit = a.metric.unit
  const ref = a.plan.compare === "year" ? "去年同期" : "上一期"
  const compare = (n: number, p: number | undefined, u = unit) => {
    if (p === undefined) return a.plan.compare ? "，无可比基数" : ""
    const base = `，${ref} ${fmt(p, u)}`
    if (u === "%") return `${base}，变化 ${fmt(n - p, " 个百分点", true)}`
    const rate = p > 0 ? 100 * (n / p - 1) : undefined
    return `${base}，净变化 ${fmt(n - p, u, true)}${rate !== undefined && Number.isFinite(rate) ? `（${fmt(rate, "%", true)}）` : ""}`
  }
  const scope = [
    a.plan.start && a.plan.end ? `${a.plan.start} 至 ${a.plan.end}` : "全部日期",
    ...a.plan.filters.map((f) => `${f.field}=${String(f.value)}`),
  ].join(" · ")
  const facts = [`${scope} · ${a.metric.label} ${fmt(a.total, unit)}${compare(a.total, a.previous)}`]
  const stats = statistics(a)
  if (stats.correlation)
    facts.push(
      `${stats.correlation.n} 个分组中，${stats.correlation.x}与${stats.correlation.y}的 Pearson 相关系数为 ${fmt(stats.correlation.coefficient)}，不代表因果。`,
    )
  if (stats.distribution)
    facts.push(
      `分组中位数 ${fmt(stats.distribution.median, unit)}，四分位数 ${fmt(stats.distribution.q1, unit)} 与 ${fmt(stats.distribution.q3, unit)}，按 1.5 倍四分位距筛出 ${stats.distribution.outliers.length} 个离群点，未校正趋势和季节性。`,
    )
  if (a.warning) facts.push(a.warning)
  if (a.drivers)
    facts.push(
      `订单量变化贡献 ${fmt(a.drivers.orders.effect, unit, true)}，客单价变化贡献 ${fmt(a.drivers.ticket.effect, unit, true)}，净变化 ${fmt(a.drivers.delta, unit, true)}。`,
    )
  if (a.contribution)
    facts.push(
      ...a.contribution.rows.slice(0, 8).map((r) => `${a.dimension} · ${r.label}贡献 ${fmt(r.delta, unit, true)}`),
    )
  if (a.ranking)
    facts.push(
      ...a.ranking.items
        .slice(0, 8)
        .map(
          (r) =>
            `${r.label} ${a.ranking?.by === "growth" ? "增速" : "净变化"} ${fmt(r.score, a.ranking?.by === "growth" ? "%" : unit, true)}`,
        ),
    )
  if (a.measures)
    facts.push(
      ...a.measures
        .slice(1)
        .map(
          (m) => `${m.metric.label} ${fmt(m.total, m.metric.unit)}${compare(m.total, m.previous, m.metric.unit)}`,
        ),
    )
  if (a.dimension && a.rows.length) {
    const sorted = a.rows.toSorted((l, r) => r.value - l.value)
    const labels = a.rows.length <= 16 ? a.rows : [...sorted.slice(0, 4), ...sorted.slice(-4)]
    facts.push(
      `按${a.dimension}分组，${a.plan.limit ? "仅排名结果，" : ""}共返回 ${a.rows.length} 组${a.rows.length > 16 ? "，仅提供最高与最低各四组" : ""}。`,
    )
    facts.push(
      ...labels.map((r) => `${r.label} · ${a.metric.label} ${fmt(r.value, unit)}${compare(r.value, r.previous)}`),
    )
    if (
      a.rows.length >= 3 &&
      !a.plan.limit &&
      !a.ranking &&
      !a.contribution &&
      !a.plan.grain &&
      a.total > 0 &&
      ["sum", "count"].includes(a.metric.agg) &&
      sorted.every((r) => r.value >= 0)
    )
      facts.push(`前两组合计占比 ${fmt((100 * (sorted[0].value + sorted[1].value)) / a.total)}%`)
  }
  if (a.pivot) facts.push(...pivotFacts(a.pivot, a.metric))
  if (a.cuts?.length) {
    for (const cut of a.cuts)
      facts.push(`${cut.name}拆解 · ${cut.items.map((r) => `${r.label} ${fmt(r.delta, unit, true)}`).join("、")}`)
  }
  return facts
}
export function seemsAnalytical(model: Model, q: string) {
  return (
    model.metrics.some((m) =>
      [m.label, ...(m.aliases ?? [])].some((term) => term && q.toLowerCase().includes(term.toLowerCase())),
    ) ||
    model.tables.some((t) =>
      [t.label, ...t.fields.map((f) => f.label)].some((term) => term && q.includes(term)),
    ) ||
    /客户下(?:过)?单|人下单|卖多少|赚多少|几单|人买过|透视|交叉表|矩阵|本体|指标|毛利|订单|营收|销售|客单|卖了|卖出|赚了|排行|排名|同比|环比|按月|各地区|各渠道|近\s*\d+\s*[天周月年]|营业额|成交额|交易额|GMV|revenue|sales|profit|dataset|数据源|这[份张个]表/i.test(
      q,
    )
  )
}
export async function respond(opts: {
  model: Model
  question: string
  previous?: Plan
  plan?: Plan
  preview?: boolean
  mode?: Mode
  provider?: Provider
  space: string
  db: Database
  signal: AbortSignal
  history: Entry[]
  access?: { publicSearch: boolean; directorySearch: boolean }
  sampleData?: boolean
}): Promise<Answer> {
  const prior = opts.history.at(-1)?.answer
  // A source created by the team may deliberately use the same term as a public catalogue.
  const question = opts.question.toLowerCase()
  const localMetric = opts.model.metrics.some((metric) =>
    [metric.label, ...(metric.aliases ?? [])].some((term) => term && question.includes(term.toLowerCase())),
  )
  const publicIntent = /联网|上网|网上|公开|世界银行|\bOWID\b|\bSEC\b|TradeScope/i.test(opts.question)
  if (
    !opts.plan &&
    !opts.preview &&
    opts.mode !== "data" &&
    opts.mode !== "chat" &&
    (opts.mode === "web" ||
      publicIntent ||
      prior?.publicData ||
      !localMetric ||
      (opts.sampleData && filingsIntent(opts.question)))
  ) {
    const external = await publicAnswer(opts.question, prior?.publicData, {
      access: opts.access,
      mode: opts.mode,
      space: opts.space,
      db: opts.db,
      provider: opts.provider,
      signal: opts.signal,
    })
    if (external) return external
  }
  const request = chartRequest(opts.question)
  const rawQuestion =
    opts.mode === "chat"
      ? opts.question
      : request.kind && ["matrix", "grouped", "stacked", "multiLine"].includes(request.kind) && request.question
        ? `${request.question}，交叉统计`
        : request.question
  const q = rawQuestion
    .replace(
      /[，,、\s]*(?:并且?|同时|顺便|也|还要)?(?:请|帮我)?(?:解释|说明|告诉我|说说|展示|列出|看看)?(?:一下)?(?:指标|它的|这个指标的)?(?:口径|计算公式|怎么算的|怎么计算的)[？?。]?$/,
      (match, index: number) =>
        index > 0 &&
        /并|顺便|同时|还要|说说|说明|解释|，|,/.test(match) &&
        /(?:给出|查看|查查|帮我|查询|统计|看看|按|多少|同比|环比|趋势|今年|去年|近\d+|\d{4}年)/.test(
          rawQuestion.slice(0, index),
        )
          ? ""
          : match,
    )
    .replace(/^(?:请)?给出/, "")
    .replace(/^(.+?)(?:怎么计算|怎么算|的口径是什么)[，,](.+(?:有多少|是多少|趋势|同比|环比))/, "$2$1")
    .trim()
  const parent = opts.history.at(-1)
  const previous = prior?.publicData || prior?.narrative?.kind === "chat" ? undefined : opts.previous
  const model = opts.model
  const mode =
    opts.preview || opts.plan
      ? "data"
      : (opts.mode ?? "auto") === "auto" &&
          modelAvailable() &&
          /^(请|帮我|请帮我)?(深度分析|深入分析|深度解读|解读这份结果)/.test(q)
        ? "insight"
        : (opts.mode ?? "auto")
  const analysisQuestion = q
    .replace(/^(?:请|帮我|请帮我)?(?:深度|详细|全面|深入)?(?:分析|诊断|解读)(?:一下|下)?[，,：:\s]*/, "")
    .replace(
      /(同比|环比)(?:变动|变化|增长|下降)?的?(?:驱动因素|原因|主要原因|驱动因素有哪些|主要驱动因素)[？?。]?$/,
      "$1",
    )
  const ontology = !opts.plan && mode !== "chat" ? askOntology(model, q, previous) : undefined
  if (ontology) return ontology
  const general =
    mode === "chat" ||
    (mode === "auto" &&
      modelAvailable() &&
      !request.kind &&
      !seemsAnalytical(model, q) &&
      (!previous || /^(请帮我写|帮我写|翻译|写一|你好|介绍一下)/.test(q)) &&
      !/口径|关联|哪些表|有哪些实体|实体关系|有哪些维度|数据表|可用维度|血缘|维度有哪些|函数依赖|唯一确定/.test(q))
  if (general) {
    const replies = opts.history.filter((e) => e.answer.narrative?.kind === "chat").slice(-4)
    const result = await infer({
      space: opts.space,
      db: opts.db,
      provider: opts.provider,
      signal: opts.signal,
      instructions:
        "你是 ChatBI 的通用问答助手。直接回答用户，以提问语言输出清晰 Markdown，可使用表格、公式、代码。只知道本次提供的通用问答历史，无联网、工具、文件或工作区数据访问。若被问及工作区数据，建议切换到数据问答，绝不假装已查询或虚构业务数字。",
      prompt: JSON.stringify({
        history: replies.map((r) => [r.question.slice(0, 700), r.answer.summary.slice(0, 1000)]),
        question: opts.question,
      }),
    })
    return {
      plan: { metric: "", filters: [] },
      metric: { id: "", label: "通用问答", agg: "count", field: "", table: "", unit: "" },
      source: "llm",
      chart: "number",
      rows: [],
      total: 0,
      sql: "",
      params: [],
      title: "通用问答",
      summary: result.text,
      usage: result.usage,
      narrative: { kind: "chat", markdown: result.text, provider: result.provider },
    }
  }
  const explain =
    mode === "insight" &&
    prior &&
    prior.sql &&
    /^(?:请)?(?:解读|分析|深度分析|详细解读|总结|解释|根据|基于|结合|从|对|针对)?(?:一下)?(?:上[一面]|这[个份张组些次]|刚才|上述|当前|该结果)|^(?:有何建议|怎么办|为什么|有什么建议|下一步怎么做)[？?。]?$/.test(
      q,
    )
  const follow = mode === "insight" && !!explain && !!prior
  const answer =
    request.kind && !q && previous
      ? execute(model, previous)
      : opts.plan
        ? execute(model, opts.plan)
        : follow
          ? execute(model, prior.plan)
          : await ask(model, mode === "insight" ? analysisQuestion : q, previous, {
              space: opts.space,
              db: opts.db,
              mode: opts.preview ? "rules" : "hybrid",
              provider: opts.provider,
              signal: opts.signal,
            })
  answer.ontology ??= ontologyEvidence(model, answer.plan)
  if (q !== rawQuestion) answer.showDefinition = true
  if (request.kind) {
    if (answer.pivot && request.kind === "heat") request.kind = "matrix"
    if (answer.pivot && request.kind === "bar") request.kind = "grouped"
    if (answer.pivot && request.kind === "line") request.kind = "multiLine"
    if (!options(answer).includes(request.kind))
      throw new Error(
        `当前数据不适合${labels[request.kind]}，可用${options(answer)
          .map((k) => labels[k])
          .join("、")}。`,
      )
    answer.visual = request.kind
  }
  if (mode !== "insight") return answer
  answer.cuts = diagnose(model, answer)
  const facts = factSheet(answer)
  const result = await infer({
    space: opts.space,
    db: opts.db,
    provider: opts.provider,
    signal: opts.signal,
    instructions: briefingInstructions,
    prompt: JSON.stringify({
      question: q,
      query: follow ? parent?.question : q,
      definitions: answer.ontology.metrics.map((m) => m.formula),
      facts: facts.map((f, i) => `[F${i + 1}] ${f}`),
    }),
  })
  const brief = verifyBrief(result.text, facts)
  const warning = [answer.warning, brief.warning].filter(Boolean).join(" ")
  const cost = answer.usage?.cost ?? 0
  return {
    ...answer,
    warning: warning || undefined,
    source: "llm",
    usage: {
      ...result.usage,
      tokens: result.usage.tokens + (answer.usage?.tokens ?? 0),
      cost: result.usage.cost + cost,
      elapsedMs: result.usage.elapsedMs + (answer.usage?.elapsedMs ?? 0),
    },
    narrative: {
      kind: "insight",
      markdown: brief.markdown,
      provider: result.provider,
      evidence: facts,
      findings: brief.findings,
      context: follow,
    },
  }
}
