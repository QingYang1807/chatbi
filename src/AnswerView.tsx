import { useState } from "react"
import {
  ArrowDownRight,
  ArrowUpRight,
  ChartColumn,
  ChartLine,
  ChartPie,
  Check,
  CodeXml,
  Copy,
  Download,
  Maximize2,
  PencilLine,
  Plus,
  Sparkles,
  Table2,
} from "lucide-react"
import type { Dataset, Entry } from "../shared/app"
import type { Answer } from "../shared/model"
import { compareName, exportCsv, measure, numeric } from "./client"
import { Modal } from "./Modal"
import { Plot } from "./Plot"
import { Donut } from "./Donut"

export function AnswerView(p: {
  item: Entry
  data: Dataset
  edit: () => void
  pin?: (chart: Answer["chart"]) => void
}) {
  const a = p.item.answer
  const [tab, setTab] = useState("chart")
  const [style, setStyle] = useState(a.chart)
  const [zoom, expand] = useState(false)
  const charts = [
    { id: "line", label: "折线图", icon: ChartLine },
    { id: "bar", label: "柱状图", icon: ChartColumn },
    { id: "pie", label: "环形图", icon: ChartPie },
  ] as const
  const tabs = [
    { value: "chart", label: "图表", icon: ChartColumn },
    { value: "table", label: "数据明细", icon: Table2 },
    { value: "sql", label: "查询依据", icon: CodeXml },
  ]
  const share = Boolean(
    a.plan.group &&
      !a.plan.limit &&
      ["sum", "count"].includes(a.metric.agg) &&
      a.total > 0 &&
      a.rows.every((r) => r.value >= 0),
  )
  const range = a.plan.start
    ? `${a.plan.start.replaceAll("-", ".")} – ${a.plan.end?.replaceAll("-", ".")}`
    : "全部日期"
  const best = a.rows.reduce((x, y) => (x.value >= y.value ? x : y))
  const delta = a.previous && a.previous > 0 ? (a.total / a.previous - 1) * 100 : undefined
  const previous = compareName(a)
  const description = (
    <>
      {a.plan.grain === "month" && a.rows.length === 12 && !a.plan.order ? "这 12 个月的" : ""}
      {a.plan.limit ? "全部匹配记录的" : ""}
      {a.metric.label}为 <strong>{measure(a.total, a.metric.unit)}</strong>
      {delta !== undefined ? (
        <>
          ，{a.plan.compare === "year" ? "同比" : "环比"}
          {delta === 0 ? "持平" : delta > 0 ? "增长" : "下降"}
          {delta !== 0 && <strong> {Math.abs(delta).toFixed(1)}%</strong>}
        </>
      ) : a.plan.compare && !a.warning && a.previous === undefined ? (
        "，对比期暂无数据"
      ) : (
        ""
      )}
      。
      {a.dimension && a.rows.length > 0 && a.plan.order !== "asc" && (
        <>
          <strong>{monthLabel(best.label)}</strong>
          {a.plan.grain ? " 达到峰值" : " 排名第一"}，为 <strong>{measure(best.value, a.metric.unit)}</strong>
          {share && `，占比 ${((best.value / a.total) * 100).toFixed(1)}%`}。
        </>
      )}
      {a.dimension && a.plan.order === "asc" && (
        <>
          {a.rows[0].label} 最低，为 {measure(a.rows[0].value, a.metric.unit)}。
        </>
      )}
    </>
  )
  const body = (
    <div className="analysis-card">
      <div className="card-head spread">
        <div className="view-tabs">
          {tabs.map((t) => (
            <button
              key={t.value}
              aria-pressed={tab === t.value}
              className={tab === t.value ? "selected" : ""}
              onClick={() => setTab(t.value)}
            >
              <t.icon />
              {t.label}
            </button>
          ))}
        </div>
        <div className="row tools">
          <button className="icon-btn" aria-label="导出 CSV" title="导出 CSV" onClick={() => exportCsv(a)}>
            <Download />
          </button>
          {!zoom && (
            <button
              className="icon-btn expand"
              aria-label="放大查看"
              title="放大查看"
              onClick={() => expand(true)}
            >
              <Maximize2 />
            </button>
          )}
          {p.pin && !zoom && (
            <>
              <i />
              <button className="pin" onClick={() => p.pin?.(style)}>
                <Plus />
                加入看板
              </button>
            </>
          )}
        </div>
      </div>
      {tab === "chart" && (
        <div className="chart-view">
          <div className="spread plot-head">
            <div className="plot-title">
              <h3>
                {a.metric.label}
                {a.plan.grain ? "趋势" : a.plan.group ? ` · 按${a.dimension}` : ""}
                {a.metric.unit && <span>（{a.metric.unit}）</span>}
              </h3>
              <span className="range">
                {range}
                {a.plan.filters.map((filter) => ` · ${filter.value ?? "空值"}`).join("")}
              </span>
            </div>
            {a.dimension && (
              <div className="switch-chart">
                {charts
                  .filter((c) => c.id !== "pie" || share)
                  .map((c) => (
                    <button
                      key={c.id}
                      aria-label={c.label}
                      title={c.label}
                      aria-pressed={c.id === style}
                      onClick={() => setStyle(c.id)}
                    >
                      <c.icon />
                    </button>
                  ))}
              </div>
            )}
          </div>
          {style === "number" ? (
            <div className="big-number">
              <b>
                {numeric(a.total)} <small>{a.metric.unit}</small>
              </b>
              {delta !== undefined && (
                <span className={delta >= 0 ? "success" : "error"}>
                  {delta >= 0 ? <ArrowUpRight /> : <ArrowDownRight />}
                  {previous} {numeric(a.previous ?? 0)} · {delta.toFixed(1)}%
                </span>
              )}
            </div>
          ) : style === "pie" ? (
            <Donut answer={a} />
          ) : (
            <>
              <div className="legend">
                <span>
                  <i />
                  {a.plan.compare ? "本期" : a.metric.label}
                </span>
                {a.previous !== undefined && (
                  <span>
                    <i className="dash" />
                    {previous}
                  </span>
                )}
              </div>
              <Plot key={style} answer={a} style={style} />
            </>
          )}
        </div>
      )}
      {tab === "table" && (
        <div className="table-wrap details">
          <table>
            <thead>
              <tr>
                <th>{a.dimension ?? "指标"}</th>
                <th>
                  {a.metric.label} {a.metric.unit}
                </th>
                {share && <th>占比</th>}
                {a.plan.compare && (
                  <>
                    <th>{previous}</th>
                    <th>变化率</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {a.rows.map((r) => (
                <tr key={r.label}>
                  <td>{r.label}</td>
                  <td>{numeric(r.value)}</td>
                  {share && <td>{((r.value / a.total) * 100).toFixed(2)}%</td>}
                  {a.plan.compare && (
                    <>
                      <td>{r.previous === undefined ? "—" : numeric(r.previous)}</td>
                      <td>
                        {r.previous && r.previous > 0 ? `${((r.value / r.previous - 1) * 100).toFixed(2)}%` : "—"}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {tab === "sql" && <Evidence entry={p.item} data={p.data} />}
    </div>
  )
  return (
    <article className="exchange">
      <div className="question">
        <h1>{p.item.question}</h1>
        <button className="icon-btn" title="编辑问题" aria-label="编辑问题" onClick={p.edit}>
          <PencilLine />
        </button>
      </div>
      <div className="response">
        <div className="intelligence">
          <Sparkles size={18} fill="currentColor" />
        </div>
        <div>
          <div className="row author">
            <b>ChatBI</b>
            <span className="checked">
              <Check />
              {a.source === "llm" ? "模型解析 · " : ""}语义查询完成
            </span>
          </div>
          <p className="insight">{description}</p>
          {a.warning && <p className="hint">{a.warning}</p>}
          {a.rewrite && <p className="hint">按「{a.rewrite}」计算，请核对筛选条件。</p>}
          {p.item.version !== p.data.version && (
            <p className="hint">
              保留 v{p.item.version} 的结果，当前口径已更新到 v{p.data.version}。
            </p>
          )}
        </div>
      </div>
      {body}
      {zoom && (
        <Modal wide title={a.title} close={() => expand(false)}>
          {body}
        </Modal>
      )}
    </article>
  )
}

function monthLabel(label: string) {
  return /^\d{4}-\d\d$/.test(label) ? `${label.slice(0, 4)} 年 ${Number(label.slice(5))} 月` : label
}
function Evidence({ entry, data }: { entry: Entry; data: Dataset }) {
  const a = entry.answer
  const [copy, setCopy] = useState("")
  const agg = { sum: "求和", avg: "平均值", count: "非空计数", distinct: "去重计数", min: "最小值", max: "最大值" }
  const params = JSON.stringify(a.params)
  return (
    <div className="evidence stack">
      <div>
        <h3>
          {a.metric.label} · {agg[a.metric.agg]}
        </h3>
        <p>{a.metric.description || `来自 ${a.metric.table}.${a.metric.field}`}</p>
        <p className="hint">
          {data.model.name} v{entry.version} · {a.metric.table}.{a.metric.field} ·{" "}
          {entry.created ? new Date(entry.created).toLocaleString("zh-CN") : ""}
        </p>
      </div>
      <div className="spread">
        <b>执行 SQL · SQLite</b>
        <button
          className="btn"
          onClick={() =>
            navigator.clipboard
              .writeText(`${a.sql}\n-- ${params}`)
              .then(() => setCopy("已复制"))
              .catch(() => setCopy("请手动复制"))
          }
        >
          <Copy />
          {copy || "复制"}
        </button>
      </div>
      <pre>{a.sql}</pre>
      <b>绑定参数</b>
      <code>{params}</code>
    </div>
  )
}
