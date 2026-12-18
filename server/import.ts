import { z } from "zod"
import type { Metric, Model } from "../shared/model"

import { profileSheet, keyColumn, currency } from "../shared/profile"
import type { Sheet } from "../shared/revisions"
export { profileSheet }

const name = z.string().trim().min(1).max(80)
const cell = z.union([
  z.string().max(4000),
  z.number().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  z.null(),
])
export const sheetSchema = z.object({
  name,
  columns: z.array(name).min(1).max(100),
  rows: z.array(z.array(cell).max(100)).min(1).max(50000),
})
export const metricSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/),
  table: name,
  field: name,
  label: name,
  unit: z.string().trim().max(12),
  agg: z.enum(["sum", "avg", "count", "distinct", "min", "max"]),
  aliases: z.array(name).max(20).optional(),
  description: z.string().trim().max(300).optional(),
})

export function fingerprint(input: Sheet) {
  return Bun.SHA256.hash(JSON.stringify([input.columns, input.rows]), "hex")
}

export function fromSheet(input: z.infer<typeof sheetSchema>): Model {
  const result = profileSheet(input)
  requireValid(result)
  const batch = fingerprint(input)
  const fields = result.fields
  const rows = result.rows.map((row) => Object.fromEntries(fields.map((field, i) => [field.id, row[i]])))
  const key = keyColumn(fields, result.rows)
  const metrics: Metric[] = fields
    .filter((f) => f.type === "number")
    .map((f) => ({
      id: `sum_${f.id}`,
      label: f.label,
      table: "data",
      field: f.id,
      agg: "sum",
      unit: currency(f.label),
    }))
  const full = fields.find((f) => rows.every((row) => row[f.id] !== null))
  if (full)
    metrics.push({
      id: "row_count",
      label: metrics.some((m) => m.label === "记录数") ? "总行数" : "记录数",
      table: "data",
      field: full.id,
      agg: "count",
      unit: "条",
      aliases: ["多少行", "行数"],
    })
  if (!metrics.length) throw new Error("没有可汇总的数值列，请至少提供一列无空值的字段用于计数。")
  return {
    name: input.name,
    source: {
      headers: input.columns,
      watermark: batch,
      batches: [batch],
      refreshed: Date.now(),
      quality: { input: result.input, valid: result.valid, rejected: 0, empty: result.empty },
    },
    tables: [{ id: "data", label: input.name, fields, key, rows }],
    metrics,
    relations: [],
  }
}

export function requireValid(result: ReturnType<typeof profileSheet>) {
  if (result.headerIssue) throw new Error(result.headerIssue)
  const first = result.issues[0]
  if (first)
    throw new Error(
      `第 ${first.line} 行 ${result.fields[first.column]?.label ?? ""} ${first.reason}，共拒绝 ${result.rejected} 行。`,
    )
}
