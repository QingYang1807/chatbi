import { useCallback, useEffect, useMemo, useState } from "react"
import { ArrowRight, Check, Database, FileSpreadsheet, FileUp, Globe, Trash2 } from "lucide-react"
import type { Dataset, Workspace } from "../shared/app"
import type { Cell } from "../shared/model"
import { api, numeric } from "./client"
import { Modal } from "./Modal"
import { Snapshots } from "./Snapshots"
import { ModelDiff, type RevisionProps } from "./ModelDiff"
import type { Mode, RevisionPreview } from "../shared/revisions"
import { profileSheet } from "../shared/profile"

export function Sources(p: {
  data: Dataset
  workspace: Workspace
  owner: boolean
  writable: boolean
  onSaved: (d: Dataset) => void
  notify: (message: string) => void
  choose: (key: string) => void
  ask: () => void
  online?: () => void
  onPolicy: (enabled: boolean) => Promise<void>
  remove: (key: string) => void
}) {
  const [remove, confirm] = useState("")
  const [selected, set] = useState("")
  const [pending, updating] = useState(false)
  const t = p.data.model.tables.find((t) => t.id === selected) ?? p.data.model.tables[0]
  function saved(d: Dataset) {
    p.onSaved(d)
    p.notify(`已切换到 ${d.model.name} v${d.version}`)
  }
  return (
    <div className="stack">
      <div className="source-grid">
        {p.online && (
          <button className="panel source-online" onClick={p.online}>
            <span className="row">
              <Globe />
              <b>联网问数</b>
              <ArrowRight />
            </span>
            <span className="hint">直接提问，自动查找并分析公开数据</span>
          </button>
        )}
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
      {p.owner && p.workspace.canEnableSearch && (
        <section className="panel spread public-policy">
          <div>
            <b>空间联网问数</b>
            <p className="hint" id="search-policy">
              开启后，成员可以向公开来源查询指标。关闭后仍可查看历史结果和分析工作区数据。远端模型由模型预算单独管理。
            </p>
          </div>
          <button
            type="button"
            className="btn"
            role="switch"
            aria-label="允许空间联网问数"
            aria-checked={!!p.workspace.publicSearch}
            aria-describedby="search-policy"
            disabled={pending}
            onClick={() => {
              updating(true)
              p.onPolicy(!p.workspace.publicSearch)
                .catch((error: Error) => p.notify(error.message))
                .finally(() => updating(false))
            }}
          >
            {pending ? "正在更新…" : p.workspace.publicSearch ? "关闭联网" : "开启联网"}
          </button>
        </section>
      )}
      <Snapshots
        key={`${p.data.id}-${p.data.version}`}
        {...p}
        onSaved={saved}
        uploader={(close) => (
          <ImportFile
            space=""
            imported={saved}
            update={{
              ...p,
              onSaved: saved,
              close,
            }}
          />
        )}
      />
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

type Sheet = { columns: string[]; rows: Cell[][] }
export function ImportFile(p: {
  space: string
  initialFile?: File
  imported: (data: Dataset) => void
  update?: RevisionProps & { close: () => void }
}) {
  const [sheet, setSheet] = useState<Sheet>()
  const [name, setName] = useState("")
  const [error, report] = useState("")
  const [busy, wait] = useState(false)
  const [mode, selectMode] = useState<Mode>("append")
  const [preview, stage] = useState<RevisionPreview>()
  const root = p.update?.data.model.tables[0]
  const reportSheet = useMemo(
    () =>
      sheet
        ? profileSheet(
            { ...sheet, name: "" },
            root
              ? sheet.columns.map((_, i) => root.fields.find((f) => f.id === `c${i + 1}`) ?? root.fields[i])
              : undefined,
          )
        : undefined,
    [sheet, root],
  )
  const open = useCallback(async (file: File) => {
    if (file.size > 10 * 1024 * 1024) throw new Error("文件超过 10 MB，请拆分后再试。")
    if (!/\.(csv|xlsx|tsv)$/i.test(file.name)) throw new Error("请使用 CSV、TSV 或 XLSX 格式。")
    setName(file.name.replace(/\.[^.]+$/, "").slice(0, 80))
    const matrix = await parseFile(file)
    const columns = matrix[0]?.map((v) => String(v ?? "").trim())
    if (!columns?.length || matrix.length < 2) throw new Error("第一行须为表头，下方至少有一行数据。")
    if (columns.length > 100 || matrix.length > 50001) throw new Error("单次导入最多 5 万行、100 列。")
    setSheet({ columns, rows: matrix.slice(1) })
  }, [])
  const run = useCallback((job: Promise<unknown>) => {
    wait(true)
    report("")
    job.catch((e) => report(e.message)).finally(() => wait(false))
  }, [])
  useEffect(() => {
    if (p.initialFile) run(open(p.initialFile))
  }, [p.initialFile, open, run])
  if (preview && p.update)
    return <ModelDiff {...p.update} preview={preview} back={() => stage(undefined)} done={p.update.close} />
  function submit() {
    if (!sheet) return
    const batch = { name, rows: sheet.rows, columns: sheet.columns }
    if (!p.update) return run(api<Dataset>("import", batch).then(p.imported))
    const data = p.update.data
    run(api<RevisionPreview>("revisions/update", { id: data.id, version: data.version, batch, mode }).then(stage))
  }
  return (
    <div className="stack">
      {!sheet ? (
        <label
          className="drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            e.stopPropagation()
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
          {p.update ? (
            <label>
              更新方式
              <select value={mode} onChange={(event) => selectMode(event.target.value as Mode)}>
                <option value="append">追加新行 · 遇到重复主键会停止</option>
                <option value="upsert" disabled={!root?.key}>
                  按主键合并 · 同键覆盖，其余新增
                </option>
                <option value="replace">全量替换 · 使用文件中的全部行</option>
              </select>
            </label>
          ) : (
            <label>
              数据源名称
              <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          {reportSheet && (
            <Quality
              sheet={sheet}
              profile={reportSheet}
              correct={(value) => {
                setSheet(value)
                report("")
              }}
            />
          )}
        </>
      )}
      <p className="hint">
        {p.update
          ? "请使用与原始数据相同的列名和顺序。先检查变动及试算结果，再发布更新。"
          : `预览在浏览器中完成。确认后将保存在「${p.space}」，请先脱敏。`}
        日期建议使用 YYYY-MM-DD。表头可直接修改。
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {sheet && (
        <button
          className="btn primary"
          disabled={busy || !name.trim() || !!reportSheet?.rejected}
          onClick={submit}
        >
          {busy ? "处理中…" : p.update ? "预览更新" : "确认导入"}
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

function Quality(p: { sheet: Sheet; profile: ReturnType<typeof profileSheet>; correct: (next: Sheet) => void }) {
  const sheet = p.sheet
  const report = p.profile
  function fix(line: number, values: Cell[]) {
    p.correct({ ...sheet, rows: sheet.rows.with(line - 2, values) })
  }
  return (
    <div className="stack sheet-quality">
      <div className="snapshot-info">
        <span>
          有效 <b>{numeric(report.valid)} 行</b>
        </span>
        <span>
          拒绝 <b>{numeric(report.rejected)} 行</b>
        </span>
        <span>
          空值 <b>{numeric(report.empty)} 个</b>
        </span>
        <span>预览前 5 行</span>
      </div>
      {report.headerIssue && (
        <p className="error" role="alert">
          {report.headerIssue}
        </p>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {report.fields.map((f, i) => (
                <th key={f.id}>
                  <input
                    aria-label={`第 ${i + 1} 列名称`}
                    maxLength={80}
                    value={sheet.columns[i]}
                    onChange={(event) =>
                      p.correct({ ...sheet, columns: sheet.columns.with(i, event.target.value) })
                    }
                  />
                  <div className="hint">{{ number: "数值", date: "日期", text: "文本" }[f.type]}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.rows.slice(0, 5).map((row, index) => (
              <tr key={`line-${String(index + 2)}`}>
                {report.fields.map((f, j) => (
                  <td key={f.id}>{row[j] ?? "—"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.issues.length > 0 && (
        <div className="sheet-issues">
          <p className="error" role="alert">
            请修正异常后再提交。最多展示前 30 项，修改后移出输入框重新检查。
          </p>
          {report.issues.map((issue) => {
            const row = sheet.rows[issue.line - 2]
            const message = `第 ${issue.line} 行 · ${issue.reason}`
            if (issue.column < 0)
              return (
                <div className="spread" key={message}>
                  <span>{message}</span>
                  {row.length < sheet.columns.length ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        fix(issue.line, [...row, ...Array<Cell>(sheet.columns.length - row.length).fill(null)])
                      }
                    >
                      行尾补空值
                    </button>
                  ) : (
                    <span className="hint">请在源文件中修正多余列</span>
                  )}
                </div>
              )
            return (
              <label key={`${issue.line}-${issue.column}`}>
                {message} · {sheet.columns[issue.column]}
                <input
                  defaultValue={row[issue.column] ?? ""}
                  onBlur={(e) => fix(issue.line, row.with(issue.column, e.target.value.trim() || null))}
                />
              </label>
            )
          })}
        </div>
      )}
    </div>
  )
}
