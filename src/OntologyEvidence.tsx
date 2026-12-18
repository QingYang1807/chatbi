import { useEffect, useState } from "react"
import { ArrowRight, CheckCircle2, CornerDownRight, Search, Table2 } from "lucide-react"
import type { Dataset } from "../shared/app"
import type { OntologyEvidence, ProofPath } from "../shared/ontology"
import { api, numeric } from "./client"
import "./ontology-evidence.css"

export function Evidence({ evidence }: { evidence?: OntologyEvidence }) {
  if (!evidence) return null
  return (
    <section className="semantic-proof" aria-label={evidence.title}>
      <p className="proof-summary">{evidence.summary}</p>
      {evidence.dependency && (
        <div className="proof-metric">
          <div className="proof-top">
            <b>
              {evidence.dependency.source} → {evidence.dependency.target}
            </b>
            <span>{evidence.dependency.scope} · 当前快照</span>
          </div>
          <div className="proof-counts">
            <span>配对 {numeric(evidence.dependency.matched)} 行</span>
            <span>缺失 {numeric(evidence.dependency.empty)} 行</span>
            <span>来源值 {numeric(evidence.dependency.distinct)} 个</span>
            <span>冲突 {numeric(evidence.dependency.conflicts)} 个</span>
          </div>
        </div>
      )}
      {evidence.paths.map((path, i) => (
        <Trail key={path.from + path.to + String(i)} path={path} />
      ))}
      {evidence.metrics.map((m) => (
        <div className="proof-metric" key={m.id}>
          <div className="proof-top">
            <b>
              {m.label}
              {m.unit && ` · ${m.unit}`}
            </b>
            <span>{m.origin}</span>
          </div>
          <code>{m.formula}</code>
          {evidence.kind === "analysis" || evidence.metrics.length > 1 ? <p>{m.rule}</p> : null}
          {m.description && <p>{m.description}</p>}
          {!!m.aliases.length && <small>别名　{m.aliases.join("、")}</small>}
        </div>
      ))}
      {evidence.notes.map((note) => (
        <p key={note} className="proof-note">
          {note}
        </p>
      ))}
    </section>
  )
}

function Trail({ path }: { path: ProofPath }) {
  return (
    <section className="proof-trail">
      <div className="proof-top">
        <span className="proof-entity">
          <Table2 size={15} />
          {path.from}
        </span>
        {path.links.length ? <span>{path.links.length} 步关联</span> : <span>同表</span>}
      </div>
      {path.links.map((link) => (
        <div className="proof-edge" key={link.target}>
          <div className="proof-guide" aria-hidden="true">
            <CornerDownRight size={17} />
          </div>
          <div className="proof-hop">
            <div className="proof-column">
              <span>
                {link.from} · {link.field}
              </span>
              <ArrowRight size={14} />
              <b>
                {link.to} · {link.key}
              </b>
            </div>
            <code>
              {link.source} = {link.target}
            </code>
            <div className="proof-counts">
              <span className="proof-ok">
                <CheckCircle2 size={14} />
                多对一
              </span>
              <span>匹配 {numeric(link.matched)} 行</span>
              <span>空外键 {numeric(link.empty)} 行</span>
              <span>唯一主键 {numeric(link.unique)} 个</span>
            </div>
          </div>
        </div>
      ))}
      {!!path.fields.length && (
        <div className="proof-fields">
          {path.fields.map((f) => (
            <span key={f.ref + f.usage} title={f.ref}>
              {f.usage} · {f.label}
            </span>
          ))}
        </div>
      )}
    </section>
  )
}

function examples(data: Dataset) {
  const model = data.model
  const first = model.metrics[0]
  if (!first) return ["有哪些实体？"]
  const root = model.tables.find((t) => t.id === first.table)
  const linked = model.tables.find(
    (t) => t.id !== root?.id && model.relations.some((r) => r.to === t.id && r.from === root?.id),
  )
  const field = linked?.fields.find((f) => f.type === "text" && f.id !== linked.key)
  const pair = model.tables.some(
    (t) => t.fields.some((f) => f.label === "城市") && t.fields.some((f) => f.label === "地区"),
  )
  return [
    ...(field ? [`为什么${first.label}可以按${field.label}分析？`] : []),
    `${first.label}怎么算？`,
    `${first.label}能按哪些维度分析？`,
    ...(pair ? ["城市能唯一确定地区吗？", "地区能唯一确定城市吗？"] : []),
    "有哪些指标？",
  ]
}

