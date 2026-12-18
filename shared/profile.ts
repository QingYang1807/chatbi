import type { Cell, Field } from "./model"
import type { Sheet } from "./revisions"

const identifiers = /编号|代码|编码|手机|电话|邮编|单号|(^|[_\s])[iI][dD]$|I[dD]$/
const monetary = /金额|销售额|收入|成本|利润|支出|单价|价格|运费|费用|[（(]元[）)]$/
const decimal = /^-?(?:[¥￥]?)(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/
const calendar = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/

function date(value: string) {
  if (!calendar.test(value)) return
  const [year, month, day] = value.split(/[-/]/)
  const iso = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-")
  if (!Number.isNaN(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 10) === iso) return iso
}

export function profileSheet(sheet: Sheet, expected?: Field[]) {
  const issues: { line: number; column: number; reason: string }[] = []
  const headers = sheet.columns.map((c) => c.trim())
  const duplicates = headers.find((c, i) => !c || headers.indexOf(c) !== i)
  const headerIssue = duplicates === undefined ? "" : "存在空列名或同名列，请先修改表头。"
  const rejected = new Set<number>()
  function reject(line: number, column: number, reason: string) {
    rejected.add(line)
    if (issues.length < 30) issues.push({ line, column, reason })
  }
  const fields = headers.map((label, index): Field => {
    const values = sheet.rows
      .map((row) => row[index])
      .filter((v) => v !== undefined && v !== null && v !== "")
      .map((v) => String(v).trim())
    const type =
      expected?.[index]?.type ??
      (identifiers.test(label)
        ? "text"
        : values.some((v) => calendar.test(v)) || /日期|^date$/i.test(label)
          ? "date"
          : (values.length && values.every((v) => decimal.test(v))) ||
              monetary.test(label) ||
              /^(数量|销量|库存|件数|销售量|金额|运费|qty|quantity|amount|price|revenue)$/i.test(label)
            ? "number"
            : "text")
    return { id: `c${index + 1}`, label, type }
  })
  let empty = 0
  const rows = sheet.rows.map((row, i) => {
    const line = i + 2
    if (row.length !== headers.length) reject(line, -1, "数据列数与表头不一致")
    return fields.map((field, j): Cell => {
      const raw = row[j]
      if (raw == null || String(raw).trim() === "") {
        empty++
        return null
      }
      const text = String(raw).trim()
      if (field.type === "text") return text
      if (field.type === "date") {
        const normalized = date(text)
        if (normalized) return normalized
        reject(line, j, "日期无效，请使用 YYYY-MM-DD")
        return null
      }
      const amount = Number(text.replace(/[,¥￥]/g, ""))
      if (
        (typeof raw === "number" || decimal.test(text)) &&
        Number.isFinite(amount) &&
        Math.abs(amount) <= Number.MAX_SAFE_INTEGER
      )
        return amount
      reject(line, j, "无效数值，请检查千分位和货币符号")
      return null
    })
  })
  const invalid = headerIssue ? rows.length : rejected.size
  return {
    rows,
    fields,
    issues,
    headerIssue,
    input: rows.length,
    valid: rows.length - invalid,
    rejected: invalid,
    empty,
  }
}

export function keyColumn(fields: Field[], rows: Cell[][]) {
  return fields.find(
    (field, index) =>
      identifiers.test(field.label) &&
      !rows.some((row) => row[index] === null) &&
      new Set(rows.map((row) => row[index])).size === rows.length,
  )?.id
}

export function currency(label: string) {
  return monetary.test(label) ? "元" : ""
}
