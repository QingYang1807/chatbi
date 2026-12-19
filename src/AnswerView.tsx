import { Matrix } from "./Pivot"
import { PublicAnswer } from "./PublicAnswer"
import { DirectoryAnswer } from "./DirectoryAnswer"
import { Statistics } from "./Statistics"
import { Breakdown } from "./Breakdown"
import { lazy, type ReactNode, Suspense, useState } from "react"
import {
  ArrowDownRight,
  CornerUpLeft,
  ListFilter,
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
import type { Plan } from "../shared/model"
import { compareName, measure, numeric } from "./client"
import { Modal } from "./Modal"
import { Chart } from "./Chart"
import { labels, options, recommend, type Kind } from "../shared/visual"
import { Evidence } from "./OntologyEvidence"
import { Explore, MeasureStrip, displayedMeasure } from "./Explore"
import { Contribution } from "./Contribution"
import { fieldName } from "./ContextBar"
const Narrative = lazy(() => import("./Narrative"))

export function AnswerView(p: {
  item: Entry
  data: Dataset
  edit: () => void
  ask?: (question: string, plan?: Plan) => void
  restore?: () => void
  csv: () => void
  delta: string
  interpret?: () => void
  save?: ReactNode
  pin?: (chart: Kind) => void
}) {
  return (
    <article className="exchange">
      <div className="question">
        <h1>{p.item.question}</h1>
        <button className="icon-btn" title="编辑并另起分支" aria-label="编辑问题" onClick={p.edit}>
          <PencilLine />
        </button>
        {p.restore && (
          <button className="icon-btn" title="返回这一问" aria-label="返回这一问" onClick={p.restore}>
            <CornerUpLeft />
          </button>
        )}
      </div>
      {p.item.answer.publicData?.query.provider === "tradescope" ? (
        <>
          <DirectoryAnswer data={p.item.answer.publicData} summary={p.item.answer.summary} csv={p.csv} />
          {p.save}
        </>
      ) : p.item.answer.publicData ? (
        <PublicAnswer
          answer={p.item.answer}
          data={p.item.answer.publicData}
          ask={p.ask}
          csv={p.csv}
          interpret={p.interpret}
          save={p.save}
        >
          {p.item.answer.narrative && (
            <Suspense fallback={<p>正在排版回答…</p>}>
              <Narrative answer={p.item.answer} />
            </Suspense>
          )}
        </PublicAnswer>
      ) : (
        <WorkspaceAnswer {...p} />
      )}
    </article>
  )
}

function WorkspaceAnswer(p: Parameters<typeof AnswerView>[0]) {
  const original = p.item.answer
  const [chosen, choose] = useState(original.metric.id)
  const [point, inspect] = useState<string>()
  const a = displayedMeasure(original, chosen)
  function drill(label: string) {
    const field = a.plan.group
    if (!field || !p.ask) return
    expand(false)
    p.ask(`只看${label} · ${a.metric.label}`, {
      ...a.plan,
      metric: a.metric.id,
      measures: undefined,
      ratio: a.metric.id === "_margin" ? a.plan.ratio : undefined,
      filters: [...a.plan.filters.filter((f) => f.field !== field), { field, value: label }],
      group: undefined,
      limit: undefined,
      order: undefined,
      contribution: undefined,
      rankBy: undefined,
      direction: undefined,
      drivers: undefined,
    })
  }
  const [tab, setTab] = useState("chart")
  const choices = options(a)
  const [selected, setStyle] = useState<Kind>()
  const style = selected && choices.includes(selected) ? selected : recommend(a)
  const rankLabel = style === "rank" && a.ranking ? (a.ranking.by === "growth" ? "增长率" : "净变化") : ""
  const chartUnit = rankLabel === "增长率" ? "%" : a.metric.unit
  const plain = !!a.narrative && a.narrative.kind === "chat"
  const explanation = a.ontology?.kind === "explanation"
  const showData = !plain && !explanation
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
      !a.pivot &&
      !a.plan.limit &&
      !a.measures &&
      ["sum", "count"].includes(a.metric.agg) &&
      a.total > 0 &&
      a.rows.every((r) => r.value >= 0),
  )
  const range = a.plan.start
    ? `${a.plan.start.replaceAll("-", ".")} – ${a.plan.end?.replaceAll("-", ".")}`
    : "全部日期"
  const best = a.rows.length ? a.rows.reduce((x, y) => (x.value >= y.value ? x : y)) : undefined
  const ratio = a.metric.unit === "%"
  const delta =
    a.previous === undefined
      ? undefined
      : ratio
        ? a.total - a.previous
        : a.previous > 0
          ? (a.total / a.previous - 1) * 100
          : undefined
  const changeUnit = ratio ? " 个百分点" : "%"
  const previous = compareName(a)
  const subset = !!a.plan.limit && chosen !== original.metric.id
  const description = (
    <>
      {a.plan.grain === "month" && a.rows.length === 12 && !a.plan.order ? "这 12 个月的" : ""}
      {a.plan.limit ? "全部匹配记录的" : ""}
      {a.metric.label}为 <strong>{measure(a.total, a.metric.unit)}</strong>
      {delta !== undefined ? (
        <>
          ，{a.plan.compare === "year" ? "同比" : "环比"}
          {delta === 0 ? "持平" : delta > 0 ? "增长" : "下降"}
          {delta !== 0 && (
            <strong>
              {" "}
              {numeric(Math.abs(delta), 2)}
              {changeUnit}
            </strong>
          )}
          {!ratio && a.previous !== undefined && delta !== 0 && (
            <>
              （净变化 {numeric(a.total - a.previous)} {a.metric.unit}）
            </>
          )}
        </>
      ) : a.plan.compare && !a.warning && a.previous === undefined ? (
        "，对比期暂无数据"
      ) : (
        ""
      )}
      。{subset && "分组按首个指标的排名筛选。"}
      {!a.ranking && !subset && a.dimension && best && a.plan.order !== "asc" && (
        <>
          <strong>{monthLabel(best.label)}</strong>
          {a.plan.grain ? "达到峰值" : "排名第一"}，为 <strong>{measure(best.value, a.metric.unit)}</strong>
          {share && `，占比 ${((best.value / a.total) * 100).toFixed(1)}%`}。
        </>
      )}
      {!a.ranking && !subset && a.dimension && best && a.plan.order === "asc" && (
        <>
          {a.rows[0].label} 最低，为 {measure(a.rows[0].value, a.metric.unit)}。
        </>
      )}
    </>
  )
  const submit = p.ask
    ? (q: string, plan: Plan) => {
        expand(false)
        p.ask?.(q, plan)
      }
    : undefined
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
          <button className="icon-btn" aria-label="导出 CSV" title="导出 CSV" onClick={p.csv}>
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
          {p.pin && !zoom && chosen === original.metric.id && (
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
          <MeasureStrip
            answer={original}
            active={chosen}
            choose={(key) => {
              choose(key)
              inspect(undefined)
              setStyle(undefined)
            }}
          />
          <div className="spread plot-head">
            <div className="plot-title">
              <h3>
                {style === "combo" || style === "scatter"
                  ? a.measures
                      ?.slice(0, 2)
                      .map((m) => m.metric.label)
                      .join(" × ")
                  : a.metric.label}
                {rankLabel}
                {a.pivot
                  ? ` · ${a.pivot.row} × ${a.pivot.column}`
                  : a.plan.grain
                    ? "趋势"
                    : a.plan.group
                      ? ` · 按${a.dimension}`
                      : ""}
                {chartUnit && style !== "scatter" && style !== "combo" && <span>（{chartUnit}）</span>}
              </h3>
              <span className="range">
                {range}
                {a.plan.filters.map((filter) => ` · ${filter.value ?? "空值"}`).join("")}
              </span>
            </div>
            {choices.length > 1 && (
              <div className="switch-chart">
                {charts
                  .filter((c) => choices.includes(c.id))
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
                <select
                  aria-label="选择图表"
                  value={style}
                  onChange={(e) => {
                    setStyle(e.target.value as Kind)
                    inspect(undefined)
                  }}
                >
                  {choices.map((k) => (
                    <option value={k} key={k}>
                      {labels[k]}
                      {recommend({ ...a, visual: undefined }) === k ? " · 推荐" : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {a.pivot && style === "matrix" ? (
            <Matrix answer={a} submit={submit} />
          ) : !a.rows.length ? (
            <p className="hint">该指标在所选分组内没有记录。请查看联合分析表或切换指标。</p>
          ) : style === "number" ? (
            <div className="big-number">
              <b>
                {numeric(a.total)} <small>{a.metric.unit}</small>
              </b>
              {delta !== undefined && (
                <span className={delta >= 0 ? "success" : "error"}>
                  {delta >= 0 ? <ArrowUpRight /> : <ArrowDownRight />}
                  {previous} {numeric(a.previous ?? 0)} · {numeric(delta, 2)}
                  {changeUnit}
                </span>
              )}
            </div>
          ) : (
            <>
              {(style === "line" || style === "bar") && (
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
                  {p.ask && a.rows.length <= 60 && <span className="point-hint">点击图表继续分析</span>}
                </div>
              )}
              <Chart
                key={style + chosen}
                answer={a}
                kind={style}
                choose={p.ask && !a.pivot ? inspect : undefined}
              />
              {point && p.ask && (
                <Explore
                  label={point}
                  data={p.data}
                  answer={a}
                  close={() => inspect(undefined)}
                  submit={(q, plan) => {
                    expand(false)
                    inspect(undefined)
                    p.ask?.(q, plan)
                  }}
                />
              )}
            </>
          )}
        </div>
      )}
      {tab === "table" && a.pivot && <Matrix answer={a} submit={submit} details />}
      {tab === "table" && !a.pivot && (
        <div className="table-wrap details">
          <table>
            <thead>
              <tr>
                <th>{a.dimension ?? "指标"}</th>
                <th>
                  {a.metric.label} {a.metric.unit}
                </th>
                {a.ranking && <th>{a.ranking.by === "growth" ? "增长率" : "净变化"}</th>}
                {share && <th>占比</th>}
                {a.plan.compare && (
                  <>
                    <th>{previous}</th>
                    <th>{ratio ? "变化（百分点）" : "变化率"}</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {a.rows.map((r) => (
                <tr key={r.label}>
                  <td>
                    {a.plan.group && p.ask && r.label !== "（空值）" ? (
                      <button className="drill" title={`只看${r.label}`} onClick={() => drill(r.label)}>
                        {r.label}
                        <ListFilter />
                      </button>
                    ) : (
                      r.label
                    )}
                  </td>
                  <td>{numeric(r.value)}</td>
                  {a.ranking && (
                    <td>
                      {numeric(a.ranking.items.find((v) => v.label === r.label)?.score ?? 0)}
                      {a.ranking.by === "growth" ? "%" : a.metric.unit}
                    </td>
                  )}
                  {share && <td>{((r.value / a.total) * 100).toFixed(2)}%</td>}
                  {a.plan.compare && (
                    <>
                      <td>{r.previous === undefined ? "—" : numeric(r.previous)}</td>
                      <td>
                        {ratio && r.previous !== undefined
                          ? numeric(r.value - r.previous)
                          : r.previous && r.previous > 0
                            ? `${((r.value / r.previous - 1) * 100).toFixed(2)}%`
                            : "—"}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {tab === "sql" && <QueryEvidence entry={p.item} data={p.data} />}
    </div>
  )
  return (
    <>
      {p.delta && <p className="change-line">已调整 · {p.delta}</p>}
      <div className="response">
        <div className="intelligence">
          <Sparkles size={18} fill="currentColor" />
        </div>
        <div>
          <div className="row author">
            <b>ChatBI</b>
            <span className="checked">
              <Check />
              {plain
                ? "通用问答 · 未读取工作区"
                : explanation
                  ? "本体推理"
                  : a.narrative
                    ? "数据已计算 · 模型解读"
                    : a.source === "llm"
                      ? "模型解析 · 语义查询完成"
                      : "语义查询完成"}
            </span>
          </div>
          {(explanation || a.showDefinition) && <Evidence evidence={a.ontology} />}
          {showData && (
            <p className="insight">
              {a.drivers ? (
                <>
                  较{previous}，{a.metric.label}净变化{" "}
                  <strong>
                    {numeric(a.drivers.delta)} {a.metric.unit}
                  </strong>
                  。订单量贡献{" "}
                  <strong>
                    {numeric(a.drivers.orders.effect)} {a.metric.unit}
                  </strong>
                  ，客单价贡献{" "}
                  <strong>
                    {numeric(a.drivers.ticket.effect)} {a.metric.unit}
                  </strong>
                  。
                </>
              ) : a.ranking || a.pivot ? (
                a.summary
              ) : a.measures ? (
                description
              ) : a.contribution ? (
                <>
                  较{previous}，{a.metric.label}
                  {a.contribution.delta >= 0 ? "增加" : "减少"}{" "}
                  <strong>{measure(Math.abs(a.contribution.delta), a.metric.unit)}</strong>。
                  {a.contribution.rows[0] && !a.contribution.rows[0].other && (
                    <>
                      变化最大的是 <strong>{a.contribution.rows[0].label}</strong>，增减额为{" "}
                      {numeric(a.contribution.rows[0].delta)} {a.metric.unit}。
                    </>
                  )}
                </>
              ) : (
                description
              )}
            </p>
          )}
          {a.ranking && a.ranking.excluded > 0 && (
            <p className="hint">已跳过 {a.ranking.excluded} 个缺少可比值、基数不适用或方向不符的分组。</p>
          )}
          {a.narrative && (
            <Suspense fallback={<p>正在排版回答…</p>}>
              <Narrative answer={a} />
            </Suspense>
          )}
          {a.warning && <p className="hint">{a.warning}</p>}
          {a.rewrite && <p className="hint">按「{a.rewrite}」计算，请核对筛选条件。</p>}
          {p.item.version !== p.data.version && (
            <p className="hint">
              保留 v{p.item.version} 的结果，当前口径已更新到 v{p.data.version}。
            </p>
          )}
        </div>
      </div>
      {showData && body}
      {showData && <Statistics answer={a} />}
      <Breakdown answer={a} ask={p.ask} />
      {showData && <Contribution answer={original} onAsk={p.ask} />}
      {a.drivers && (
        <div className="drivers">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>驱动因素</th>
                  <th>{previous}</th>
                  <th>本期</th>
                  <th>贡献（{a.metric.unit}）</th>
                </tr>
              </thead>
              <tbody>
                {[a.drivers.orders, a.drivers.ticket].map((d, i) => (
                  <tr key={i ? "ticket" : "orders"}>
                    <td>{i ? "客单价" : "订单量"}</td>
                    <td>{numeric(d.previous)}</td>
                    <td>{numeric(d.current)}</td>
                    <td className={d.effect < 0 ? "error" : "success"}>
                      {d.effect > 0 ? "+" : ""}
                      {numeric(d.effect)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint">
            {a.drivers.notice} 核对差额 {numeric(a.drivers.difference)} {a.metric.unit}
          </p>
        </div>
      )}
      {showData && p.interpret && !a.narrative && (
        <button className="interpret" onClick={p.interpret}>
          <Sparkles />
          深度解读这份结果
        </button>
      )}
      {zoom && (
        <Modal wide title={a.title} close={() => expand(false)}>
          {body}
        </Modal>
      )}
    </>
  )
}

function monthLabel(label: string) {
  return /^\d{4}-\d\d$/.test(label) ? `${label.slice(0, 4)} 年 ${Number(label.slice(5))} 月` : label
}
function QueryEvidence({ entry, data }: { entry: Entry; data: Dataset }) {
  const a = entry.answer
  const [copy, setCopy] = useState("")
  const agg = { sum: "求和", avg: "平均值", count: "非空计数", distinct: "去重计数", min: "最小值", max: "最大值" }
  const params = JSON.stringify(a.params)
  return (
    <div className="evidence stack">
      <div>
        <h3>
          {a.metric.label} · {a.metric.id === "_margin" ? "汇总后相除" : agg[a.metric.agg]}
        </h3>
        {a.measures?.map((m) => (
          <p key={m.metric.id}>
            {m.metric.label} ·{" "}
            {m.metric.id === "_margin"
              ? "毛利润之和 ÷ 销售额之和 × 100%"
              : `${m.metric.agg}(${m.metric.table}.${m.metric.field})`}
          </p>
        ))}
        <p>{a.metric.description || `来自 ${a.metric.table}.${a.metric.field}`}</p>
        <p className="hint">
          {data.model.name} v{entry.version} · {a.metric.table}.{a.metric.field} ·{" "}
          {entry.created ? new Date(entry.created).toLocaleString("zh-CN") : ""}
        </p>
      </div>
      {entry.version === data.version && (
        <div className="lineage">
          <span>{data.model.tables.find((t) => t.id === a.metric.table)?.label}</span>
          <b>→</b>
          <span>
            {a.metric.id === "_margin"
              ? "毛利润 ÷ 销售额"
              : fieldName(data, `${a.metric.table}.${a.metric.field}`)}
          </span>
          <b>→</b>
          <span>{a.metric.label}</span>
          {a.plan.group && <span>按{fieldName(data, a.plan.group)}分组</span>}
          {a.plan.pivot && <span>按{fieldName(data, a.plan.pivot)}交叉</span>}
          {a.plan.filters.map((f) => (
            <span key={f.field}>
              {fieldName(data, f.field)} = {f.value ?? "空值"}
            </span>
          ))}
        </div>
      )}
      {a.usage && (
        <p className="hint">
          模型 {a.usage.model} · {a.usage.elapsedMs} ms · {a.usage.tokens} tokens · {a.usage.costSource}
        </p>
      )}
      <Evidence evidence={a.ontology} />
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
      <code className="sql-params">{params}</code>
    </div>
  )
}
