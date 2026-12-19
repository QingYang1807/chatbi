import { Database } from "lucide-react"
import { useState } from "react"
import type { Dataset, Entry } from "../shared/app"
import { api } from "./client"
import { Modal } from "./Modal"

export function PublicSave(p: { thread: string; entry: Entry; space: string; onSaved: (data: Dataset) => void }) {
  const [visible, show] = useState(false)
  const [busy, saving] = useState(false)
  const [error, report] = useState("")
  const data = p.entry.answer.publicData
  if (!data) return null
  const directory = data.query.provider === "tradescope"
  const count = directory ? data.sources.length : data.series.reduce((n, s) => n + s.points.length, 0)
  return (
    <>
      <button
        className="interpret"
        disabled={busy}
        onClick={() => {
          report("")
          show(true)
        }}
      >
        <Database />
        保存为数据源
      </button>
      {visible && (
        <Modal title="保存为数据源" close={() => show(false)}>
          <div className="stack">
            <div>
              <b>{p.entry.answer.title}</b>
              <p className="hint">
                {count} 条{directory ? "名录" : "原始观测"} · 抓取于{" "}
                {new Date(data.fetchedAt).toLocaleString("zh-CN")}
              </p>
            </div>
            <p>
              将全部{directory ? "名录" : "原始数据"}保存为固定快照。来源更新后，这份快照不会自动变化。 「{p.space}
              」内有相应权限的成员可以查看，请确认来源允许在此空间使用。
            </p>
            <p className="hint">
              {directory
                ? "保存后可问「按分类看记录数」或「按覆盖市场看记录数」。"
                : "保存后可问「按对象看观测均值」或「按日期看观测峰值」。缺失记录不会被填成零。"}
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => {
                saving(true)
                report("")
                api<Dataset>("public-save", { thread: p.thread, entry: p.entry.id })
                  .then(p.onSaved)
                  .catch((e: Error) => report(e.message))
                  .finally(() => saving(false))
              }}
            >
              {busy ? "正在保存…" : "保存并开始问数"}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
