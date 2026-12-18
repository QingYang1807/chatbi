import { useId, useRef, useEffect, useState } from "react"
import type { Answer } from "../shared/model"
import { compareName, numeric } from "./client"

function curve(points: number[][]) {
  return points.reduce((path, [x, y], i) => {
    if (i === 0) return `M${x} ${y}`
    const prev = points[i - 1]
    const dx = (x - prev[0]) / 3
    // Monotone cubic interpolation. Flat tangents at extrema prevent false peaks.
    const slope = (j: number) => {
      if (!points[j - 1] || !points[j + 1]) return 0
      const a = points[j][1] - points[j - 1][1]
      const b = points[j + 1][1] - points[j][1]
      return a * b <= 0 ? 0 : (2 * a * b) / (a + b) / 3
    }
    return `${path} C${prev[0] + dx} ${prev[1] + slope(i - 1)} ${x - dx} ${y - slope(i)} ${x} ${y}`
  }, "")
}

export function Plot({
  answer,
  style,
  small = false,
  choose,
}: {
  answer: Answer
  style: "line" | "bar"
  small?: boolean
  choose?: (label: string) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const uid = useId()
  const [size, resize] = useState({ width: 700, height: 225 })
  const [active, inspect] = useState<number>()
  useEffect(() => {
    const observer = new ResizeObserver(([e]) =>
      resize({ width: e.contentRect.width, height: e.contentRect.height }),
    )
    if (root.current) observer.observe(root.current)
    return () => observer.disconnect()
  }, [])
  const values = answer.rows
  const n = values.length
  const showPrior = values.some((v) => v.previous !== undefined)
  const w = Math.max(170, size.width)
  const h = Math.max(130, size.height)
  const lo = Math.min(0, ...values.flatMap((r) => [r.value, r.previous ?? 0]))
  const hi = Math.max(0, ...values.flatMap((r) => [r.value, r.previous ?? 0]))
  const unit = (hi - lo || 1) / (h < 190 ? 3 : 4)
  const power = 10 ** Math.floor(Math.log10(unit))
  const step = ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s * power >= unit) ?? 10) * power
  const high = hi === lo ? step * 4 : Math.ceil(hi / step) * step
  const low = Math.floor(lo / step) * step
  const ticks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + step * i)
  const scale = Math.max(hi, -lo) >= 1e8 ? 1e8 : Math.max(hi, -lo) >= 1e4 ? 1e4 : 1
  const display = (v: number) =>
    numeric(v / scale, Math.max(1, Math.min(8, Math.ceil(-Math.log10(step / scale)) + 1))) +
    (v === 0 ? "" : scale === 1e8 ? "亿" : scale === 1e4 ? "万" : "")
  const left = Math.max(34, Math.max(...ticks.map((v) => display(v).length)) * 7 + 19)
  const right = w - (w < 460 ? 15 : 22)
  const bottom = h - 30
  const line = style === "line"
  const gap = (right - left) / Math.max(1, line ? n - 1 : n)
  const x = (i: number) => (n === 1 ? (left + right) / 2 : left + gap * (i + (line ? 0 : 0.5)))
  const y = (v: number) => bottom - ((v - low) / (high - low)) * (bottom - 12)
  const path = curve(values.map((v, i) => [x(i), y(v.value)]))
  const prevPath = values
    .reduce<number[][][]>(
      (groups, v, i) => {
        if (v.previous === undefined) {
          groups.push([])
          return groups
        }
        groups[groups.length - 1].push([x(i), y(v.previous)])
        return groups
      },
      [[]],
    )
    .filter((g) => g.length)
    .map(curve)
    .join(" ")
  const every = Math.max(
    1,
    Math.ceil(n / Math.max(2, Math.floor((right - left) / (answer.plan.grain === "month" ? 50 : 68)))),
  )
  const width = Math.max(1, Math.min(46, gap * 0.66) / (showPrior ? 2 : 1))
  const focus = active === undefined ? undefined : values[active]
  const distinctMonths = n <= 12 && new Set(values.map((v) => v.label.slice(-2))).size === n
  const label = (s: string) =>
    answer.plan.grain === "month"
      ? distinctMonths
        ? `${Number(s.slice(-2))}月`
        : s.slice(2).replace("-", ".")
      : answer.plan.grain === "day" || answer.plan.grain === "week"
        ? s.slice(5)
        : s.length > 6
          ? `${s.slice(0, 5)}…`
          : s
  return (
    <div className="plot" ref={root} onPointerLeave={() => inspect(undefined)}>
      <svg
        width="100%"
        height="100%"
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={answer.summary}
        onPointerMove={(e) => {
          const cursor = e.clientX - e.currentTarget.getBoundingClientRect().left
          inspect(Math.min(n - 1, Math.max(0, Math.round((cursor - x(0)) / gap))))
        }}
      >
        <title>{answer.title}</title>
        <defs>
          <linearGradient id={uid} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
            <stop stopColor="#366aff" stopOpacity=".24" />
            <stop offset="1" stopColor="#4775ff" stopOpacity=".012" />
          </linearGradient>
        </defs>
        {ticks.map((value) => (
          <g key={value}>
            <text x={left - 12} y={y(value) + 4} textAnchor="end">
              {display(value)}
            </text>
            <line
              x1={left}
              x2={right}
              y1={y(value)}
              y2={y(value)}
              stroke={value === 0 ? "#dce2ef" : "#e6eaf1"}
              strokeDasharray={value === 0 ? "" : "4 4"}
            />
          </g>
        ))}
        {values.map(
          (r, i) =>
            i % every === 0 && (
              <text
                key={r.label}
                textAnchor={x(i) > w - 27 && label(r.label).length > 3 ? "end" : "middle"}
                x={x(i)}
                y={h - 5}
              >
                {label(r.label)}
              </text>
            ),
        )}
        {line ? (
          <g>
            <path fill={`url(#${uid})`} d={`${path} L${x(n - 1)} ${y(0)} L${x(0)} ${y(0)} Z`} />
            {showPrior && (
              <path
                d={prevPath}
                fill="none"
                stroke="#96a7c7"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeDasharray="6 6"
              />
            )}
            <path d={path} stroke="#3262fa" fill="none" strokeWidth={small ? 2.6 : 3.2} strokeLinecap="round" />
            {n <= 24 &&
              values.map((r, i) => (
                <circle
                  key={r.label}
                  cx={x(i)}
                  cy={y(r.value)}
                  r={small ? 2.5 : 3.7}
                  stroke="#3262fa"
                  strokeWidth="2.1"
                  fill="#fff"
                />
              ))}
          </g>
        ) : (
          values.map((r, i) => (
            <g key={r.label} opacity={focus && i !== active ? 0.6 : 1}>
              <rect
                x={x(i) - (showPrior ? width + 1 : width / 2)}
                y={Math.min(y(0), y(r.value))}
                width={width}
                height={Math.abs(y(0) - y(r.value))}
                rx={Math.min(4, width / 3)}
                fill="#3d6bff"
              />
              {r.previous !== undefined && (
                <rect
                  x={x(i) + 1}
                  width={width}
                  y={Math.min(y(0), y(r.previous))}
                  height={Math.abs(y(0) - y(r.previous))}
                  fill="#bac8e3"
                  rx={Math.min(4, width / 3)}
                />
              )}
            </g>
          ))
        )}
        {active !== undefined && focus && (
          <g>
            <line x1={x(active)} x2={x(active)} y1="8" y2={bottom} stroke="#a4b6ee" strokeDasharray="4 3" />
            {line && (
              <circle cx={x(active)} cy={y(focus.value)} r="5" stroke="white" strokeWidth="2" fill="#315df5" />
            )}
          </g>
        )}
      </svg>
      {choose &&
        n <= 60 &&
        values.map((row, i) => {
          const start = n === 1 ? left : Math.max(left - 10, x(i) - gap / 2)
          const end = n === 1 ? right : Math.min(right + 10, x(i) + gap / 2)
          return (
            <button
              type="button"
              className="point-hit"
              key={row.label}
              aria-label={`探索${row.label}，${numeric(row.value)}${answer.metric.unit}`}
              style={{ left: start, width: Math.max(1, end - start) }}
              onPointerEnter={() => inspect(i)}
              onFocus={() => inspect(i)}
              onBlur={() => inspect(undefined)}
              onClick={() => {
                inspect(undefined)
                choose(row.label)
              }}
            />
          )
        })}
      {active !== undefined && focus && (
        <div
          className="tooltip"
          style={{
            left: Math.min(Math.max(0, w - 172), Math.max(0, x(active) + (x(active) > w / 2 ? -182 : 16))),
          }}
        >
          <b>{focus.label}</b>
          <div>
            本期　{numeric(focus.value)}
            {answer.metric.unit}
          </div>
          {focus.previous !== undefined && (
            <div>
              {compareName(answer)}　{numeric(focus.previous)}
              {answer.metric.unit}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
