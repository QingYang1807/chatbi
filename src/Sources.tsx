import { useState } from "react"
import { ArrowRight, Check, Database, FileSpreadsheet, FileUp, Trash2 } from "lucide-react"
import type { Dataset, Workspace } from "../shared/app"
import type { Cell } from "../shared/model"
import { api, numeric } from "./client"
import { Modal } from "./Modal"

export function Sources(p: {
  data: Dataset
  workspace: Workspace
  owner: boolean
  choose: (key: string) => void
  ask: () => void
  remove: (key: string) => void
}) {
  const [remove, confirm] = useState("")
  const [selected, set] = useState("")
  const t = p.data.model.tables.find((t) => t.id === selected) ?? p.data.model.tables[0]
  return (
    <div className="stack">
      <div className="source-grid">
        {p.workspace.sources.map((s) => (
          <article className={`panel ${p.data.id === s.id ? "selected" : ""}`} key={s.id}>
            <div className="spread">
              <button
                className="row"
                onClick={() => {
                  set("")
                  p.choose(s.id)
                }}
              >
                <Database size={16} />
                <b>{s.name}</b>
                {s.id === "retail" && <small>示例</small>}
                {s.id === p.data.id && <Check />}
              </button>
              {p.owner && s.id !== "retail" && (
                <button className="icon-btn" aria-label={`删除${s.name}`} onClick={() => confirm(s.id)}>
                  <Trash2 />
                </button>
              )}
            </div>
            <p className="hint">
              {numeric(s.size)} 行 · v{s.version} ·{" "}
              {s.updated ? new Date(s.updated).toLocaleDateString() : "模拟数据"}
            </p>
          </article>
        ))}
      </div>
      <div className="spread">
        <h2>数据预览</h2>
        <button className="btn" onClick={p.ask}>
          开始问数 <ArrowRight />
        </button>
      </div>
      <div className="tabs">
        {p.data.model.tables.map((x) => (
          <button key={x.id} className={x.id === t.id ? "active" : ""} onClick={() => set(x.id)}>
            {x.label}
          </button>
        ))}
      </div>
      <p className="hint">
        共 {numeric(p.data.counts[t.id])} 行 · {t.fields.length} 列，显示前 {t.rows.length} 行
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {t.fields.map((f) => (
                <th key={f.id}>
                  {f.label} <span className="hint">{{ number: "数值", date: "日期", text: "文本" }[f.type]}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r, i) => (
              <tr key={String(i) + t.id}>
                {t.fields.map((f) => (
                  <td key={f.id}>{r[f.id] ?? "—"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {remove && (
        <Modal title="删除数据源" close={() => confirm("")}>
          <div className="stack">
            <p>
              将删除「{p.workspace.sources.find((s) => s.id === remove)?.name}
              」及所有成员的关联问答与看板卡片。已复制到其他数据源的维度快照会保留。
            </p>
            <button
              className="btn danger"
              onClick={() => {
                p.remove(remove)
                confirm("")
              }}
            >
              确认删除数据源及关联记录
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

type Sheet = { columns: string[]; rows: Cell[][]; preview: { id: string; row: Cell[] }[] }
export function ImportFile(p: { space: string; imported: (data: Dataset) => void }) {
  const [sheet, setSheet] = useState<Sheet>()
  const [name, setName] = useState("")
  const [error, report] = useState("")
  const [busy, wait] = useState(false)
  async function open(file: File) {
    if (file.size > 10 * 1024 * 1024) throw new Error("文件超过 10 MB，请拆分后再试。")
    if (!/\.(csv|xlsx|tsv)$/i.test(file.name)) throw new Error("请使用 CSV、TSV 或 XLSX 格式。")
    setName(file.name.replace(/\.[^.]+$/, "").slice(0, 80))
    const matrix = await parseFile(file)
    const columns = matrix[0]?.map((v) => String(v ?? "").trim())
    if (
      !columns?.length ||
      matrix.length < 2 ||
      columns.some((c) => !c) ||
      new Set(columns).size !== columns.length
    )
      throw new Error("第一行须为有效且不重复的列名，下方至少有一行数据。")
    if (columns.length > 100 || matrix.length > 50001) throw new Error("单次导入最多 5 万行、100 列。")
    if (matrix.some((r) => r.length !== columns.length)) throw new Error("存在与表头列数不一致的数据行。")
    setSheet({
      columns,
      rows: matrix.slice(1),
      preview: matrix.slice(1, 6).map((row) => ({ id: crypto.randomUUID(), row })),
    })
  }
  function run(job: Promise<unknown>) {
    wait(true)
    report("")
    job.catch((e) => report(e.message)).finally(() => wait(false))
  }
  return (
    <div className="stack">
      {!sheet ? (
        <label
          className="drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const f = e.dataTransfer.files[0]
            if (f && !busy) run(open(f))
          }}
        >
          <FileUp size={34} />
          <b>选择文件或拖放到这里</b>
          <span className="hint">CSV、TSV 或 XLSX 第一个工作表 · 最多 10 MB</span>
          <input
            aria-label="选择文件"
            type="file"
            accept=".csv,.tsv,.xlsx"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) run(open(f))
              e.target.value = ""
            }}
          />
        </label>
      ) : (
        <>
          <div className="spread">
            <span className="row">
              <FileSpreadsheet /> {numeric(sheet.rows.length)} 行 · {sheet.columns.length} 列
            </span>
            <button
              className="btn"
              onClick={() => {
                setSheet(undefined)
                report("")
              }}
            >
              重选文件
            </button>
          </div>
          <label>
            数据源名称
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {sheet.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sheet.preview.map((r) => (
                  <tr key={r.id}>
                    {sheet.columns.map((c, k) => (
                      <td key={c}>{r.row[k] ?? "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="hint">
        预览在浏览器中完成。确认后，数据将保存在服务器的「{p.space}」中，该空间成员均可访问。请先脱敏。日期建议使用
        YYYY-MM-DD，数值列默认求和，导入后可在业务本体中修改。
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {sheet && (
        <button
          className="btn primary"
          disabled={busy || !name.trim()}
          onClick={() =>
            run(api<Dataset>("import", { name, columns: sheet.columns, rows: sheet.rows }).then(p.imported))
          }
        >
          {busy ? "正在导入…" : "确认导入"}
        </button>
      )}
    </div>
  )
}
async function parseFile(file: File): Promise<Cell[][]> {
  if (file.name.toLowerCase().endsWith(".xlsx")) {
    const workbook = await import("read-excel-file")
    const rows = await workbook.default(file)
    return rows.map((r) =>
      r.map((v) =>
        v instanceof Date ? v.toISOString().slice(0, 10) : v == null || typeof v === "number" ? v : String(v),
      ),
    )
  }
  const Papa = await import("papaparse")
  const result = Papa.default.parse<string[]>(await file.text(), {
    skipEmptyLines: "greedy",
    delimiter: file.name.toLowerCase().endsWith(".tsv") ? "\t" : "",
  })
  if (result.errors.some((e) => e.type !== "Delimiter")) throw new Error("文件解析失败，请检查列分隔符和引号。")
  return result.data.map((r) => r.map((v) => v.trim() || null))
}
