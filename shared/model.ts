import type { PublicResult } from "./public"
import type { Kind } from "./visual"
import type { SourceInfo } from "./revisions"
import type { OntologyEvidence } from "./ontology"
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
  drivers?: boolean
  rankBy?: "growth" | "delta"
  direction?: "up" | "down"
  group?: string
  pivot?: string
  grain?: "day" | "week" | "month" | "year"
  start?: string
  end?: string
  filters: { field: string; value: Cell }[]
  limit?: number
  order?: "desc" | "asc"
  compare?: "previous" | "year"
}
export type Provider = "api" | "codex"
export type Mode = "auto" | "data" | "chat" | "insight" | "web"
export type Finding = { fact: number; hypothesis?: string; action?: string }
export type PivotValue = { value: number | null; previous: number | null }
export type PivotAxis = PivotValue & { key: Cell; label: string }
export type Pivot = {
  row: string
  column: string
  rows: PivotAxis[]
  columns: PivotAxis[]
  cells: PivotValue[][]
  additive: boolean
  unmatched: number
}
export type Answer = {
  publicData?: PublicResult
  pivot?: Pivot
  cuts?: { name: string; plan: Plan; items: { label: string; delta: number; other?: boolean }[] }[]
  visual?: Kind
  showDefinition?: boolean
  narrative?: {
    kind: "chat" | "insight"
    markdown: string
    provider: Provider
    evidence?: string[]
    findings?: Finding[]
    context?: boolean
  }

  plan: Plan
  drivers?: {
    orders: { current: number; previous: number; effect: number }
    ticket: { current: number; previous: number; effect: number }
    delta: number
    difference: number
    notice: string
  }
  ontology?: OntologyEvidence
  ranking?: {
    by: "growth" | "delta"
    excluded: number
    items: { label: string; score: number }[]
  }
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
