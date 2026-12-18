import { recommend } from "../shared/visual"
import type { Database } from "bun:sqlite"
import type { Answer, Cell, Metric, Pivot, PivotAxis, Plan } from "../shared/model"
import { sum } from "./reconcile"

type Window = { start: string; end: string }
type Result = { period: number; level: string; x: Cell; y: Cell; value: number | null }
type Request = {
  db: Database
  base: string
  aggregate: string
  params: Cell[]
  plan: Plan
  metric: Metric
  row: string
  column: string
  range?: Window
  prior?: Window & { months: number }
  priorKey: (key: Cell) => Cell
  warning?: string
}

export function executePivot(req: Request): Answer {
  const plan = req.plan
  if (
    req.prior &&
    plan.grain &&
    (plan.grain === "week" ||
      (plan.grain === "year" && req.prior.months % 12 !== 0) ||
      (plan.grain !== "day" && !req.prior.months))
  )
    throw new Error("当前时间粒度无法逐格对齐对比期，请改按日或选择完整月份。")
  const params = [...req.params]
  function period(index: number, window?: Window) {
    if (window) params.push(window.start, window.end)
    return `SELECT *, ${index} AS period FROM records${window ? " WHERE day BETWEEN ? AND ?" : ""}`
  }
  // Compute both margins from the source records. Summing cells would double-count
  // buyers who used several channels and would mis-weight averages and ratios.
  function group(level: string, row: boolean, column: boolean) {
    const fields = ["period", row && "category", column && "series"].filter(Boolean)
    return `SELECT period, '${level}' AS level, ${row ? "category" : "NULL"} AS y, ${column ? "series" : "NULL"} AS x, ${req.aggregate} AS value FROM scoped GROUP BY ${fields.join(", ")}`
  }
  const maxRecords = 2 * (1 + 60 + 24 + 600)
  const sql = [
    req.base,
    ", scoped AS (",
    period(0, req.range),
    ...(req.prior ? ["UNION ALL", period(1, req.prior)] : []),
    ")",
    group("total", false, false),
    "UNION ALL",
    group("row", true, false),
    "UNION ALL",
    group("column", false, true),
    "UNION ALL",
    group("cell", true, true),
    `LIMIT ${maxRecords + 1}`,
  ].join("\n")
  const data = req.db.query<Result, Cell[]>(sql).all(...params)
  const total = data.find((d) => !d.period && d.level === "total")?.value
  if (total == null) throw new Error("本期没有可计算的记录或分母为零，请调整指标或筛选范围。")
  const previous = data.find((d) => d.period && d.level === "total")?.value ?? undefined
  if (data.some((d) => d.value !== null && !Number.isFinite(d.value))) throw new Error("透视结果超出计算范围。")
  const limit = "透视最多显示 60 行、24 列和 600 个交叉格。请缩小日期范围或选择更粗的分类。"
  if (data.length > maxRecords) throw new Error(limit)
  function axis(level: "row" | "column") {
    const key = level === "row" ? "y" : "x"
    const points = data.filter((d) => d.level === level)
    const now = new Map(points.filter((d) => d.period === 0).map((d) => [d[key], d.value]))
    const before = new Map(points.filter((d) => d.period === 1).map((d) => [d[key], d.value]))
    const time = level === "row" && plan.grain
    const keys = new Set(time ? now.keys() : [...now.keys(), ...before.keys()])
    const values = [...keys].map((id) => ({
      key: id,
      label: String(id ?? "（空值）"),
      value: now.get(id) ?? null,
      previous: before.get(time ? req.priorKey(id) : id) ?? null,
    }))
    if (new Set(values.map((item) => item.label)).size !== keys.size)
      throw new Error("空值和实际分组标签重名，请先更正数据。")
    return values.sort((a, b) =>
      time
        ? a.label.localeCompare(b.label)
        : (b.value ?? -Infinity) - (a.value ?? -Infinity) || a.label.localeCompare(b.label, "zh-CN"),
    )
  }
  const rows = axis("row")
  const columns = axis("column")
  if (rows.length > 60 || columns.length > 24 || rows.length * columns.length > 600) throw new Error(limit)
  const cells = new Map(
    data.filter((d) => d.level === "cell").map((d) => [JSON.stringify([d.period, d.y, d.x]), d.value]),
  )
  const paired = new Set(rows.map((r) => req.priorKey(r.key)))
  if (req.prior && paired.size !== rows.length) throw new Error("对比期时间无法唯一配对，请更换时间粒度。")
  const unmatched = data.filter((d) => d.period && d.level === "row" && !paired.has(d.y)).length
  const pivot: Pivot = {
    row: req.row,
    column: req.column,
    rows,
    columns,
    unmatched,
    additive: ["sum", "count"].includes(req.metric.agg),
    cells: rows.map((r) =>
      columns.map((c) => ({
        value: cells.get(JSON.stringify([0, r.key, c.key])) ?? null,
        previous: cells.get(JSON.stringify([1, req.priorKey(r.key), c.key])) ?? null,
      })),
    ),
  }
  if (pivot.additive) {
    checkTotals(pivot, "value", total, req.metric)
    if (previous !== undefined && !unmatched) checkTotals(pivot, "previous", previous, req.metric)
  }
  const combinations = ranked(pivot)
  const maximum = combinations[0]
  const movement = combinations
    .flatMap((c) => (c.previous == null ? [] : [{ name: c.name, delta: c.value - c.previous }]))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
  const unit = req.metric.unit
  const label = req.metric.label
  const title = `${req.row} × ${req.column} · ${label}`
  const amount = (v: number) =>
    v.toLocaleString("zh-CN", { minimumFractionDigits: unit === "元" ? 2 : 0, maximumFractionDigits: 2 }) + unit
  const summary = [
    `${label}为 ${amount(total)}。`,
    previous == null ? "" : `${plan.compare === "year" ? "去年同期" : "上一期"}为 ${amount(previous)}。`,
    maximum ? `最高组合是${maximum.name}，为 ${amount(maximum.value)}。` : "",
    movement && movement.delta !== 0
      ? `可比组合中，${movement.name}变化最大，${movement.delta > 0 ? "增加" : "减少"} ${unit === "%" ? `${fmt(Math.abs(movement.delta))} 个百分点` : amount(Math.abs(movement.delta))}。`
      : "",
  ].join("")
  const warning = [
    req.warning ??
      (plan.compare && previous === undefined ? "对比期没有可计算的数据，已保留本期结果。" : undefined),
    unmatched ? `对比期另有 ${unmatched} 个时间分组在本期没有对应行，仅计入对比期合计。` : "",
  ]
    .filter(Boolean)
    .join(" ")
  const answer: Answer = {
    plan,
    metric: req.metric,
    sql,
    params,
    total,
    previous,
    title,
    summary,
    warning: warning || undefined,
    dimension: req.row,
    pivot,
    source: "semantic",
    chart: "bar",
    rows: rows.flatMap((r) =>
      r.value === null ? [] : [{ label: r.label, value: r.value, previous: r.previous ?? undefined }],
    ),
  }
  return { ...answer, visual: recommend(answer) }
}

