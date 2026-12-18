import type { Answer } from "../shared/model"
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
export function exportCsv(answer: Answer) {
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
  const csv = rows
    .map((row) =>
      row
        .map((v) => {
          const text = typeof v === "string" && /^\s*[=+\-@]/.test(v) ? `'${v}` : String(v)
          return `"${text.replaceAll('"', '""')}"`
        })
        .join(","),
    )
    .join("\r\n")
  download(`${answer.title}.csv`, `\ufeff${csv}`, "text/csv;charset=utf-8")
}
