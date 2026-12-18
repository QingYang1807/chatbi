import { useState } from "react"
import { ArrowRight, ArrowRightLeft, X } from "lucide-react"
import type { Answer, PivotValue, Plan } from "../shared/model"
import { compareName, numeric } from "./client"
import { selectedPeriod } from "./Explore"
import "./pivot.css"

export function Matrix(p: {
  answer: Answer
  submit?: (question: string, plan: Plan) => void
  small?: boolean
  details?: boolean
}) {
  const [view, change] = useState("current")
  const [transpose, swap] = useState(false)
  const [focus, select] = useState<{ i: number; j: number }>()
  const a = p.answer
  const m = a.pivot
  if (!m) return null
  const rate = a.metric.unit === "%"
  const prior = compareName(a)
  const rows = transpose ? m.columns : m.rows
  const columns = transpose ? m.rows : m.columns
  const axes = transpose ? [m.column, m.row] : [m.row, m.column]
  const canShare =
    m.additive && a.total > 0 && m.cells.every((row) => row.every((v) => v.value === null || v.value >= 0))
  const modes = [
    ["current", a.plan.compare ? "本期" : "数值"],
    ...(a.previous !== undefined
      ? [["previous", prior], ["delta", rate ? "百分点变化" : "增减额"], ...(!rate ? [["growth", "增幅"]] : [])]
      : []),
    ...(canShare
      ? [
          ["row", "行占比"],
          ["column", "列占比"],
        ]
      : []),
  ]
  const grid = rows.map((_, i) => columns.map((_, j) => (transpose ? m.cells[j][i] : m.cells[i][j])))
  function score(cell: PivotValue, i?: number, j?: number) {
    if (view === "previous") return cell.previous
    if (cell.value === null) return null
    if (view === "current") return cell.value
    if (view === "row" || view === "column") {
      const denominator =
        view === "row" ? (i === undefined ? a.total : rows[i].value) : j === undefined ? a.total : columns[j].value
      return denominator && denominator > 0 ? (100 * cell.value) / denominator : null
    }
    if (cell.previous === null) return null
    if (view === "delta") return cell.value - cell.previous
    return cell.previous > 0 ? 100 * (cell.value / cell.previous - 1) : null
  }
  const values = grid.flatMap((row, i) => row.flatMap((c, j) => score(c, i, j) ?? []))
  const signed = view === "delta" || view === "growth"
  const percent = ["growth", "row", "column"].includes(view)
  const scale = Math.max(0, ...values.map(Math.abs))
  const money = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const format = (v: number | null) =>
    v === null
      ? "—"
      : `${signed && v > 0 ? "+" : ""}${a.metric.unit === "元" && !percent ? money.format(v) : numeric(v)}${percent ? "%" : ""}`
  const unit = rate && view === "delta" ? "百分点" : percent ? "%" : a.metric.unit
  const color = (v: number | null) => {
    if (p.details || v === null) return
    const weight = scale ? Math.abs(v) / scale : 0
    const tint = v < 0 ? "175, 64, 36" : "33, 78, 201"
    return {
      backgroundColor: `rgba(${tint},${0.045 + 0.93 * weight})`,
      color: weight > 0.78 ? "white" : "var(--ink)",
    }
  }
  const selected = focus && grid[focus.i][focus.j]
  function drill(i: number, j: number) {
    const plan = a.plan
    if (!p.submit || !m || !plan.pivot) return
    const y = m.rows[transpose ? j : i]
    const x = m.columns[transpose ? i : j]
    const filters = [
      ...plan.filters.filter((f) => f.field !== plan.group && f.field !== plan.pivot),
      ...(plan.group ? [{ field: plan.group, value: y.key }] : []),
      { field: plan.pivot, value: x.key },
    ]
    p.submit(`只看${y.label} × ${x.label} · ${a.metric.label}`, {
      ...plan,
      ...selectedPeriod(plan, y.label),
      filters,
      group: undefined,
      pivot: undefined,
      grain: undefined,
      compare: plan.grain ? undefined : plan.compare,
    })
  }
  const gross = { value: a.total, previous: a.previous ?? null }
  const note = m.additive
    ? "按原始记录核对行、列和总计"
    : a.metric.id === "_margin"
      ? "各层级独立计算毛利润之和 ÷ 销售额之和"
      : a.metric.agg === "distinct"
        ? "各层级独立去重，人数不能跨组相加"
        : "各层级按原始记录独立汇总"
  return (
    <div className={`matrix${p.small ? " compact" : ""}${p.details ? " precise" : ""}`}>
      <div className="matrix-controls">
        <fieldset className="matrix-tabs" aria-label="透视数值">
          {modes.map(([id, label]) => (
            <button key={id} aria-pressed={id === view} onClick={() => change(id)}>
              {label}
            </button>
          ))}
        </fieldset>
        <button
          className="transpose"
          onClick={() => {
            swap(!transpose)
            select(undefined)
          }}
          aria-label="行列互换"
        >
          <ArrowRightLeft />
          行列互换
        </button>
      </div>
      <div className="matrix-grid">
        <table aria-label={`${axes.join(" × ")} · ${a.metric.label}`}>
          <thead>
            <tr>
              <th scope="col">
                {axes[0]} ＼ {axes[1]}
              </th>
              {columns.map((c) => (
                <th key={c.label} scope="col">
                  {c.label}
                </th>
              ))}
              <th scope="col">汇总</th>
            </tr>
          </thead>
          <tbody>
            {grid.map((row, i) => (
              <tr key={rows[i].label}>
                <th scope="row">{rows[i].label}</th>
                {row.map((cell, j) => {
                  const v = score(cell, i, j)
                  return (
                    <td key={columns[j].label}>
                      <button
                        aria-label={`${rows[i].label} × ${columns[j].label} ${format(v)}`}
                        style={color(v)}
                        aria-pressed={focus?.i === i && focus.j === j}
                        disabled={cell.value === null && cell.previous === null}
                        onClick={() => select({ i, j })}
                      >
                        {format(v)}
                      </button>
                    </td>
                  )
                })}
                <td>{format(score(rows[i], i))}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">汇总</th>
              {columns.map((c, j) => (
                <td key={c.label}>{format(score(c, undefined, j))}</td>
              ))}
              <td>{format(score(gross))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="matrix-foot">
        <span>
          {unit && `单位 ${unit} · `}
          {note}
        </span>
        {!p.details && values.length > 0 && (
          <span className="matrix-scale">
            {values.some((v) => v < 0) && (
              <>
                {format(-scale)}
                <i className="negative" />
              </>
            )}
            0<i />
            {format(scale)}
          </span>
        )}
      </div>
      {selected && focus ? (
        <div className="matrix-detail" aria-live="polite">
          <div>
            <b>
              {rows[focus.i].label} × {columns[focus.j].label}
            </b>
            <span>
              {a.metric.label} {selected.value === null ? "—" : numeric(selected.value) + a.metric.unit}
            </span>
            {a.plan.compare && (
              <span>
                {prior} {selected.previous === null ? "—" : numeric(selected.previous) + a.metric.unit}
              </span>
            )}
          </div>
          {p.submit && selected.value !== null && (
            <button onClick={() => drill(focus.i, focus.j)}>
              只看这个组合
              <ArrowRight />
            </button>
          )}
          <button aria-label="取消选择" onClick={() => select(undefined)}>
            <X />
          </button>
        </div>
      ) : (
        !p.small && (
          <p className="matrix-hint">
            点击单元格查看明细{p.submit ? "并继续问数" : ""}。横线表示无数据或无法计算
            {view === "growth" ? "，增幅只计算正基数" : ""}。
          </p>
        )
      )}
    </div>
  )
}
