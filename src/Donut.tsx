import { useState, type PointerEvent } from "react"
import type { Answer } from "../shared/model"
import { measure, numeric } from "./client"
import "./donut.css"

const palette = ["#3565fb", "#47c6ab", "#9467ef", "#fdad54", "#64baf6", "#e57b9e"]

export function Donut({ answer }: { answer: Answer }) {
  const [hover, highlight] = useState<number>()
  const [pinned, pin] = useState<number>()
  const toggle = (index?: number) => pin(pinned === index ? undefined : index)
  const active = hover ?? pinned
  if (
    !answer.plan.group ||
    answer.plan.limit ||
    !["sum", "count"].includes(answer.metric.agg) ||
    answer.total <= 0 ||
    answer.rows.some((row) => row.value < 0)
  ) {
    return <p className="donut-empty">占比图需要完整分组、非负值和可加总的指标。请切换为条形图或查看表格。</p>
  }

  let offset = 0
  const items = answer.rows.map((row, index) => {
    const share = (100 * row.value) / answer.total
    const color = palette[index] ?? `hsl(${(index * 137.5) % 360} 62% 56%)`
    const percent = share > 0 && share < 0.1 ? "<0.1%" : `${numeric(share, 1)}%`
    const item = { ...row, color, share, percent, offset }
    offset += share
    return item
  })
  const focused = active === undefined ? undefined : items[active]
  const hit = (e: PointerEvent<SVGSVGElement>) => {
    const index = e.target instanceof SVGCircleElement ? e.target.dataset.segment : undefined
    return index === undefined ? undefined : Number(index)
  }

  return (
    <div className="donut" onPointerLeave={() => highlight(undefined)}>
      <div className="donut-layout">
        <div className="donut-ring">
          <svg
            viewBox="0 0 224 224"
            role="img"
            aria-label={`${answer.metric.label}占比，详情见分类列表。`}
            onPointerMove={(e) => e.pointerType !== "touch" && highlight(hit(e))}
            onPointerDown={(e) => toggle(hit(e))}
            onPointerLeave={() => highlight(undefined)}
          >
            <title>{answer.metric.label}占比</title>
            <g fill="none" transform="rotate(-90 112 112)">
              {items.map((row, index) => {
                const gap = items.length > 1 ? Math.min(0.45, row.share / 10) : 0
                return (
                  <circle
                    key={row.label}
                    data-segment={index}
                    cx="112"
                    cy="112"
                    r="90"
                    pathLength="100"
                    stroke={row.color}
                    strokeWidth={index === active ? 35 : 28}
                    opacity={focused && index !== active ? 0.43 : 1}
                    strokeDasharray={`${row.share - gap} 100`}
                    strokeDashoffset={-row.offset - gap / 2}
                  />
                )
              })}
            </g>
          </svg>
          <div className="donut-center">
            <span>{focused?.label ?? (answer.plan.compare ? "本期" : "") + answer.metric.label}</span>
            <strong>{focused?.percent ?? measure(answer.total, answer.metric.unit)}</strong>
            {focused && <span>{measure(focused.value, answer.metric.unit)}</span>}
          </div>
        </div>
        <fieldset className="donut-legend" aria-label="各分类占比，选择可固定高亮">
          {items.map((row, index) => {
            const label = `${row.label} · ${numeric(row.value)}${answer.metric.unit} · ${row.percent}`
            return (
              <button
                type="button"
                key={row.label}
                title={label}
                aria-label={label}
                aria-pressed={index === pinned}
                data-active={index === active}
                onPointerEnter={(e) => e.pointerType !== "touch" && highlight(index)}
                onPointerLeave={() => highlight(undefined)}
                onClick={() => toggle(index)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") pin(undefined)
                }}
              >
                <i style={{ backgroundColor: row.color }} />
                <span>{row.label}</span>
                <span className="donut-value">{measure(row.value, answer.metric.unit)}</span>
                <b>{row.percent}</b>
              </button>
            )
          })}
        </fieldset>
      </div>
    </div>
  )
}
