import { z } from "zod"
import type { Field, Metric, Model } from "../shared/model"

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

const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
const date = /^\d{4}-\d{2}-\d{2}$/
export function fromSheet(input: z.infer<typeof sheetSchema>): Model {
  if (new Set(input.columns).size !== input.columns.length) throw new Error("存在同名列，请先修改列名。")
  if (input.rows.some((row) => row.length !== input.columns.length))
    throw new Error("数据列数与表头不一致，请检查文件。")
  const fields = input.columns.map((label, i): Field => {
    const cells = input.rows
      .map((row) => row[i])
      .filter((value) => value !== null && value !== "")
      .map(String)
    const type =
      cells.length &&
      cells.every(
        (v) => date.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v,
      )
        ? "date"
        : cells.length &&
            !/编号|代码|编码|手机|电话|邮编|单号|(^|[_\s])id$|ID$/i.test(label) &&
            cells.every((v) => number.test(v) && Math.abs(Number(v)) <= Number.MAX_SAFE_INTEGER)
          ? "number"
          : "text"
    return { id: `c${i + 1}`, label, type }
  })
  const rows = input.rows.map((row) =>
    Object.fromEntries(
      fields.map((f, i) => [
        f.id,
        row[i] === null || row[i] === "" ? null : f.type === "number" ? Number(row[i]) : String(row[i]),
      ]),
    ),
  )
  const key = fields.find(
    (f) =>
      !rows.some((r) => r[f.id] === null) &&
      new Set(rows.map((r) => r[f.id])).size === rows.length &&
      /编号|代码|编码|单号|(^|[_\s])id$|ID$/i.test(f.label),
  )?.id
  const metrics: Metric[] = fields
    .filter((f) => f.type === "number")
    .map((f) => ({
      id: `sum_${f.id}`,
      label: f.label,
      table: "data",
      field: f.id,
      agg: "sum",
      unit: /金额|销售额|收入|成本|利润|支出|单价|价格|元/.test(f.label) ? "元" : "",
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
    tables: [{ id: "data", label: input.name, fields, key, rows }],
    metrics,
    relations: [],
  }
}
