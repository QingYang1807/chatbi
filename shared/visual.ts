import type { Answer } from "./model"

export const kinds = [
  "matrix",
  "grouped",
  "stacked",
  "multiLine",
  "line",
  "bar",
  "pie",
  "number",
  "area",
  "horizontal",
  "paired",
  "rank",
  "bridge",
  "tree",
  "pareto",
  "heat",
  "combo",
  "scatter",
  "slope",
  "cumulative",
] as const
export type Kind = (typeof kinds)[number]
export const labels: Record<Kind, string> = {
  matrix: "交叉热力图",
  grouped: "分组柱状图",
  stacked: "堆叠柱状图",
  multiLine: "多系列折线图",
  number: "关键指标",
  line: "折线图",
  bar: "柱状图",
  pie: "环形图",
  area: "面积图",
  horizontal: "条形图",
  paired: "对比柱状图",
  rank: "变化排名图",
  bridge: "瀑布图",
  tree: "矩形树图",
  pareto: "帕累托图",
  heat: "热力图",
  combo: "组合图",
  scatter: "散点图",
  slope: "斜率图",
  cumulative: "累计趋势图",
}

export function options(a: Answer): Kind[] {
  if (a.pivot) {
    const m = a.pivot
    const choices: Kind[] = ["matrix"]
    if (m.columns.length < 2 || m.columns.length > 7 || m.rows.length > 30) return choices
    if (
      a.plan.grain &&
      m.rows.length > 1 &&
      consecutive(
        m.rows.map((r) => r.label),
        a.plan.grain,
      )
    )
      choices.push("multiLine")
    if (m.additive && m.cells.every((row) => row.every((c) => c.value !== null && c.value >= 0)))
      choices.push("stacked")
    if (m.rows.length * m.columns.length <= 96) choices.push("grouped")
    return choices
  }
  const out: Kind[] = []
  if (a.dimension && a.rows.length) {
    out.push("bar", "horizontal")
    if (a.plan.grain && !a.plan.order) {
      out.push("line", "area")
      if (!a.plan.limit && ["sum", "count"].includes(a.metric.agg)) out.push("cumulative")
      if (
        (a.plan.grain === "day" || a.plan.grain === "month") &&
        a.rows.length >= 7 &&
        a.rows.every((r) => /^\d{4}-\d\d(-\d\d)?$/.test(r.label))
      )
        out.push("heat")
    }
    if (
      a.plan.group &&
      !a.plan.limit &&
      !a.measures &&
      a.rows.length > 1 &&
      ["sum", "count"].includes(a.metric.agg) &&
      a.total > 0 &&
      a.rows.every((r) => r.value >= 0)
    ) {
      if (a.rows.length <= 12) out.push("pie")
      out.push("tree", "pareto")
    }
    if (a.rows.some((r) => r.previous !== undefined)) {
      out.push("paired")
      if (a.rows.filter((r) => r.previous !== undefined).length >= 2 && a.rows.length <= 10) out.push("slope")
    }
    if (a.measures && a.measures.length >= 2) {
      out.push("combo")
      if (
        a.measures[0].values.filter((v, i) => v.value != null && a.measures?.[1].values[i]?.value != null)
          .length >= 2
      )
        out.push("scatter")
    }
    if (a.ranking?.items.length) out.push("rank")
  } else out.push("number")
  if (a.contribution || a.drivers) out.push("bridge")
  return out
}
function consecutive(labels: string[], grain: NonNullable<Answer["plan"]["grain"]>) {
  return labels.slice(1).every((value, i) => {
    const before = labels[i]
    if (grain === "year") return Number(value) === Number(before) + 1
    if (grain === "month")
      return (
        Number(value.slice(0, 4)) * 12 + Number(value.slice(-2)) ===
        Number(before.slice(0, 4)) * 12 + Number(before.slice(-2)) + 1
      )
    return Date.parse(value) - Date.parse(before) === (grain === "day" ? 1 : 7) * 86400000
  })
}

export function recommend(a: Answer): Kind {
  const choices = options(a)
  if (a.visual && choices.includes(a.visual)) return a.visual
  if (choices.includes("multiLine") && !a.plan.compare) return "multiLine"
  if (a.pivot) return "matrix"
  if (choices.includes("bridge")) return "bridge"
  if (choices.includes("rank")) return "rank"
  if (choices.includes("heat") && a.plan.grain === "day" && a.rows.length > 45) return "heat"
  if (choices.includes("combo") && a.measures?.length === 2 && a.plan.grain) return "combo"
  if (
    a.plan.group &&
    choices.includes("horizontal") &&
    (a.rows.length > 7 || a.plan.limit || a.rows.some((r) => r.label.length > 6))
  )
    return "horizontal"
  if (choices.includes(a.chart)) return a.chart
  return choices[0]
}
export function chartRequest(q: string) {
  const text = q
    .replace(/饼图/g, "环形图")
    .replace(/堆积柱状图|堆叠图|堆叠柱图/g, "堆叠柱状图")
    .replace(/多条折线图|多折线图/g, "多系列折线图")
    .replace(/柱线图|双轴图/g, "组合图")
    .replace(/水平柱状图|横向柱状图/g, "条形图")
  const kind = kinds
    .toSorted((a, b) => labels[b].length - labels[a].length)
    .find((k) => k !== "number" && text.includes(labels[k]))
  if (!kind) return { question: q }
  const question = text
    .replace(
      new RegExp(
        `(?:请|帮我)?(?:换成|改成|切换到|用|以|画一张|画个|生成|绘制|做成|改用|做个)?${labels[kind]}(?:来)?(?:展示|呈现|显示|看看|看)?`,
      ),
      "",
    )
    .replace(/^[，,。\s]+|[，,。\s]+$/g, "")
  return { question, kind }
}
