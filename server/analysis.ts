import type { Answer, Metric, Model, Plan } from "../shared/model"
import { executeScalar } from "./query"
import { reconcile, sum } from "./reconcile"

export function ratioDefinition(model: Model): Plan["ratio"] {
  const profit = model.metrics.find((m) => m.label === "毛利润" && m.agg === "sum")
  const revenue = model.metrics.find((m) => m.label === "销售额" && m.agg === "sum")
  if (!profit || !revenue || profit.table !== revenue.table || profit.unit !== revenue.unit) return
  return { numerator: profit.id, denominator: revenue.id, scale: 100, label: "毛利率" }
}

// Only provide the order shortcuts for a verified one-row-per-order sheet.
// The underlying fields and source metrics must be in the visible model.
export function analysisCatalog(model: Model): Model {
  const sales = model.metrics.find((m) => m.label === "销售额" && m.agg === "sum")
  const table = model.tables.find((t) => t.id === sales?.table)
  const extra: Metric[] = []
  const has = (term: string) => model.metrics.some((m) => m.label === term || m.aliases?.includes(term))
  const ratio = ratioDefinition(model)
  if (sales && ratio && !has("毛利率"))
    extra.push({
      ...sales,
      id: "_margin",
      label: "毛利率",
      agg: "avg",
      unit: "%",
      aliases: [],
      description: "同一范围内的毛利润之和除以销售额之和，按百分比展示。",
    })
  if (
    table &&
    sales &&
    table.key &&
    model.metrics.some((m) => m.id === "row_count" && m.table === table.id) &&
    table.fields.some((f) => f.id === table.key && /^(订单编号|订单号|订单ID)$/i.test(f.label)) &&
    new Set(table.rows.map((row) => row[table.key ?? ""])).size === table.rows.length
  ) {
    if (!has("订单量"))
      extra.push({
        id: "_orders",
        table: table.id,
        field: table.key,
        agg: "count",
        label: "订单量",
        unit: "单",
        aliases: ["订单数"],
      })
    if (!has("客单价"))
      extra.push({
        ...sales,
        id: "_ticket",
        agg: "avg",
        label: "客单价",
        aliases: [],
        description: "每行一个唯一订单，按订单计算销售额平均值。",
      })
    const customer = table.fields.find((f) => /^(客户编号|客户ID|用户编号)$/i.test(f.label))
    if (customer && !has("客户数"))
      extra.push({
        id: "_customers",
        table: table.id,
        field: customer.id,
        agg: "distinct",
        label: "去重客户数",
        unit: "人",
        aliases: ["客户数", "下单客户数"],
      })
  }
  return extra.length ? { ...model, metrics: [...model.metrics, ...extra] } : model
}