export function Reasoning({ data, initial }: { data: Dataset; initial?: string }) {
  const choices = examples(data)
  const [question, write] = useState(initial ?? choices[0])
  const [issued, submit] = useState({ question: initial ?? choices[0] })
  const [evidence, show] = useState<OntologyEvidence>()
  const [error, report] = useState("")
  const [busy, wait] = useState(true)
  function ask(text: string) {
    if (!text.trim()) return
    write(text)
    submit({ question: text.trim() })
  }
  useEffect(() => {
    const controller = new AbortController()
    wait(true)
    show(undefined)
    report("")
    api<OntologyEvidence>(
      "ontology/reason",
      { id: data.id, version: data.version, question: issued.question },
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) show(value)
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) report(e.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) wait(false)
      })
    return () => controller.abort()
  }, [data.id, data.version, issued])
  return (
    <div className="proof-explorer stack">
      <section className="panel stack">
        <h3>询问业务口径与关系</h3>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            ask(question)
          }}
          className="proof-search"
        >
          <input
            aria-label="本体问题"
            placeholder="例如，销售额如何计算？"
            value={question}
            maxLength={240}
            onChange={(e) => write(e.target.value)}
          />
          <button type="submit" disabled={busy || !question.trim()} className="btn primary">
            <Search size={16} />
            查看依据
          </button>
        </form>
        <div className="proof-examples">
          {choices.map((text) => (
            <button type="button" onClick={() => ask(text)} key={text}>
              {text}
            </button>
          ))}
        </div>
        <ProofSelector data={data} busy={busy} ask={ask} />
      </section>
      <section className="panel stack" aria-live="polite">
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : busy ? (
          <p className="hint">正在核对口径、键值和关联路径…</p>
        ) : (
          <>
            <div className="proof-top">
              <h3>{issued.question}</h3>
              <span>当前可见范围 · v{data.version}</span>
            </div>
            <Evidence evidence={evidence} />
          </>
        )}
      </section>
    </div>
  )
}

function ProofSelector({ data, busy, ask }: { data: Dataset; busy: boolean; ask: (question: string) => void }) {
  const tables = data.model.tables
  const [fieldMode, change] = useState(tables.length < 2)
  const [from, source] = useState("")
  const [to, target] = useState("")
  const fields = tables.flatMap((t) =>
    t.fields.map((f) => ({ id: `${t.id}.${f.id}`, label: `${t.label} · ${f.label}` })),
  )
  const options = fieldMode
    ? fields
    : tables.map((t) => ({
        id: t.id,
        label: tables.filter((item) => item.label === t.label).length === 1 ? t.label : t.id,
      }))
  if (options.length < 2) return null
  const origin = options.find((o) => o.id === from) ?? options[0]
  const destinations = options.filter((o) => o.id !== origin.id)
  const destination = destinations.find((o) => o.id === to) ?? destinations[0]
  const question = fieldMode
    ? `${origin.id} 能唯一确定 ${destination.id} 吗？`
    : `从${origin.label}到${destination.label}如何关联？`
  return (
    <div className="proof-choose">
      {tables.length > 1 ? (
        <select
          aria-label="检查方式"
          value={fieldMode ? "field" : "entity"}
          onChange={(e) => change(e.target.value === "field")}
          className="proof-kind"
        >
          <option value="entity">实体路径</option>
          <option value="field">字段依赖</option>
        </select>
      ) : (
        <span className="proof-kind">字段依赖</span>
      )}
      <select
        aria-label={fieldMode ? "已知字段" : "起点实体"}
        value={origin.id}
        onChange={(e) => source(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <ArrowRight size={15} />
      <select
        aria-label={fieldMode ? "待验证字段" : "终点实体"}
        value={destination.id}
        onChange={(e) => target(e.target.value)}
      >
        {destinations.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <button type="button" className="btn" disabled={busy} onClick={() => ask(question)}>
        {fieldMode ? "检查依赖" : "验证路径"}
      </button>
    </div>
  )
}
