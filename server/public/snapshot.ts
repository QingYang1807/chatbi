import type { Metric, Model } from "../../shared/model"
import type { PublicResult } from "../../shared/public"
import { fingerprint, fromSheet, sheetSchema } from "../import"
import { isAnnual } from "./period"

// Create a working copy from the server's verified answer. The personal question and
// model narrative do not belong in a shared data source.
export function publicSnapshot(data: PublicResult): Model {
  const day = new Date(data.fetchedAt).toISOString().slice(0, 10)
  if (data.query.provider === "tradescope") {
    const model = fromSheet(
      sheetSchema.parse({
        name: `公开名录 · ${day}`,
        columns: ["来源名称", "分类", "覆盖市场", "网址", "访问范围", "匹配依据", "示例", "采集日期"],
        rows: data.sources.map((s) => [s.name, s.category, s.market, s.url, s.access, s.note, s.example, day]),
      }),
    )
    model.tables[0].key = "c4"
    model.metrics = [
      {
        id: "row_count",
        label: "记录数",
        unit: "个入口",
        agg: "count",
        table: "data",
        field: "c4",
        description: "按已核对的名录网址计数，不能推断企业总数。",
      },
    ]
    return model
  }
  const q = data.query
  const annual = isAnnual(q.provider)
  const name = `${q.label.slice(0, 45)} · ${data.series
    .map((s) => s.label)
    .join("、")
    .slice(0, 18)} · ${day}`
  const rows = data.series.flatMap((s, i) =>
    s.points.map((p) => ({
      c1: `S${i + 1}-${p.date}`,
      c2: annual ? `${p.date}-12-31` : p.date,
      c3: `S${i + 1}`,
      c4: p.value,
    })),
  )
  const columns = ["观测编号", "日期", "序列编号", "观测值"]
  const hash = fingerprint({ name, columns, rows: rows.map((r) => Object.values(r)) })
  const unit = q.unit
  const description =
    `${q.label}，${q.indicator}。每个对象的每个有效期间一条观测，缺失不补零。${annual ? "日期按年度标签记为年末，并非实际披露日。" : ""}均值按观测等权计算。`.slice(
      0,
      300,
    )
  const metric: Metric = {
    id: "mean_value",
    label: "观测均值",
    aliases: ["平均观测值"],
    table: "data",
    field: "c4",
    agg: "avg",
    unit,
    description,
  }
  return {
    name,
    source: {
      headers: columns,
      watermark: hash,
      batches: [hash],
      refreshed: data.fetchedAt,
      quality: { input: rows.length, valid: rows.length, rejected: 0, empty: 0 },
    },
    tables: [
      {
        id: "data",
        label: "公开观测",
        key: "c1",
        fields: [
          { id: "c1", label: columns[0], type: "text" },
          { id: "c2", label: columns[1], type: "date" },
          { id: "c3", label: columns[2], type: "text" },
          { id: "c4", label: columns[3], type: "number" },
        ],
        rows,
      },
      {
        id: "series",
        label: "公开序列",
        key: "series_id",
        fields: [
          { id: "series_id", label: "序列键", type: "text" },
          { id: "subject", label: "对象", type: "text" },
          { id: "indicator", label: "公开指标", type: "text" },
          { id: "unit", label: "观测单位", type: "text" },
          { id: "origin", label: "查询来源", type: "text" },
          { id: "retrieval", label: "抓取时间", type: "text" },
          { id: "notes", label: "统计说明", type: "text" },
        ],
        rows: data.series.map((s, i) => ({
          series_id: `S${i + 1}`,
          subject: s.label,
          indicator: `${q.label} · ${q.indicator}`,
          unit,
          origin: data.sources.map((source) => `${source.name} ${source.url}`).join("\n"),
          retrieval: new Date(data.fetchedAt).toISOString(),
          notes: data.note ?? "",
        })),
      },
    ],
    relations: [{ from: "data", field: "c3", to: "series", key: "series_id" }],
    metrics: [
      metric,
      { ...metric, id: "peak_value", label: "观测峰值", aliases: ["观测最大值"], agg: "max" },
      { ...metric, id: "bottom_value", label: "观测谷值", aliases: ["观测最小值"], agg: "min" },
      {
        id: "row_count",
        label: "记录数",
        agg: "count",
        field: "c1",
        table: "data",
        unit: "条",
        description: "已发布且有值的观测条数。",
      },
    ],
  }
}
