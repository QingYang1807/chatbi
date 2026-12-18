import { useEffect, useRef, useState } from "react"
import { ArrowRight, CheckCircle2, CornerDownRight, Search, Table2 } from "lucide-react"
import type { Dataset } from "../shared/app"
import type { DependencyProof, OntologyEvidence, ProofPath } from "../shared/ontology"
import { api, ApiError, numeric } from "./client"
import "./ontology-evidence.css"

export function Evidence({ evidence }: { evidence?: OntologyEvidence }) {
  if (!evidence) return null
  return (
    <section className="semantic-proof" aria-label={evidence.title}>
      <p className="proof-summary">{evidence.summary}</p>
      {evidence.dependency && <Pair proof={evidence.dependency} />}
      {evidence.hierarchy && (
        <div className="proof-chain">
          {evidence.hierarchy.steps.map((step, index) => (
            <Pair key={step.audit?.sourceRef} proof={step} label={`第 ${index + 1} 段`} />
          ))}
          <Pair proof={evidence.hierarchy.endpoints} label="首尾复核" />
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

function Pair({ proof, label }: { proof: DependencyProof; label?: string }) {
  const audit = proof.audit
  const status = { supported: "唯一对应", conflict: "存在冲突", incomplete: "证据不足" }
  return (
    <section className="proof-metric">
      <div className="proof-top">
        <b>
          {label && <small>{label}　</small>}
          {proof.source} → {proof.target}
        </b>
        <strong className={`proof-result ${proof.status}`}>{status[proof.status]}</strong>
      </div>
      <div className="proof-counts">
        <span>{proof.scope} · 当前快照</span>
        <span>配对 {numeric(proof.matched)} 行</span>
        <span>缺失 {numeric(proof.empty)} 行</span>
        <span>来源值 {numeric(proof.distinct)} 个</span>
        <span>冲突 {numeric(proof.conflicts)} 个</span>
      </div>
      {audit && (
        <>
          {proof.matched > 0 && (
            <p className="proof-note">
              反向检查 · 在配对记录中，{numeric(audit.reverseDistinct)} 个「{proof.target}」值中，有{" "}
              {numeric(audit.reverseConflicts)} 个对应多个「{proof.source}」值。
            </p>
          )}
          {proof.matched > 0 && proof.distinct === proof.matched && (
            <p className="proof-note">已配对的来源值均只出现一次，尚无重复记录可供复核。</p>
          )}
          {proof.empty > 0 && (
            <p className="proof-note">
              仅缺来源 {numeric(audit.missingSource)} 行，仅缺目标 {numeric(audit.missingTarget)} 行，两者均缺{" "}
              {numeric(audit.missingBoth)} 行。
            </p>
          )}
          {audit.examples.length > 0 && (
            <details className="proof-witness">
              <summary>查看反例 · 冲突涉及 {numeric(audit.conflictRows)} 行</summary>
              <p>
                下列每组的「{proof.source}」相同，「{proof.target}」不同。行号从「{proof.scope}」可见快照的第 1
                行起算，只列出前 {audit.examples.length} 组。
              </p>
              {audit.examples.map((item) => (
                <div key={item.first} className="proof-top">
                  <b>
                    第 {numeric(item.first)} 行和第 {numeric(item.second)} 行
                  </b>
                  <span>同一来源值共配对 {numeric(item.rows)} 行</span>
                </div>
              ))}
              <code>
                {audit.sourceRef} → {audit.targetRef}
              </code>
            </details>
          )}
        </>
      )}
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
  const retail =
    root?.id === "orders" &&
    root.fields.some((f) => f.id === "customer_id") &&
    model.tables.some(
      (t) => t.id === "customers" && ["city", "region"].every((id) => t.fields.some((f) => f.id === id)),
    )
  return [
    ...(field ? [`为什么${first.label}可以按${field.label}分析？`] : []),
    `${first.label}怎么算？`,
    `${first.label}能按哪些维度分析？`,
    ...(pair ? ["城市能唯一确定地区吗？", "地区能唯一确定城市吗？"] : []),
    ...(retail && pair ? ["以订单为粒度，检查层级：买家编号 → 城市 → 地区"] : []),
    "有哪些指标？",
  ]
}

export function Reasoning({ data, initial }: { data: Dataset; initial?: string }) {
  const choices = examples(data)
  const [question, write] = useState(initial ?? choices[0])
  const [issued, submit] = useState({ question: initial ?? choices[0], reveal: false })
  const [evidence, show] = useState<OntologyEvidence>()
  const [error, report] = useState<Error>()
  const [busy, wait] = useState(true)
  const result = useRef<HTMLElement>(null)
  function ask(text: string) {
    if (!text.trim()) return
    write(text)
    submit({ question: text.trim(), reveal: true })
  }
  useEffect(() => {
    const controller = new AbortController()
    wait(true)
    show(undefined)
    report(undefined)
    api<OntologyEvidence>(
      "ontology/reason",
      { id: data.id, version: data.version, question: issued.question },
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) show(value)
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) report(e)
      })
      .finally(() => {
        if (!controller.signal.aborted) wait(false)
      })
    return () => controller.abort()
  }, [data.id, data.version, issued])
  useEffect(() => {
    if (issued.reveal && evidence && !busy) result.current?.scrollIntoView({ block: "nearest" })
  }, [issued.reveal, evidence, busy])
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
      <section className="panel stack" aria-live="polite" ref={result}>
        {error ? (
          <>
            <p className="error" role="alert">
              {error.message}
            </p>
            {error instanceof ApiError && (
              <div className="proof-examples">
                {error.choices.map((choice) => (
                  <button type="button" key={choice} onClick={() => ask(choice)}>
                    {choice}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : busy ? (
          <p className="hint">正在核对口径、键值和关联路径…</p>
        ) : (
          <>
            <div className="proof-top">
              <h3>{evidence?.hierarchy || evidence?.dependency ? evidence.title : issued.question}</h3>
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
  const options = tables.map((t) => ({
    id: t.id,
    label: tables.filter((item) => item.label === t.label).length === 1 ? t.label : t.id,
  }))
  if (fields.length < 2) return null
  const origin = options.find((o) => o.id === from) ?? options[0]
  const destinations = options.filter((o) => o.id !== origin.id)
  const destination = destinations.find((o) => o.id === to) ?? destinations[0]
  return (
    <div className={`proof-choose${fieldMode ? " proof-field-mode" : ""}`}>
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
      {fieldMode || !destination ? (
        <FieldSelector fields={fields} tables={options} ask={ask} busy={busy} />
      ) : (
        <>
          <select aria-label="起点实体" value={origin.id} onChange={(e) => source(e.target.value)}>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          <ArrowRight size={15} />
          <select aria-label="终点实体" value={destination.id} onChange={(e) => target(e.target.value)}>
            {destinations.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => ask(`从${origin.label}到${destination.label}如何关联？`)}
          >
            验证路径
          </button>
        </>
      )}
    </div>
  )
}

type Choice = { id: string; label: string }
function FieldSelector({
  fields,
  tables,
  busy,
  ask,
}: {
  fields: Choice[]
  tables: Choice[]
  busy: boolean
  ask: (question: string) => void
}) {
  const [grain, setGrain] = useState("")
  const [levels, choose] = useState(() => fields.slice(0, 2).map((f) => f.id))
  const next = fields.find((f) => !levels.includes(f.id))
  const scope = grain ? `以${grain}为粒度，` : ""
  const question = `${scope}检查层级：${levels.join(" → ")}`
  const valid = new Set(levels).size === levels.length
  return (
    <>
      {tables.length > 1 && (
        <select aria-label="检查粒度" value={grain} onChange={(e) => setGrain(e.target.value)}>
          <option value="">自动选择最近的公共来源</option>
          {tables.map((t) => (
            <option key={t.id} value={t.id}>
              按{t.label}逐行检查
            </option>
          ))}
        </select>
      )}
      <div className="proof-levels">
        {levels.map((id, index) => {
          const title = levels.length > 2 ? `第 ${index + 1} 级` : index ? "待验证字段" : "已知字段"
          return (
            <label key={title}>
              {title}
              <select aria-label={title} value={id} onChange={(e) => choose(levels.with(index, e.target.value))}>
                {fields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
          )
        })}
      </div>
      <div className="proof-level-actions">
        {next && levels.length < 5 && (
          <button type="button" className="btn" onClick={() => choose([...levels, next.id])}>
            添加层级
          </button>
        )}
        {levels.length > 2 && (
          <button type="button" className="btn" onClick={() => choose(levels.slice(0, -1))}>
            移除末级
          </button>
        )}
        <button type="button" className="btn primary" disabled={busy || !valid} onClick={() => ask(question)}>
          {levels.length > 2 ? "检查层级" : "检查依赖"}
        </button>
      </div>
      <p className={valid ? "hint" : "error"}>
        {valid ? "按从细到粗的顺序选择 2 至 5 个字段，逐段检查能否唯一归并。" : "请选择不同的字段。"}
      </p>
    </>
  )
}