function checkTotals(pivot: Pivot, field: "value" | "previous", total: number, metric: Metric) {
  const match = (values: (number | null)[], expected: number | null) => {
    const inputs = values.filter((v) => v !== null)
    if (expected === null) return !inputs.length
    if (metric.unit === "元" || metric.agg === "count") return sum([...inputs, -expected]) === 0
    const scale = inputs.reduce((s, n) => s + Math.abs(n), 1)
    return Math.abs(inputs.reduce((s, n) => s + n, 0) - expected) <= 1e-10 * scale
  }
  const check = (axis: PivotAxis[], column: boolean) =>
    match(
      axis.map((d) => d[field]),
      total,
    ) &&
    axis.every((d, i) =>
      match(
        (column ? pivot.cells.map((r) => r[i]) : pivot.cells[i]).map((c) => c[field]),
        d[field],
      ),
    )
  if (!check(pivot.rows, false) || !check(pivot.columns, true))
    throw new Error("交叉明细与汇总无法对账，已停止展示。")
}

function ranked(pivot: Pivot) {
  return pivot.cells
    .flatMap((row, i) =>
      row.flatMap((c, j) =>
        c.value === null
          ? []
          : [{ name: `${pivot.rows[i].label} × ${pivot.columns[j].label}`, value: c.value, previous: c.previous }],
      ),
    )
    .sort((a, b) => b.value - a.value)
}
const fmt = (n: number) => n.toLocaleString("zh-CN", { maximumFractionDigits: 3 })
export function pivotFacts(pivot: Pivot, metric: Metric) {
  const items = ranked(pivot)
  return [
    `${pivot.row} × ${pivot.column}，${items.length} 个有本期值的组合，仅提供最高的 ${Math.min(items.length, 6)} 个。单维明细为各行汇总。`,
    ...items
      .slice(0, 6)
      .map(
        (c) =>
          `${c.name} 的${metric.label}为 ${fmt(c.value)}${metric.unit}${c.previous == null ? "" : `，对比期 ${fmt(c.previous)}${metric.unit}`}`,
      ),
  ]
}
