import { useEffect, useRef } from "react"
import { init, use } from "echarts/core"
import { BarChart, LineChart, ScatterChart, TreemapChart, HeatmapChart } from "echarts/charts"
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
  DataZoomComponent,
  AriaComponent,
} from "echarts/components"
import { CanvasRenderer } from "echarts/renderers"
import { ImageDown } from "lucide-react"
import type { Answer } from "../shared/model"
import { labels, type Kind } from "../shared/visual"
import { numeric, compareName, publicTimeline } from "./client"
use([
  CanvasRenderer,
  BarChart,
  LineChart,
  ScatterChart,
  TreemapChart,
  HeatmapChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
  DataZoomComponent,
  AriaComponent,
])
const blue = "#416afa",
  green = "#0d9e80",
  red = "#df596c"
const palette = [blue, "#21afac", "#8c77eb", "#feb659", "#e07694", "#37a5e1", "#82be77"]
const colors = (x: number) => (x < 0 ? red : green)
function configuration(a: Answer, kind: Kind, compact: boolean) {
  const unit = a.metric.unit
  const prev = compareName(a)
  const names = a.rows.map((r) => r.label)
  const values = a.rows.map((r) => r.value)
  const category = {
    type: "category",
    data: names,
    axisTick: { show: false },
    axisLine: { lineStyle: { color: "#e7ebf2" } },
    axisLabel: { color: "#66738b", hideOverlap: true, overflow: "truncate", width: compact ? 54 : 95 },
  }
  const value = {
    type: "value",
    axisLabel: {
      color: "#79859c",
      formatter: (v: number) => (Math.abs(v) >= 10000 ? `${numeric(v / 10000, 1)}万` : numeric(v)),
    },
    splitLine: { lineStyle: { color: "#e9edf5", type: "dashed" } },
  }
  const bar = { type: "bar", barMaxWidth: 40, itemStyle: { borderRadius: [4, 4, 0, 0] } }
  const line = { type: "line", symbol: "circle", symbolSize: 6, lineStyle: { width: 2.5 } }
  const tooltip = {
    renderMode: "richText",
    confine: true,
    trigger: "axis",
    backgroundColor: "#fff",
    textStyle: { fontSize: 12 },
  }
  const xZoom =
    names.length > 30
      ? [
          { type: "slider", height: 16, bottom: 0, startValue: 0, endValue: 29, showDetail: false },
          { type: "inside", zoomOnMouseWheel: "ctrl" },
        ]
      : []
  const common = {
    animation: false,
    aria: { enabled: true },
    color: palette,
    tooltip,
    grid: { left: 6, right: 16, top: 36, bottom: xZoom.length ? 39 : 8, containLabel: true },
    legend: {
      type: "scroll",
      top: 0,
      icon: "roundRect",
      itemWidth: 12,
      itemHeight: 8,
      textStyle: { color: "#63718a", fontSize: 11 },
    },
    xAxis: category,
    yAxis: value,
    dataZoom: xZoom,
  }
  if (a.publicData) {
    const timeline = publicTimeline(a.publicData)
    const trend = kind === "multiLine"
    const unit = a.publicData.query.unit
    const axis = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumSignificantDigits: 5 })
    const detail = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 8 })
    const indexed = unit.startsWith("指数（")
    const dense = timeline.dates.length > 60
    return {
      ...common,
      grid: { ...common.grid, left: 0, right: 12, bottom: dense ? 34 : 8 },
      tooltip: {
        ...tooltip,
        valueFormatter: (n: number | null) =>
          n == null ? "—" : indexed ? numeric(n) : `${detail.format(n)} ${unit}`,
      },
      xAxis: {
        ...category,
        data: timeline.dates,
        boundaryGap: !trend,
        axisLabel: {
          ...category.axisLabel,
          fontSize: compact ? 10 : 11,
          width: 78,
        },
      },
      yAxis: {
        ...value,
        scale: trend,
        axisLabel: { ...value.axisLabel, formatter: axis.format, fontSize: compact ? 10 : 11 },
      },
      dataZoom: dense ? [{ type: "slider", height: 13, bottom: 2, showDetail: false }] : [],
      series: timeline.series.map((s) => ({
        ...(trend ? line : bar),
        name: s.label,
        data: s.values,
        connectNulls: false,
        emphasis: { focus: "series" },
        showSymbol: !dense || timeline.gaps,
      })),
    }
  }
  if (a.pivot) {
    const matrix = a.pivot
    const trend = kind === "multiLine"
    const stack = kind === "stacked"
    return {
      ...common,
      tooltip: { ...tooltip, valueFormatter: (n: number | null) => (n == null ? "—" : numeric(n) + unit) },
      xAxis: { ...category, data: matrix.rows.map((r) => r.label), boundaryGap: !trend },
      series: matrix.columns.map((column, i) => ({
        ...(trend ? line : bar),
        name: column.label,
        stack: stack ? "total" : undefined,
        itemStyle: stack ? { borderRadius: 0 } : undefined,
        emphasis: { focus: "series" },
        data: matrix.cells.map((row) => row[i].value),
      })),
    }
  }
  if (kind === "tree")
    return {
      animation: false,
      color: palette,
      tooltip: { ...tooltip, trigger: "item" },
      series: [
        {
          type: "treemap",
          top: 2,
          left: 0,
          right: 0,
          bottom: 0,
          breadcrumb: { show: false },
          roam: false,
          nodeClick: false,
          visibleMin: 0,
          itemStyle: { gapWidth: 3, borderRadius: 6 },
          label: { formatter: "{b}\n{c}", lineHeight: 20 },
          data: a.rows.map((r) => ({ name: r.label, value: r.value })),
        },
      ],
    }
  if (kind === "heat") {
    const months = a.plan.grain === "month"
    const categories = [...new Set(names.map((n) => n.slice(0, months ? 4 : 7)))]
    const cols = Array.from({ length: months ? 12 : 31 }, (_, i) => String(i + 1))
    return {
      ...common,
      grid: { ...common.grid, top: 8, bottom: 46 },
      legend: { show: false },
      tooltip: { ...tooltip, trigger: "item" },
      dataZoom: [],
      xAxis: { ...category, data: cols },
      yAxis: { ...category, data: categories, inverse: true },
      visualMap: {
        dimension: 2,
        min: Math.min(...values),
        max: Math.max(...values),
        calculable: false,
        orient: "horizontal",
        left: "center",
        bottom: 0,
        itemHeight: compact ? 90 : 170,
        itemWidth: 8,
        text: ["高", "低"],
        inRange: { color: ["#edf3ff", "#91c1ff", "#476bfa", "#2836aa"] },
      },
      series: [
        {
          name: a.metric.label,
          type: "heatmap",
          itemStyle: { borderColor: "#fff", borderWidth: 2, borderRadius: 4 },
          data: a.rows.map((r) => ({
            name: r.label,
            value: [Number(r.label.slice(-2)) - 1, categories.indexOf(r.label.slice(0, months ? 4 : 7)), r.value],
          })),
        },
      ],
    }
  }
  if (kind === "rank" || kind === "horizontal") {
    const rank = kind === "rank" ? a.ranking : undefined
    const rows = rank?.items ?? a.rows.map((r) => ({ label: r.label, score: r.value }))
    const suffix = rank?.by === "growth" ? "%" : unit
    return {
      ...common,
      grid: { ...common.grid, top: 12, right: rows.length > 11 ? 32 : 16, bottom: 4 },
      dataZoom:
        rows.length > 11
          ? [
              {
                type: "slider",
                width: 14,
                yAxisIndex: 0,
                right: 2,
                startValue: 0,
                endValue: 10,
                showDetail: false,
              },
            ]
          : [],
      legend: { show: false },
      xAxis: value,
      yAxis: { ...category, inverse: true, data: rows.map((r) => r.label) },
      series: [
        {
          ...bar,
          barMaxWidth: 24,
          name: rank ? (rank.by === "growth" ? "增长率" : "净变化") : a.metric.label,
          data: rows.map((r) => ({
            value: r.score,
            itemStyle: { color: rank ? colors(r.score) : blue, borderRadius: 4 },
          })),
          label: {
            show: !!rank,
            position: "insideRight",
            fontSize: 11,
            formatter: (p: { value: number }) => numeric(p.value) + suffix,
          },
        },
      ],
    }
  }
  if (kind === "bridge") {
    const effects = a.drivers
      ? [
          { label: "订单量", delta: a.drivers.orders.effect },
          { label: "客单价", delta: a.drivers.ticket.effect },
        ]
      : (a.contribution?.rows ?? [])
    const start = a.previous ?? a.total - (a.contribution?.delta ?? 0)
    let running = start
    const bars = [
      { label: prev, from: 0, to: start },
      ...effects.map((r) => {
        const from = running
        running += r.delta
        return { label: r.label, from, to: running }
      }),
      { label: "本期", from: 0, to: a.total },
    ]
    const steps = bars.map((r, i) => ({
      name: r.label,
      delta: r.to - r.from,
      low: Math.min(r.from, r.to),
      high: Math.max(r.from, r.to),
      color: !i || i === bars.length - 1 ? blue : colors(r.to - r.from),
    }))
    // Split at zero so a negative intermediate balance remains a floating bar.
    return {
      ...common,
      legend: { show: false },
      dataZoom: [],
      tooltip: {
        ...tooltip,
        trigger: "item",
        formatter: (p: { dataIndex: number }) =>
          `${steps[p.dataIndex].name}  ${numeric(steps[p.dataIndex].delta)}${unit}`,
      },
      xAxis: { ...category, data: steps.map((s) => s.name) },
      series: [1, -1].flatMap((sign) => {
        const clamp = (n: number) => (sign > 0 ? Math.max(n, 0) : Math.min(n, 0))
        return [
          {
            ...bar,
            stack: "balance",
            silent: true,
            itemStyle: { color: "transparent" },
            data: steps.map((s) => clamp(sign > 0 ? s.low : s.high)),
          },
          {
            ...bar,
            stack: "balance",
            barMinHeight: 0,
            data: steps.map((s) => ({
              value: clamp(sign > 0 ? s.high : s.low) - clamp(sign > 0 ? s.low : s.high),
              itemStyle: { color: s.color, borderRadius: 3 },
            })),
          },
        ]
      }),
    }
  }
  if (kind === "pareto") {
    const sorted = a.rows.toSorted((l, r) => r.value - l.value)
    let total = 0
    return {
      ...common,
      xAxis: { ...category, data: sorted.map((r) => r.label) },
      yAxis: [
        value,
        { type: "value", min: 0, max: 100, axisLabel: { formatter: "{value}%" }, splitLine: { show: false } },
      ],
      series: [
        { ...bar, name: a.metric.label, data: sorted.map((r) => r.value) },
        {
          ...line,
          name: "累计占比 (%)",
          yAxisIndex: 1,
          data: sorted.map((r) => {
            total += r.value
            return Number(((100 * total) / a.total).toFixed(2))
          }),
        },
      ],
    }
  }
  if (kind === "slope")
    return {
      ...common,
      dataZoom: [],
      xAxis: { ...category, data: [prev, "本期"] },
      series: a.rows
        .filter((r) => r.previous !== undefined)
        .map((r) => ({ ...line, name: r.label, data: [r.previous, r.value] })),
    }
  if ((kind === "combo" || kind === "scatter") && a.measures) {
    const pair = a.measures.slice(0, 2)
    const title = pair.map((m) => m.metric.label + (m.metric.unit ? ` (${m.metric.unit})` : ""))
    if (kind === "scatter")
      return {
        ...common,
        dataZoom: [],
        legend: { show: false },
        grid: { ...common.grid, top: 30, bottom: 34 },
        xAxis: { ...value, name: title[0], nameLocation: "middle", nameGap: 29, scale: true },
        yAxis: { ...value, name: title[1], scale: true },
        tooltip: { ...tooltip, trigger: "item" },
        series: [
          {
            name: title.join(" × "),
            type: "scatter",
            symbolSize: 12,
            data: pair[0].values.flatMap((r, i) =>
              r.value === null || pair[1].values[i]?.value == null
                ? []
                : [{ name: r.label, value: [r.value, pair[1].values[i].value] }],
            ),
          },
        ],
      }
    return {
      ...common,
      xAxis: { ...category, data: pair[0].values.map((v) => v.label) },
      yAxis: [value, { ...value, splitLine: { show: false } }],
      series: pair.map((m, i) => ({
        ...(i ? line : bar),
        name: title[i],
        yAxisIndex: i,
        data: m.values.map((v) => v.value),
      })),
    }
  }
  let sum = 0
  return {
    ...common,
    series:
      kind === "paired"
        ? [
            { ...bar, name: "本期", data: values },
            {
              ...bar,
              name: prev,
              data: a.rows.map((r) => r.previous ?? null),
              itemStyle: { color: "#b9c9f8", borderRadius: [4, 4, 0, 0] },
            },
          ]
        : [
            {
              ...line,
              areaStyle: { opacity: 0.11 },
              name: kind === "cumulative" ? `累计${a.metric.label}` : a.metric.label,
              data:
                kind === "cumulative"
                  ? values.map((v) => {
                      sum += v
                      return Number(sum.toFixed(6))
                    })
                  : values,
            },
          ],
  }
}

