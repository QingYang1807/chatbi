import { ArrowRight, X } from "lucide-react"
import type { Answer, Plan } from "../shared/model"
import type { Dataset } from "../shared/app"
import { measure, numeric } from "./client"
import "./explore.css"

export function MeasureStrip(p: { answer: Answer; active: string; choose: (id: string) => void }) {
  const a = p.answer
  if (!a.measures) return null
  return (
    <div className="measure-strip">
      {a.measures.map((m) => {
        const ratio = m.metric.unit === "%"
        const delta =
          m.previous !== undefined && (ratio || m.previous > 0)
            ? ratio
              ? m.total - m.previous
              : (m.total / m.previous - 1) * 100
            : undefined
        const title = m.metric.label
        return (
          <button
            key={m.metric.id}
            aria-pressed={m.metric.id === p.active}
            aria-label={`查看${title}`}
            onClick={() => p.choose(m.metric.id)}
          >
            <span>{title}</span>
            <strong>{measure(m.total, m.metric.unit)}</strong>
            {delta !== undefined && (
              <small className={delta >= 0 ? "success" : "error"}>
                {a.plan.compare === "year" ? "同比" : "环比"} {delta > 0 ? "+" : ""}
                {numeric(delta, 2)}
                {ratio ? " 个百分点" : "%"}
              </small>
            )}
          </button>
        )
      })}
    </div>
  )
}

export function displayedMeasure(a: Answer, id: string): Answer {
  const measure = a.measures?.find((m) => m.metric.id === id)
  if (!measure || id === a.metric.id) return a
  return {
    ...a,
    metric: measure.metric,
    previous: measure.previous,
    total: measure.total,
    rows: measure.values.flatMap((r) =>
      r.value === null ? [] : [{ label: r.label, value: r.value, previous: r.previous }],
    ),
    summary: `${measure.metric.label} · ${numeric(measure.total)}${measure.metric.unit}`,
  }
}

// Closed calendar boundaries are intersected with the original period so
// selecting a partial month never expands the scope of the parent question.
export function selectedPeriod(plan: Plan, label: string) {
  const grain = plan.grain
  if (!grain) return {}
  const start = grain === "year" ? `${label}-01-01` : grain === "month" ? `${label}-01` : label
  const date = new Date(`${start}T00:00:00Z`)
  if (grain === "month") date.setUTCMonth(date.getUTCMonth() + 1, 0)
  if (grain === "year") date.setUTCMonth(11, 31)
  if (grain === "week") date.setUTCDate(date.getUTCDate() + 6)
  const end = date.toISOString().slice(0, 10)
  return {
    start: plan.start && plan.start > start ? plan.start : start,
    end: plan.end && plan.end < end ? plan.end : end,
    relative: undefined,
  }
}

export function Explore(p: {
  data: Dataset
  answer: Answer
  label: string
  close: () => void
  submit: (title: string, plan: Plan) => void
}) {
  const a = p.answer
  const point = a.rows.find((r) => r.label === p.label)
  if (!point) return null
  const group = a.plan.group
  const filters = group
    ? [
        ...a.plan.filters.filter((f) => f.field !== group),
        { field: group, value: p.label === "（空值）" ? null : p.label },
      ]
    : a.plan.filters
  const plan = {
    ...a.plan,
    ...selectedPeriod(a.plan, p.label),
    metric: a.metric.id,
    measures: undefined,
    ratio: a.metric.id === "_margin" ? a.plan.ratio : undefined,
    group: undefined,
    grain: undefined,
    contribution: undefined,
    rankBy: undefined,
    direction: undefined,
    drivers: undefined,
    limit: undefined,
    order: undefined,
    filters,
  }
  const dates = p.data.model.tables.find((t) => t.id === a.metric.table)?.fields.some((f) => f.type === "date")
  const dimensions = p.data.model.tables
    .flatMap((t) =>
      t.fields
        .filter((f) => f.type === "text" && t.key !== f.id && !/编号|名称|_id$/.test(f.label + f.id))
        .map((f) => ({ id: `${t.id}.${f.id}`, label: f.label })),
    )
    .filter((d) => !filters.some((f) => f.field === d.id))
    .slice(0, 3)
  const grain = !a.plan.grain || a.plan.grain === "year" ? "month" : "day"
  const showTrend = dates && a.plan.grain !== "day"
  const prefix = `${p.label} · ${a.metric.label}`
  const compare = point.previous !== undefined && plan.compare && ["sum", "count"].includes(a.metric.agg)
  return (
    <div className="explore">
      <div className="spread">
        <b>
          {p.label}　{numeric(point.value)} {a.metric.unit}
        </b>
        <button className="icon-btn" aria-label="取消选点" onClick={p.close}>
          <X />
        </button>
      </div>
      <div className="explore-actions">
        {showTrend && (
          <button
            onClick={() => p.submit(prefix + (grain === "month" ? "按月趋势" : "按日趋势"), { ...plan, grain })}
          >
            {grain === "month" ? "按月展开" : "按日展开"}
            <ArrowRight />
          </button>
        )}
        {dimensions.map((d) => {
          const text = `按${d.label}${compare ? "看贡献" : "拆分"}`
          return (
            <button
              key={d.id}
              onClick={() => p.submit(prefix + text, { ...plan, group: d.id, contribution: !!compare })}
            >
              {text}
              <ArrowRight />
            </button>
          )
        })}
        {!showTrend && !dimensions.length && (
          <button onClick={() => p.submit(prefix, plan)}>
            只看这一项
            <ArrowRight />
          </button>
        )}
      </div>
    </div>
  )
}
