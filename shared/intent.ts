import type { Cell, Model, Plan } from "./model"

export type IntentChange =
  | { type: "setMetric"; metric: string }
  | { type: "setFilter"; field: string; value: Cell }
  | { type: "removeFilter"; field: string }
  | { type: "setPeriod"; start?: string; end?: string; relative?: string }
  | { type: "setGrouping"; group?: string; grain?: Plan["grain"] }
  | {
      type: "setOrder"
      order?: Plan["order"]
      limit?: number
      rankBy?: Plan["rankBy"]
      direction?: Plan["direction"]
    }
  | { type: "setComparison"; compare?: Plan["compare"] }
  | { type: "reset"; metric?: string }

export type Resolution =
  | { kind: "ready"; plan: Plan }
  | { kind: "clarify"; message: string; choices: string[] }
  | { kind: "unsupported"; message: string }

export class QueryClarification extends Error {
  constructor(
    message: string,
    readonly choices: string[],
  ) {
    super(message)
  }
}

export function resolveIntent(base: Plan | undefined, change: IntentChange, model: Model): Resolution {
  const metric =
    change.type === "setMetric"
      ? change.metric
      : change.type === "reset"
        ? (change.metric ?? base?.metric)
        : base?.metric
  if (!metric)
    return { kind: "clarify", message: "请选择分析指标。", choices: model.metrics.slice(0, 4).map((m) => m.label) }
  if (!model.metrics.some((m) => m.id === metric))
    return { kind: "unsupported", message: "该指标不可用，请重新选择。" }
  if (change.type === "reset") return { kind: "ready", plan: { metric, filters: [] } }
  const plan: Plan = { filters: [], ...base, metric }
  const field = "field" in change ? change.field : change.type === "setGrouping" ? change.group : undefined
  const table = model.tables.find((t) => t.fields.some((f) => `${t.id}.${f.id}` === field))
  if (field && !table) return { kind: "unsupported", message: "该字段不可用，请重新选择。" }
  switch (change.type) {
    case "setMetric":
      delete plan.ratio
      delete plan.measures
      delete plan.drivers
      break
    case "removeFilter":
      if (!plan.filters.some((f) => f.field === change.field))
        return { kind: "unsupported", message: "当前没有这个筛选条件。" }
      plan.filters = plan.filters.filter((f) => f.field !== change.field)
      break
    case "setFilter":
      if (!table?.rows.some((r) => r[change.field.slice(table.id.length + 1)] === change.value))
        return { kind: "unsupported", message: "请指定可用的筛选值。" }
      plan.filters = [
        ...plan.filters.filter((f) => f.field !== change.field),
        { field: change.field, value: change.value },
      ]
      break
    case "setGrouping":
      if (change.group && change.grain) return { kind: "unsupported", message: "请只选择一个分组维度或时间粒度。" }
      delete plan.pivot
      plan.group = change.group
      plan.grain = change.grain
      if (!plan.group) delete plan.contribution
      if (plan.group || plan.grain) delete plan.drivers
      break
    case "setPeriod":
      if (!!change.start !== !!change.end || (change.start && change.end && change.start > change.end))
        return { kind: "unsupported", message: "起止日期不完整或顺序有误。" }
      plan.start = change.start
      plan.end = change.end
      plan.relative = change.relative
      break
    case "setOrder":
      plan.order = change.order
      plan.limit = change.limit
      plan.rankBy = change.rankBy
      plan.direction = change.direction
      break
    case "setComparison":
      plan.compare = change.compare
      if (!plan.compare) {
        delete plan.contribution
        delete plan.drivers
      }
      break
  }
  if ((!plan.group && !plan.grain) || (!plan.compare && plan.rankBy)) {
    delete plan.order
    delete plan.limit
    delete plan.rankBy
    delete plan.direction
  }
  return { kind: "ready", plan }
}
