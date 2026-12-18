import type { SourceInfo } from "./revisions"
export type Cell = string | number | null
export type Field = {
  id: string
  label: string
  type: "text" | "date" | "number"
  aliases?: string[]
}
export type Table = {
  id: string
  label: string
  fields: Field[]
  rows: Record<string, Cell>[]
  key?: string
}
export type Metric = {
  id: string
  label: string
  table: string
  field: string
  agg: "sum" | "avg" | "count" | "distinct" | "min" | "max"
  unit: string
  aliases?: string[]
  description?: string
}
export type Relation = { from: string; field: string; to: string; key: string }
export type Model = {
  source?: SourceInfo
  name: string
  tables: Table[]
  metrics: Metric[]
  relations: Relation[]
}
export type Plan = {
  metric: string
  relative?: string
  measures?: string[]
  ratio?: { numerator: string; denominator: string; scale: 100; label: "毛利率" }
  contribution?: boolean
  group?: string
  grain?: "day" | "week" | "month" | "year"
  start?: string
  end?: string
  filters: { field: string; value: Cell }[]
  limit?: number
  order?: "desc" | "asc"
  compare?: "previous" | "year"
}
export type Answer = {
  plan: Plan
  priorRows?: { label: string; value: number }[]
  usage?: { model: string; elapsedMs: number; tokens: number; retries: number; cost: number; costSource: string }
  measures?: {
    metric: Metric
    total: number
    previous?: number
    values: { label: string; value: number | null; previous?: number }[]
  }[]
  contribution?: {
    rows: { label: string; current: number | null; previous: number | null; delta: number; other?: boolean }[]
    delta: number
    growth?: number
    notice: string
    difference: number
  }
  source: "semantic" | "llm"
  rewrite?: string
  warning?: string
  metric: Metric
  dimension?: string
  rows: { label: string; value: number; previous?: number }[]
  total: number
  previous?: number
  sql: string
  params: Cell[]
  summary: string
  title: string
  chart: "line" | "bar" | "pie" | "number"
}
