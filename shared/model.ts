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
  name: string
  tables: Table[]
  metrics: Metric[]
  relations: Relation[]
}
export type Plan = {
  metric: string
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
