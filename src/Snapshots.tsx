import { useEffect, useRef, useState } from "react"
import { Clock3, Database, FileUp, RefreshCw } from "lucide-react"
import type { ReactNode } from "react"
import type { ColumnInfo, RevisionPreview } from "../shared/revisions"
import { api, numeric } from "./client"
import { Modal } from "./Modal"
import { ModelDiff, RevisionHistory, useHistory, type RevisionProps } from "./ModelDiff"

export function Snapshots(
  p: RevisionProps & { writable: boolean; owner: boolean; uploader: (close: () => void) => ReactNode },
) {
  const [panel, open] = useState<"file" | "history" | "postgres" | "refresh">()
  const records = useHistory(p.data, p.writable)
  const history = records.history
  const info = p.data.model.source
  const quality = info?.quality
  function close() {
    open(undefined)
    records.reload()
  }
  return (
    <section className="stack panel snapshot-panel">
      <div className="spread revision-controls">
        <h3>
          {p.data.model.name} · v{p.data.version}
        </h3>
        {p.writable && (
          <div className="row">
            {history?.postgres && p.owner && (
              <button className="btn" type="button" onClick={() => open("postgres")}>
                <Database />
                接入 PostgreSQL
              </button>
            )}
            <button className="btn" type="button" onClick={() => open("history")}>
              <Clock3 />
              版本记录{history?.proposals.length ? ` · ${history.proposals.length} 待审核` : ""}
            </button>
            {p.data.id !== "retail" && !info?.postgres && (
              <button className="btn primary" type="button" onClick={() => open("file")}>
                <FileUp />
                更新文件
              </button>
            )}
            {info?.postgres && history?.postgres && (
              <button className="btn primary" type="button" onClick={() => open("refresh")}>
                <RefreshCw />
                刷新快照
              </button>
            )}
          </div>
        )}
      </div>
      <div className="snapshot-info">
        <span>
          {info?.postgres ? `PostgreSQL · ${info.postgres}` : p.data.id === "retail" ? "示例数据" : "文件快照"}
        </span>
        {info && (
          <span>
            上次成功 <b>{new Date(info.refreshed).toLocaleString("zh-CN")}</b>
          </span>
        )}
        <span>
          引用指标 <b>{p.data.model.metrics.length} 项</b>
        </span>
        <span>
          关联维度 <b>{p.data.model.relations.length} 项</b>
        </span>
      </div>
      {info && quality && (
        <div className="snapshot-info">
          <span>
            批次 <code>{info.watermark.slice(0, 12)}</code>
          </span>
          <span>
            有效 <b>{numeric(quality.valid)} 行</b>
          </span>
          <span>
            拒绝 <b>{numeric(quality.rejected)} 行</b>
          </span>
          <span>
            空值 <b>{numeric(quality.empty)} 个</b>
          </span>
        </div>
      )}
      {history?.failure && (
        <p className="error">
          上次更新未提交 · {new Date(history.failure.time).toLocaleString("zh-CN")} · {history.failure.message}
        </p>
      )}
      {records.error && (
        <p className="error" role="alert">
          {records.error}
        </p>
      )}
      {panel === "history" && (
        <Modal wide title="数据与口径" close={close}>
          <RevisionHistory
            {...p}
            onSaved={(d) => {
              open(undefined)
              p.onSaved(d)
            }}
          />
        </Modal>
      )}
      {panel === "file" && (
        <Modal wide title={`更新文件 · ${p.data.model.name}`} close={close}>
          {p.uploader(close)}
        </Modal>
      )}
      {(panel === "postgres" || panel === "refresh") && (
        <Modal wide title={panel === "refresh" ? "刷新 PostgreSQL 快照" : "接入 PostgreSQL"} close={close}>
          <Postgres {...p} refresh={panel === "refresh"} close={close} />
        </Modal>
      )}
    </section>
  )
}

function Postgres(p: RevisionProps & { refresh: boolean; close: () => void }) {
  const [tables, setTables] = useState<string[]>()
  const [table, select] = useState(p.refresh ? (p.data.model.source?.postgres ?? "") : "")
  const [columns, describe] = useState<ColumnInfo[]>()
  const [preview, stage] = useState<RevisionPreview>()
  const [busy, wait] = useState(false)
  const [error, report] = useState("")
  const running = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const body = { id: p.data.id, version: p.data.version, table }
    report("")
    if (table) {
      api<ColumnInfo[]>("revisions/describe", body, controller.signal)
        .then(describe)
        .catch((e: Error) => {
          if (!controller.signal.aborted) report(e.message)
        })
    } else {
      api<string[]>("revisions/tables", body, controller.signal)
        .then(setTables)
        .catch((e: Error) => {
          if (!controller.signal.aborted) report(e.message)
        })
    }
    return () => {
      controller.abort()
      running.current?.abort()
    }
  }, [p.data.id, p.data.version, table])
  async function submit() {
    const controller = new AbortController()
    running.current = controller
    wait(true)
    report("")
    const body = { id: p.data.id, version: p.data.version, table }
    try {
      if (p.refresh) {
        stage(await api<RevisionPreview>("revisions/refresh", body, controller.signal))
        return
      }
      const data = await api<RevisionProps["data"]>("revisions/postgres", body, controller.signal)
      p.onSaved(data)
    } catch (e) {
      report(controller.signal.aborted ? "已请求取消。" : e instanceof Error ? e.message : "读取失败。")
    } finally {
      wait(false)
    }
  }
  if (preview)
    return <ModelDiff {...p} preview={preview} back={() => stage(undefined)} done={p.close} onSaved={p.onSaved} />
  return (
    <div className="stack">
      <p className="hint">
        只读取管理员授权的业务表。确认后将整表复制到当前空间，最多 5 万行、100 列。请先确认所有字段均可共享。
      </p>
      {p.refresh ? (
        <b>{table}</b>
      ) : (
        <label>
          业务表
          <select
            disabled={busy}
            value={table}
            onChange={(event) => {
              select(event.target.value)
              describe(undefined)
            }}
          >
            <option value="">{tables?.length === 0 ? "没有可读的表" : "选择业务表"}</option>
            {tables?.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
      )}
      {columns && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>列名</th>
                <th>数据库类型</th>
              </tr>
            </thead>
            <tbody>
              {columns.map((f) => (
                <tr key={f.name}>
                  <td>{f.name}</td>
                  <td>{f.type}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {busy ? (
        <button className="btn" type="button" onClick={() => running.current?.abort()}>
          取消读取
        </button>
      ) : (
        <button className="btn primary" type="button" disabled={!columns} onClick={() => void submit()}>
          {p.refresh ? "检查更新" : "确认导入"}
        </button>
      )}
    </div>
  )
}