type Grants = { metrics: string[]; fields?: string[] }
export function planMeasures(request: Plan, catalog: Model, grants: Grants): Answer {
  const ids = request.measures ?? [request.metric]
  if (!ids.length || ids.length > 6 || ids[0] !== request.metric || new Set(ids).size !== ids.length)
    throw new Error("请选择一至六个不同的指标。")
  const visible = new Set(grants.metrics)
  const metrics = ids.map((id) => {
    const metric = catalog.metrics.find((m) => m.id === id)
    if (!metric || !visible.has(id)) throw new Error("所选指标不可用。")
    return metric
  })
  const units = new Set(
    metrics.filter((m) => /元|USD|EUR|CNY|JPY|GBP|HKD|RMB|¥|￥|\$/.test(m.unit)).map((m) => m.unit),
  )
  if (units.size > 1) throw new Error("币种或金额单位不同，无法直接合并。")
  const facts = new Set(metrics.filter((m) => !["count", "distinct"].includes(m.agg)).map((m) => m.table))
  if (facts.size > 1) {
    const codes = catalog.tables
      .filter((t) => facts.has(t.id))
      .flatMap((table) => {
        const field = table.fields.find((f) => /^(币种|货币|currency|currency_code)$/i.test(f.label))
        if (!field) return []
        const chosen = request.filters.find((f) => f.field === `${table.id}.${field.id}`)
        return chosen ? [chosen.value] : table.rows.map((row) => row[field.id])
      })
    if (new Set(codes).size > 1) throw new Error("来源表的币种不同，请先统一金额口径。")
  }
  const ratio = ratioDefinition(catalog)
  if (
    request.ratio &&
    (!ratio ||
      request.metric !== "_margin" ||
      request.ratio.numerator !== ratio.numerator ||
      request.ratio.denominator !== ratio.denominator)
  )
    throw new Error("比率定义已更改，请重新提问。")
  if (ids.includes("_margin") && (!ratio || !visible.has(ratio.numerator) || !visible.has(ratio.denominator)))
    throw new Error("毛利率缺少可用的分子或分母。")
  if (grants.fields) {
    const fields = grants.fields
    const selected = ids.includes("_margin") && ratio ? [...ids, ratio.numerator, ratio.denominator] : ids
    const needed = [
      request.group,
      ...request.filters.map((f) => f.field),
      ...catalog.metrics.filter((m) => selected.includes(m.id)).map((m) => `${m.table}.${m.field}`),
    ]
    if (needed.some((f) => f && !fields.includes(f))) throw new Error("所选字段不可用。")
  }
  if (ids.length > 1 && request.contribution) throw new Error("请按单个可加总指标拆解贡献。")
  const control = {
    ...request,
    measures: undefined,
    ratio: undefined,
    limit: undefined,
    order: undefined,
    contribution: undefined,
  }
  const results = new Map<string, Answer>()
  const run = (id: string) => {
    const cached = results.get(id)
    if (cached) return cached
    const result = executeScalar(catalog, { ...control, metric: id }, Boolean(request.contribution))
    results.set(id, result)
    return result
  }
  const answers = metrics.map((metric) => {
    if (metric.id !== "_margin" || !ratio) return run(metric.id)
    const numerator = run(ratio.numerator)
    const denominator = run(ratio.denominator)
    const divide = (n: number, d?: number) => {
      if (!d) throw new Error("销售额为零或缺失，无法计算毛利率。")
      return (n / d) * ratio.scale
    }
    const total = divide(numerator.total, denominator.total)
    const previous =
      numerator.previous !== undefined && denominator.previous
        ? divide(numerator.previous, denominator.previous)
        : undefined
    const rows =
      request.group || request.grain
        ? numerator.rows.map((row) => {
            const base = denominator.rows.find((r) => r.label === row.label)
            return {
              label: row.label,
              value: divide(row.value, base?.value),
              previous:
                row.previous !== undefined && base?.previous ? divide(row.previous, base.previous) : undefined,
            }
          })
        : [{ label: metric.label, value: total, previous }]
    if (rows.length !== denominator.rows.length) throw new Error("分子和分母的分组不一致。")
    return {
      ...numerator,
      metric,
      total,
      previous,
      rows,
      title: "毛利率",
      summary: `毛利率为 ${total.toFixed(2)}%，采用 ${numerator.total} ÷ ${denominator.total}。`,
    }
  })
  const first = answers[0]
  if (answers.some((a) => a.plan.start !== first.plan.start || a.plan.end !== first.plan.end))
    throw new Error("时间窗口不同，请先指定共同的日期范围。")
  const compiled = [...results.values()]
  const plan = { ...request, start: first.plan.start, end: first.plan.end, relative: first.plan.relative }
  const evidence = { sql: compiled.map((a) => a.sql).join(";\n"), params: compiled.flatMap((a) => a.params) }
  if (request.contribution) return contribution(first, plan, catalog)
  const ordered =
    plan.group || plan.order
      ? [...first.rows].sort((a, b) => (plan.order === "asc" ? a.value - b.value : b.value - a.value))
      : first.rows
  const rows = ordered.slice(0, request.limit)
  const aligned = request.limit ? rows : [...rows, ...answers.slice(1).flatMap((a) => a.rows)]
  const labels = request.group || request.grain ? [...new Set(aligned.map((r) => r.label))] : ["合计"]
  if (plan.grain && !plan.order) labels.sort()
  const measures = answers.map((a) => ({
    metric: a.metric,
    total: a.total,
    previous: a.previous,
    values: labels.map((label) => {
      if (!request.group && !request.grain) return { label, value: a.total, previous: a.previous }
      const row = a.rows.find((r) => r.label === label)
      return { label, value: row?.value ?? null, previous: row?.previous }
    }),
  }))
  return {
    ...first,
    ...evidence,
    plan,
    rows,
    warning: [...new Set(compiled.map((a) => a.warning).filter(Boolean))].join(" ") || undefined,
    measures: ids.length > 1 ? measures : undefined,
    summary: ids.length > 1 ? answers.map((a) => a.summary).join(" ") : first.summary,
  }
}

function contribution(result: Answer, plan: Plan, model: Model): Answer {
  if (!plan.group || !plan.compare || !["sum", "count"].includes(result.metric.agg))
    throw new Error("贡献分析需要一个分类维度、对比期和可加总指标。")
  if (result.previous === undefined || result.warning)
    throw new Error(result.warning ?? "对比期缺少来源，无法验证增量。")
  const control = executeScalar(model, { ...result.plan, group: undefined, order: undefined, limit: undefined })
  const now = new Map(result.rows.map((r) => [r.label, r.value]))
  const before = new Map(result.priorRows?.map((r) => [r.label, r.value]))
  const checked = reconcile({ total: sum([...now.values()]), previous: sum([...before.values()]) }, control)
  if (!checked.ok)
    throw new Error(`对账未通过。本期差额 ${checked.difference}，对比期差额 ${checked.previousDifference}。`)
  const labels = [...new Set([...now.keys(), ...before.keys()])]
  const rows: NonNullable<Answer["contribution"]>["rows"] = labels
    .map((label) => ({
      label,
      current: now.get(label) ?? null,
      previous: before.get(label) ?? null,
      delta: sum([now.get(label) ?? 0, -(before.get(label) ?? 0)]),
    }))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
  const visible = rows.slice(0, plan.limit)
  if (visible.length < rows.length) {
    const tail = rows.slice(visible.length)
    visible.push({
      label: "其他",
      other: true,
      current: sum(tail.map((r) => r.current ?? 0)),
      previous: sum(tail.map((r) => r.previous ?? 0)),
      delta: sum(tail.map((r) => r.delta)),
    })
  }
  const delta = sum([result.total, -result.previous])
  const difference = sum([...visible.map((r) => r.delta), -delta])
  if (difference) throw new Error(`贡献和控制总数相差 ${difference}，已停止发布。`)
  const growth = result.previous > 0 ? (delta / result.previous) * 100 : undefined
  const notice = `${delta >= 0 ? "本期未下降。" : "本期下降。"}各项差额反映数值贡献，不能确定业务原因。`
  return {
    ...result,
    plan,
    priorRows: undefined,
    contribution: { delta, growth, rows: visible, notice, difference },
    sql: `${result.sql};\n${control.sql}`,
    params: [...result.params, ...control.params],
    summary: result.summary + notice,
  }
}
