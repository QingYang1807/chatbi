import type { Answer } from "../shared/model"
import type { PublicResult } from "../shared/public"
let space = ""
let revision = ""
export function setSpace(id: string, version = "") {
  revision = version
  space = id
}
export class ApiError extends Error {
  constructor(
    message: string,
    readonly choices: string[],
    readonly status: number,
  ) {
    super(message)
  }
}
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    signal,
    headers: { "content-type": "application/json", "X-ChatBI-Space": space, "X-ChatBI-Revision": revision },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => null)
  // A different tab may have logged out. Wait for a deliberate click before resuming SSO.
  if (res.status === 401 && data?.login === "/auth/login") window.location.replace("/auth/logged-out")
  if (!res.ok || !data)
    throw new ApiError(
      data?.error ??
        (res.status === 413
          ? "文件数据过大，请拆分后再试。"
          : res.status === 429
            ? "操作过于频繁，请稍后重试。"
            : "服务暂不可用，请检查连接后重试。"),
      data?.choices ?? [],
      res.status,
    )
  return data
}
export function download(name: string, text: string, type = "text/plain;charset=utf-8") {
  const href = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement("a")
  a.href = href
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}
export function numeric(value: number, places = 2) {
  return value.toLocaleString("zh-CN", { maximumFractionDigits: places })
}
export function measure(value: number, unit: string) {
  const scale = Math.abs(value) >= 100000000 ? 100000000 : Math.abs(value) >= 10000 ? 10000 : 1
  return numeric(value / scale) + (scale === 10000 ? " 万" : scale === 100000000 ? " 亿" : " ") + unit
}
export const compareName = (answer: Answer) => (answer.plan.compare === "year" ? "去年同期" : "上一期")
// Align by observation date. Sparse series can have different reporting calendars.
export function publicTimeline(data: PublicResult) {
  const available = [...new Set(data.series.flatMap((s) => s.points.map((p) => p.date)))].sort()
  const first = available[0]
  const last = available[available.length - 1]
  // Only npm promises counts for each calendar day. FX and oil publish on market days.
  const dates =
    first && /^\d{4}$/.test(first)
      ? Array.from({ length: Number(last) - Number(first) + 1 }, (_, i) => String(Number(first) + i))
      : first && data.query.provider === "npm"
        ? Array.from({ length: (Date.parse(last) - Date.parse(first)) / 86400000 + 1 }, (_, i) =>
            new Date(Date.parse(first) + i * 86400000).toISOString().slice(0, 10),
          )
        : available
  const series = data.series.map((s) => {
    const observations = new Map(s.points.map((p) => [p.date, p.value]))
    return { label: s.label, values: dates.map((d) => observations.get(d) ?? null) }
  })
  return { dates, series, gaps: series.some((s) => s.values.includes(null)) }
}

export function exportCsv(answer: Answer) {
  const online = answer.publicData
  if (online) {
    const fetched = new Date(online.fetchedAt).toISOString()
    if (online.query.provider === "tradescope")
      return downloadCsv(answer.title, [
        ["来源名称", "网址", "分类", "覆盖市场", "访问范围", "匹配依据", "示例", "检索时间 (UTC)", "说明"],
        ...online.sources.map((s) => [
          s.name,
          s.url,
          s.category ?? "",
          s.market ?? "",
          s.access ?? "",
          s.note ?? "",
          s.example ?? "",
          fetched,
          online.note ?? "",
        ]),
      ])
    const sources = online.sources
      .map((source) => [source.name, source.url, source.note].filter(Boolean).join(" "))
      .join(" | ")
    return downloadCsv(answer.title, [
      ["日期", "对象", "指标", "数值", "单位", "指标代码", "抓取时间 (UTC)", "来源与原始链接", "口径说明"],
      ...online.series.flatMap((s) =>
        s.points.map((point) => [
          point.date,
          s.label,
          online.query.label,
          point.value,
          online.query.unit,
          online.query.indicator,
          fetched,
          sources,
          online.note ?? "",
        ]),
      ),
    ])
  }
  const d = answer.drivers
  const m = answer.pivot
  const rows = m
    ? [
        [
          m.row,
          m.column,
          answer.metric.label + (answer.metric.unit ? `（${answer.metric.unit}）` : ""),
          ...(answer.plan.compare ? [compareName(answer)] : []),
        ],
        ...m.cells.flatMap((row, i) =>
          row.map((c, j) => [
            m.rows[i].label,
            m.columns[j].label,
            c.value ?? "",
            ...(answer.plan.compare ? [c.previous ?? ""] : []),
          ]),
        ),
      ]
    : d
      ? [
          ["影响因素", compareName(answer), "本期", "销售额贡献"],
          ["订单量", d.orders.previous, d.orders.current, d.orders.effect],
          ["客单价", d.ticket.previous, d.ticket.current, d.ticket.effect],
          ["销售额", answer.previous ?? "", answer.total, d.delta],
        ]
      : answer.ranking
        ? [
            [
              answer.dimension ?? "分组",
              "本期",
              compareName(answer),
              answer.ranking.by === "growth" ? "增长率 (%)" : "净变化",
            ],
            ...answer.rows.map((r, i) => [
              r.label,
              r.value,
              r.previous ?? "",
              answer.ranking?.items[i].score ?? "",
            ]),
          ]
        : answer.measures?.length
          ? [
              [
                answer.dimension ?? "范围",
                ...answer.measures.flatMap((m) => [
                  m.metric.label + (m.metric.unit ? `（${m.metric.unit}）` : ""),
                  ...(answer.plan.compare ? [`${m.metric.label}（${compareName(answer)}）`] : []),
                ]),
              ],
              ...answer.measures[0].values.map((v, i) => [
                v.label,
                ...(answer.measures ?? []).flatMap((m) => [
                  m.values[i].value ?? "",
                  ...(answer.plan.compare ? [m.values[i].previous ?? ""] : []),
                ]),
              ]),
            ]
          : answer.contribution
            ? [
                [answer.dimension ?? "分组", "本期", compareName(answer), "增减额"],
                ...answer.contribution.rows.map((r) => [r.label, r.current ?? "", r.previous ?? "", r.delta]),
              ]
            : [
                [
                  answer.dimension ?? "指标",
                  answer.metric.label + (answer.metric.unit ? `（${answer.metric.unit}）` : ""),
                  ...(answer.plan.compare ? [compareName(answer)] : []),
                ],
                ...answer.rows.map((row) => [
                  row.label,
                  row.value,
                  ...(answer.plan.compare ? [row.previous ?? ""] : []),
                ]),
              ]
  downloadCsv(answer.title, rows)
}

function downloadCsv(title: string, rows: (string | number)[][]) {
  const csv = rows
    .map((row) =>
      row
        .map((v) => {
          const text = typeof v === "string" && /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(v) ? `'${v}` : String(v)
          return `"${text.replaceAll('"', '""')}"`
        })
        .join(","),
    )
    .join("\r\n")
  download(`${title}.csv`, `\ufeff${csv}`, "text/csv;charset=utf-8")
}