export default function AdvancedPlot(p: {
  answer: Answer
  kind: Kind
  small?: boolean
  choose?: (label: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const chart = useRef<ReturnType<typeof init> | null>(null)
  const click = useRef(p.choose)
  click.current = p.choose
  useEffect(() => {
    if (!host.current) return
    const element = host.current
    const instance = init(element, undefined, { renderer: "canvas" })
    chart.current = instance
    instance.setOption(configuration(p.answer, p.kind, element.clientWidth < 510))
    instance.on("click", (e) => {
      const label = p.kind === "slope" ? e.seriesName : e.name
      if (label && (p.answer.publicData || p.answer.rows.some((r) => r.label === label))) click.current?.(label)
    })
    const observer = new ResizeObserver(() => instance.resize())
    observer.observe(element)
    return () => {
      observer.disconnect()
      instance.dispose()
      chart.current = null
    }
  }, [p.answer, p.kind])
  return (
    <div className="viz">
      <div
        ref={host}
        role="img"
        aria-label={`${labels[p.kind]} · ${p.answer.title}`}
        style={{ height: p.small ? 230 : p.answer.publicData ? "var(--public-height)" : 310, width: "100%" }}
      />
      {!p.small && (
        <div className="spread viz-caption">
          <span>
            {p.answer.publicData
              ? p.answer.publicData.series.length > 1
                ? "点图例切换系列，选数据点核对原值"
                : "选数据点核对原值"
              : p.answer.pivot
                ? `${p.answer.pivot.row} × ${p.answer.pivot.column} · 本期值，点击图例可隐藏系列`
                : p.kind === "heat"
                  ? p.answer.plan.grain === "month"
                    ? "行是年份，列是月份，留白表示无记录"
                    : "行是月份，列是日，留白表示无记录"
                  : p.kind === "bridge"
                    ? "蓝色为期初与期末，绿色为增加，红色为减少"
                    : p.kind === "rank"
                      ? p.answer.ranking?.by === "growth"
                        ? "按增长率排序"
                        : "按净变化排序"
                      : p.kind === "combo"
                        ? "前两个指标分别使用左轴和右轴"
                        : p.kind === "scatter"
                          ? "每个点表示同一分组的前两个指标"
                          : labels[p.kind]}
          </span>
          <button
            onClick={() => {
              if (!chart.current) return
              const link = document.createElement("a")
              link.download = `${p.answer.title}.png`
              const source = p.answer.publicData
              link.href = source
                ? publicImage(chart.current, source)
                : chart.current.getDataURL({ type: "png", backgroundColor: "#ffffff", pixelRatio: 2 })
              link.click()
            }}
          >
            <ImageDown />
            保存图片
          </button>
        </div>
      )}
    </div>
  )
}

// A downloaded public chart needs its unit, provenance and retrieval date outside the conversation.
function publicImage(chart: ReturnType<typeof init>, data: NonNullable<Answer["publicData"]>) {
  const image = chart.renderToCanvas({ backgroundColor: "#fff", pixelRatio: 2 })
  const canvas = document.createElement("canvas")
  canvas.width = image.width + 64
  const caption = canvas.getContext("2d")
  if (!caption) return image.toDataURL()
  const title = [data.query.label, data.query.unit].filter(Boolean).join(" · ")
  const names = [...new Set(data.sources.map((s) => s.name))].join("、")
  const lines = [
    { text: title, font: "600 30px system-ui" },
    { text: `来源　${names}`, font: "22px system-ui" },
    { text: `ChatBI　${new Date(data.fetchedAt).toISOString().slice(0, 10)} 抓取 (UTC)`, font: "22px system-ui" },
  ].map((line) => {
    caption.font = line.font
    const parts = [""]
    for (const character of line.text) {
      const next = parts[parts.length - 1] + character
      if (caption.measureText(next).width > image.width) parts.push(character)
      else parts[parts.length - 1] = next
    }
    return { ...line, parts }
  })
  canvas.height = image.height + 80 + lines.reduce((n, line) => n + line.parts.length * 42, 0)
  caption.fillStyle = "#fff"
  caption.fillRect(0, 0, canvas.width, canvas.height)
  let y = 48
  lines.forEach((line, i) => {
    caption.fillStyle = i === 0 ? "#161e31" : "#546176"
    caption.font = line.font
    for (const part of line.parts) {
      caption.fillText(part, 32, y)
      y += 42
    }
    if (i === 0) {
      caption.drawImage(image, 32, y - 8)
      y += image.height + 32
    }
  })
  return canvas.toDataURL()
}
