import { useCallback, useEffect, useState } from "react"
import { Check, HistoryIcon, RotateCcw } from "lucide-react"
import type { Dataset } from "../shared/app"
import type { History, RevisionPreview } from "../shared/revisions"
import { api, numeric } from "./client"
import { Modal } from "./Modal"
import "./revisions.css"

export type RevisionProps = {
  data: Dataset
  onSaved: (dataset: Dataset) => void
  notify: (message: string) => void
}
export function useHistory(data: Dataset, enabled = true) {
  const [history, setHistory] = useState<History>()
  const [error, setError] = useState("")
  const reload = useCallback(() => {
    if (!enabled) return
    const controller = new AbortController()
    setError("")
    api<History>("revisions/history", { id: data.id, version: data.version }, controller.signal)
      .then(setHistory)
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [data.id, data.version, enabled])
  useEffect(reload, [reload])
  return { history, error, reload }
}

export function ModelDiff(
  p: RevisionProps & { preview: RevisionPreview; back: () => void; review?: boolean; done: () => void },
) {
  const [error, report] = useState("")
  const [busy, wait] = useState(false)
  const preview = p.preview
  const propose = preview.approval && !p.review
  async function commit(action: "publish" | "propose" | "reject") {
    wait(true)
    report("")
    const input = { id: p.data.id, version: preview.version, previewId: preview.id }
    try {
      if (action === "publish") {
        const updated = await api<Dataset>("revisions/publish", input)
        p.onSaved(updated)
        return
      }
      await api(`revisions/${action}`, input)
      p.notify(action === "propose" ? "已提交审核，可在版本记录中查看。" : "已驳回提案，当前版本未变更。")
      p.done()
    } catch (error) {
      report(error instanceof Error ? error.message : "提交失败。")
    } finally {
      wait(false)
    }
  }
  return (
    <section className="revision-diff stack">
      <div className="spread">
        <b className="row">
          <Check size={17} />
          校验通过 · {preview.name}
        </b>
        <span className="hint">
          v{preview.version} → v{preview.version + 1}
        </span>
      </div>
      <div className="revision-note">
        {preview.summary.map((row) => (
          <div key={row}>{row}</div>
        ))}
      </div>
      {preview.quality && preview.action.startsWith("snapshot.") && (
        <p className="hint">
          本批 {numeric(preview.quality.input)} 行 · 拒绝 {numeric(preview.quality.rejected)} 行 · 空值{" "}
          {numeric(preview.quality.empty)} 个
        </p>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>全表试算</th>
              <th>当前版本</th>
              <th>新版本</th>
            </tr>
          </thead>
          <tbody>
            {preview.trials.map((t) => (
              <tr key={t.label}>
                <td>{t.label}</td>
                <td>{t.before === undefined ? "—" : numeric(t.before, 6) + (t.previousUnit ?? t.unit)}</td>
                <td>{t.after === undefined ? "—" : numeric(t.after, 6) + t.unit}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">
        最多试算 6 个指标。缺失或无法计算的值显示为「—」。历史问答和已固定卡片保留原快照。
        {preview.affected.length > 0
          ? `关联看板卡片 ${preview.affected.length} 张，请核对是否需要刷新。${preview.affected.join("、")}`
          : "当前没有关联的看板卡片。"}
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="spread revision-controls">
        <button type="button" className="btn" disabled={busy} onClick={p.back}>
          返回
        </button>
        <div className="row">
          {p.review && (
            <button type="button" className="btn danger" disabled={busy} onClick={() => void commit("reject")}>
              驳回
            </button>
          )}
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void commit(propose ? "propose" : "publish")}
          >
            {busy ? "提交中…" : propose ? "提交审核" : `确认发布 v${preview.version + 1}`}
          </button>
        </div>
      </div>
    </section>
  )
}

const actions: Record<string, string> = {
  seed: "示例数据",
  migrate: "历史数据",
  "metric.publish": "指标口径",
  "model.publish": "语义模型",
  "model.link": "关联维表",
  "model.restore": "恢复快照",
  "dataset.import": "首次导入",
  "snapshot.replace": "全量替换",
  "snapshot.append": "追加行",
  "snapshot.upsert": "按主键合并",
  "snapshot.postgres": "PostgreSQL 快照",
}

export function RevisionHistory(p: RevisionProps) {
  const records = useHistory(p.data)
  const history = records.history
  const [active, choose] = useState<{ preview: RevisionPreview; review?: boolean }>()
  const [error, report] = useState("")
  const [busy, wait] = useState(false)
  const [old, show] = useState<Dataset>()
  function select(action: "restore" | "read", from: number) {
    wait(true)
    report("")
    const input = { id: p.data.id, version: p.data.version, from }
    const work =
      action === "restore"
        ? api<RevisionPreview>("revisions/restore", input).then((preview) => choose({ preview }))
        : api<Dataset>("revisions/read", input).then(show)
    work.catch((e: Error) => report(e.message)).finally(() => wait(false))
  }
  if (!history) return <p className={records.error ? "error" : "hint"}>{records.error || "读取版本记录…"}</p>
  return (
    <div className="stack revision-history">
      <div className="spread">
        <h3 className="row">
          <HistoryIcon size={17} />
          版本记录
        </h3>
        <button type="button" className="btn" onClick={() => records.reload()}>
          刷新记录
        </button>
      </div>
      <p className="hint">每次发布都保存当时的口径、明细数据和更新水位。恢复旧版本会创建新版本。</p>
      {history.proposals.map((item) => (
        <section className="panel stack" key={item.id}>
          <div className="spread">
            <b>待审核 · {item.author}</b>
            {history.canApprove && (
              <button
                className="btn primary"
                type="button"
                onClick={() => choose({ preview: item, review: true })}
              >
                查看提案
              </button>
            )}
          </div>
          <p className="hint">{item.summary.join("，")}</p>
        </section>
      ))}
      {(error || records.error) && (
        <p className="error" role="alert">
          {error || records.error}
        </p>
      )}
      {history.versions.map((item) => (
        <article className="panel stack" key={item.version}>
          <div className="spread revision-controls">
            <b>
              v{item.version} · {actions[item.action] ?? item.action}
              {item.version === p.data.version && <span className="revision-current">使用中</span>}
            </b>
            <div className="row">
              <button type="button" disabled={busy} className="btn" onClick={() => select("read", item.version)}>
                查看版本
              </button>
              {item.version !== p.data.version && (
                <button
                  type="button"
                  disabled={busy}
                  className="btn"
                  onClick={() => select("restore", item.version)}
                >
                  <RotateCcw size={14} />
                  预览恢复
                </button>
              )}
            </div>
          </div>
          <div className="hint">
            {item.time ? `${new Date(item.time).toLocaleString("zh-CN")} · ` : ""}
            {item.author} 提交{item.reviewer && ` · ${item.reviewer} 发布`} · Ossie {item.spec}
          </div>
          <div className="revision-note">
            {item.summary.map((change) => (
              <div key={change}>{change}</div>
            ))}
          </div>
        </article>
      ))}
      {active && (
        <Modal
          wide
          title={active.review ? `审核提案 · ${active.preview.author}` : "恢复前检查"}
          close={() => choose(undefined)}
        >
          <ModelDiff
            {...p}
            preview={active.preview}
            review={active.review}
            back={() => choose(undefined)}
            done={() => {
              choose(undefined)
              records.reload()
            }}
            onSaved={(dataset) => {
              choose(undefined)
              p.onSaved(dataset)
            }}
          />
        </Modal>
      )}
      {old && (
        <Modal wide title={`${old.model.name} · v${old.version}`} close={() => show(undefined)}>
          <div className="stack">
            {old.model.tables.map((t) => (
              <div className="stack" key={t.id}>
                <h3>
                  {t.label} · {numeric(old.counts[t.id])} 行
                </h3>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        {t.fields.map((f) => (
                          <th key={f.id}>{f.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {t.rows.slice(0, 5).map((row, index) => (
                        <tr key={t.id + String(index)}>
                          {t.fields.map((field) => (
                            <td key={field.id}>{row[field.id] ?? "—"}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            <p className="hint">每张表最多展示前 5 行</p>
            {old.model.metrics.map((m) => (
              <div key={m.id} className="spread">
                <b>{m.label}</b>
                <code>
                  {m.agg.toUpperCase()}({m.table}.{m.field}) {m.unit}
                </code>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  )
}
