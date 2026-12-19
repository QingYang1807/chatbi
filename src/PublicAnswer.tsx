import {
  ChartColumn,
  ChartLine,
  Check,
  Download,
  ExternalLink,
  Globe,
  Maximize2,
  RefreshCw,
  Sparkles,
  Table2,
  X,
} from "lucide-react"
import { type ReactNode, useMemo, useState } from "react"
import type { Answer } from "../shared/model"
import type { PublicResult } from "../shared/public"
import { Chart } from "./Chart"
import { publicTimeline } from "./client"
import { Modal } from "./Modal"

export function PublicAnswer(p: {
  answer: Answer
  data: PublicResult
  ask?: (question: string) => void
  interpret?: () => void
  csv: () => void
  children?: ReactNode
  save?: ReactNode
}) {
  const data = p.data
  const timeline = useMemo(() => publicTimeline(data), [data])
  const dates = timeline.dates
  const single = dates.length === 1 && data.series.length === 1
  const coverage = dates.length > 1 ? `${dates[0]} – ${dates.at(-1)}` : dates[0]
  const points = data.series.reduce((n, series) => n + series.points.length, 0)
  const observations = data.series.some((s) => s.points.length > 1)
  const [trend, plot] = useState(observations)
  const [indexed, normalize] = useState(false)
  const [focus, inspect] = useState("")
  const [zoom, expand] = useState(false)
  const [tab, select] = useState("chart")
  const retrieved = new Date(data.fetchedAt)
  const findings = data.insights.filter((text) => text !== p.answer.summary)
  // Keep the table, CSV, evidence and model input in their original units.
  const canNormalize =
    data.series.length > 1 &&
    !!data.query.unit &&
    !/[%‰点]/.test(data.query.unit) &&
    data.series.every(
      (s) =>
        s.points.length > 1 &&
        s.points[0].date === dates[0] &&
        s.points[0].value > 0 &&
        s.points.every((point) => point.value >= 0),
    )
  const display = useMemo(() => {
    if (!indexed) return p.answer
    return {
      ...p.answer,
      publicData: {
        ...data,
        query: { ...data.query, unit: `指数（${dates[0]} = 100）` },
        series: data.series.map((s) => ({
          label: s.label,
          points: s.points.map((point) => ({ date: point.date, value: (point.value / s.points[0].value) * 100 })),
        })),
      },
    }
  }, [data, dates, indexed, p.answer])
  const unit = tab === "chart" && indexed ? display.publicData?.query.unit : data.query.unit
  const body = (
    <div className="analysis-card public-answer">
      <div className="card-head spread">
        <div className="view-tabs">
          {[
            { key: "chart", label: single ? "指标" : "图表", icon: ChartColumn },
            { key: "table", label: "数据明细", icon: Table2 },
            { key: "sources", label: "数据来源", icon: Globe },
          ].map((t) => (
            <button
              key={t.key}
              className={tab === t.key ? "selected" : ""}
              aria-pressed={tab === t.key}
              onClick={() => select(t.key)}
            >
              <t.icon />
              {t.label}
            </button>
          ))}
        </div>
        <div className="row tools">
          {p.ask && !zoom && (
            <button
              className="public-refresh"
              onClick={() => p.ask?.("刷新数据")}
              aria-label="刷新数据"
              title="重新获取公开数据"
            >
              <RefreshCw />
              刷新
            </button>
          )}
          <button className="icon-btn" aria-label="导出 CSV" title="导出 CSV，含来源" onClick={p.csv}>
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
        </div>
      </div>
      <div className="chart-view">
        <div className="spread plot-head">
          <div className="plot-title">
            <h3>
              {data.query.label}
              {unit && !data.query.label.includes(unit) && <span> · {unit}</span>}
            </h3>
            <span className="range">
              {coverage} · {points} 条观测
              {timeline.gaps && " · 缺失值留空"}
            </span>
          </div>
          {tab === "chart" && observations && (
            <div className="public-options">
              {canNormalize && (
                <div className="switch-chart scale-switch">
                  <button aria-pressed={!indexed} onClick={() => normalize(false)}>
                    原值
                  </button>
                  <button
                    aria-pressed={indexed}
                    onClick={() => normalize(true)}
                    title="以各对象的首期数值为 100，对比相对变化"
                  >
                    指数
                  </button>
                </div>
              )}
              <div className="switch-chart">
                <button title="折线图" aria-label="折线图" aria-pressed={trend} onClick={() => plot(true)}>
                  <ChartLine />
                </button>
                <button title="柱状图" aria-label="柱状图" aria-pressed={!trend} onClick={() => plot(false)}>
                  <ChartColumn />
                </button>
              </div>
            </div>
          )}
        </div>
        {tab === "chart" &&
          (single ? (
            <div className="big-number">
              <b>
                {data.series[0].points[0].value.toLocaleString("zh-CN", { maximumSignificantDigits: 15 })}{" "}
                <small>{data.query.unit}</small>
              </b>
              <span>
                {data.series[0].label} · {coverage}
              </span>
            </div>
          ) : (
            <>
              <Chart answer={display} kind={trend ? "multiLine" : "grouped"} choose={inspect} />
              {indexed && <p className="hint public-note">指数 = 当期值 ÷ 首期值 × 100。明细与 CSV 保留原值。</p>}
              {focus && (
                <div className="public-point" role="status">
                  <div className="spread">
                    <b>
                      {focus} · 原值{data.query.unit && `（${data.query.unit}）`}
                    </b>
                    <button className="icon-btn" aria-label="关闭数值" onClick={() => inspect("")}>
                      <X />
                    </button>
                  </div>
                  {timeline.series.map((s) => (
                    <div className="spread" key={s.label}>
                      <span>{s.label}</span>
                      <strong>{s.values[dates.indexOf(focus)] ?? "—"}</strong>
                    </div>
                  ))}
                </div>
              )}
            </>
          ))}
        {tab === "table" && (
          <div className="table-wrap">
            <table aria-label={`${p.answer.title} · 原始观测`}>
              <thead>
                <tr>
                  <th scope="col">{data.query.provider === "filings" ? "财年" : "日期"}</th>
                  {timeline.series.map((s) => (
                    <th key={s.label} scope="col">
                      {s.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {dates.map((date, i) => (
                  <tr key={date}>
                    <td>{date}</td>
                    {timeline.series.map((s) => (
                      <td key={s.label}>{s.values[i] ?? "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tab === "sources" && (
          <div className="public-details">
            {data.sources.map((s) => (
              <div key={s.url}>
                <a href={s.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
                  {s.name}
                  <ExternalLink />
                </a>
                <p className="hint">{s.url}</p>
                {s.note && <p>{s.note}</p>}
              </div>
            ))}
            <p>
              指标代码 <code>{data.query.indicator}</code> ·{" "}
              {data.series
                .map((s) => `${s.label} ${s.points[0].date}–${s.points.at(-1)?.date}（${s.points.length} 条）`)
                .join(" · ")}
            </p>
            <p className="hint">
              抓取于 {retrieved.toISOString()}，按来源实际发布的日期对齐。下载的 CSV
              保留原始观测、来源链接及抓取时间。
            </p>
          </div>
        )}
        {data.note && <p className="hint public-note">{data.note}</p>}
      </div>
    </div>
  )
  return (
    <>
      <div className="response">
        <div className="intelligence">
          <Globe size={18} />
        </div>
        <div>
          <div className="row author">
            <b>ChatBI</b>
            <span className="checked">
              <Check />
              联网问数 · {p.answer.narrative ? "模型解读" : "公开数据"}
              {data.cached && " · 缓存"}
            </span>
          </div>
          {p.answer.narrative ? p.children : <p className="insight">{p.answer.summary}</p>}
          {p.answer.warning && <p className="hint">{p.answer.warning}</p>}
          <div className="public-attribution">
            {data.sources.map((s) => (
              <a
                key={s.url}
                href={s.url}
                title={s.url}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
              >
                <span>{s.name}</span>
                <ExternalLink />
              </a>
            ))}
            <time dateTime={retrieved.toISOString()}>
              抓取于 {retrieved.toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })}
            </time>
          </div>
        </div>
      </div>
      {body}
      <div className="row public-actions">
        {p.save}
        {p.interpret && !p.answer.narrative && (
          <button className="interpret" onClick={p.interpret} title="发送本次公开数据的计算结果给所选模型">
            <Sparkles />
            深度解读这份结果
          </button>
        )}
      </div>
      {!p.answer.narrative && !!findings.length && (
        <ul className="public-findings">
          {findings.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      {zoom && (
        <Modal wide title={p.answer.title} close={() => expand(false)}>
          {body}
        </Modal>
      )}
    </>
  )
}
