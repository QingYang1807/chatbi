import { useEffect, useState, useCallback } from "react"
import {
  ArrowRight,
  Boxes,
  Check,
  Database,
  Download,
  FileCode2,
  GitMerge,
  Route,
  HistoryIcon,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  Sigma,
  Table2,
  Upload,
} from "lucide-react"
import type { Dataset, Workspace } from "../shared/app"
import type { Metric, Table } from "../shared/model"
import { api, download } from "./client"
import { Modal } from "./Modal"
import { Reasoning } from "./OntologyEvidence"
import type { RevisionPreview } from "../shared/revisions"
import { RevisionHistory, ModelDiff } from "./ModelDiff"
import "./ontology.css"

type Props = {
  data: Dataset
  workspace: Workspace
  writable: boolean
  onSaved: (dataset: Dataset) => void
  notify: (message: string) => void
}
const kinds = { text: "文本", date: "日期", number: "数值" }
const aggregations = {
  sum: "求和",
  avg: "平均值",
  count: "非空计数",
  distinct: "去重计数",
  min: "最小值",
  max: "最大值",
}
const tabs = [
  { id: "graph", label: "实体与关系", icon: Boxes },
  { id: "metrics", label: "指标口径", icon: Sigma },
  { id: "reasoning", label: "本体推理", icon: Route },
  { id: "ossie", label: "Apache Ossie", icon: FileCode2 },
  { id: "history", label: "版本记录", icon: HistoryIcon },
]
const files = [
  { id: "model", name: "语义模型", text: "实体、字段、关联和指标表达式" },
  { id: "ontology", name: "本体定义", text: "业务概念、属性和关系基数" },
  { id: "mapping", name: "实体映射", text: "从主键和字段还原实体与关系" },
]

export function Ontology(props: Props) {
  const [tab, setTab] = useState("graph")
  const [question, explain] = useState<{ source: string; text: string }>()
  function reason(text: string) {
    explain({ source: props.data.id, text })
    setTab("reasoning")
  }
  const [editor, setEditor] = useState<Metric | "create" | "link">()
  const model = props.data.model
  function saved(dataset: Dataset) {
    setEditor(undefined)
    props.onSaved(dataset)
    props.notify(`已发布「${dataset.model.name}」v${dataset.version}，新查询将使用此版本。`)
  }
  return (
    <div className="ontology stack">
      <div className="spread onto-top">
        <div className="tabs">
          {tabs
            .filter((item) => props.writable || item.id !== "history")
            .map((item) => (
              <button
                key={item.id}
                aria-pressed={tab === item.id}
                className={tab === item.id ? "active" : ""}
                onClick={() => setTab(item.id)}
              >
                <item.icon size={16} />
                {item.label}
              </button>
            ))}
        </div>
        <span className="hint">
          {model.name} · v{props.data.version}
          {!props.writable && " · 只读"}
        </span>
      </div>
      {tab === "graph" && (
        <Entities key={props.data.id} data={props.data} writable={props.writable} link={() => setEditor("link")} />
      )}
      {tab === "reasoning" && (
        <Reasoning
          key={`${props.data.id}-${props.data.version}`}
          data={props.data}
          initial={question?.source === props.data.id ? question.text : undefined}
        />
      )}
      {tab === "metrics" && (
        <>
          <div className="spread">
            <h3>
              指标字典 <span className="muted">{model.metrics.length}</span>
            </h3>
            {props.writable && (
              <button className="btn primary" onClick={() => setEditor("create")}>
                <Plus size={16} />
                新建指标
              </button>
            )}
          </div>
          <div className="onto-metrics">
            {model.metrics.map((metric) => {
              const table = model.tables.find((t) => t.id === metric.table)
              const label = table?.fields.find((field) => field.id === metric.field)?.label
              return (
                <article className="panel stack" key={metric.id}>
                  <div className="spread">
                    <div className="row">
                      <h3>{metric.label}</h3>
                      {metric.unit && <span className="onto-pill">{metric.unit}</span>}
                    </div>
                    {props.writable && (
                      <button
                        className="icon-btn"
                        aria-label={`编辑${metric.label}`}
                        onClick={() => setEditor(metric)}
                      >
                        <Pencil size={15} />
                      </button>
                    )}
                  </div>
                  <p className="muted">
                    {metric.description || `对「${table?.label}」的「${label}」进行${aggregations[metric.agg]}。`}
                  </p>
                  <div className="onto-expression">
                    <code>
                      {metric.agg === "distinct" ? "COUNT(DISTINCT " : `${metric.agg.toUpperCase()}(`}
                      {metric.table}.{metric.field})
                    </code>
                    <div className="hint">
                      {table?.label} · {label} · {aggregations[metric.agg]}
                    </div>
                  </div>
                  <div className="hint">别名　{metric.aliases?.join("、") || "未设置"}</div>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => reason(`${metric.label}可以按哪些维度分析？`)}
                  >
                    <Route size={15} />
                    查看可用维度与路径
                  </button>
                </article>
              )
            })}
          </div>
        </>
      )}
      <div hidden={tab !== "ossie"}>
        <div className="stack">
          <Exchange key={`${props.data.id}-${props.data.version}`} {...props} onSaved={saved} />
        </div>
      </div>
      {tab === "history" && props.writable && (
        <RevisionHistory key={`${props.data.id}-${props.data.version}`} {...props} onSaved={saved} />
      )}
      {editor !== undefined && (
        <Modal
          title={editor === "link" ? "关联维度表" : editor === "create" ? "新建指标" : "编辑指标"}
          close={() => setEditor(undefined)}
        >
          <Editor
            key={`${props.data.id}-${props.data.version}`}
            {...props}
            editor={editor}
            onSaved={saved}
            done={() => setEditor(undefined)}
          />
        </Modal>
      )}
    </div>
  )
}

function Entities({ data, writable, link }: Pick<Props, "data" | "writable"> & { link: () => void }) {
  const model = data.model
  const [current, select] = useState(model.tables[0].id)
  const selected = model.tables.find((t) => t.id === current) ?? model.tables[0]
  const groups = model.tables.filter(
    (t) => model.relations.some((edge) => edge.from === t.id) || !model.relations.some((edge) => edge.to === t.id),
  )
  function node(table: Table) {
    return (
      <button className="onto-node" aria-pressed={table.id === selected.id} onClick={() => select(table.id)}>
        <span className="onto-symbol">
          <Table2 size={18} />
        </span>
        <span>
          <strong>{table.label}</strong>
          <small>
            {table.id} · {data.counts[table.id].toLocaleString("zh-CN")} 行
          </small>
        </span>
      </button>
    )
  }
  return (
    <>
      <div className="spread onto-meta">
        <p className="muted">
          {model.tables.length} 个实体　{model.relations.length} 条关系　{model.metrics.length} 个指标
        </p>
        {writable && (
          <button className="btn" onClick={link}>
            <Link2 size={15} />
            关联维度表
          </button>
        )}
      </div>
      <div className="onto-canvas">
        {groups.map((table) => {
          const links = model.relations.filter((edge) => edge.from === table.id)
          return (
            <div className={links.length ? "onto-group" : "onto-single"} key={table.id}>
              {node(table)}
              {!!links.length && (
                <div className="onto-links">
                  {links.map((edge) => {
                    const to = model.tables.find((target) => target.id === edge.to)
                    if (!to) return null
                    return (
                      <div key={edge.to} className="onto-link">
                        <div className="onto-path">
                          <div className="onto-caption">
                            <span>多对一</span>
                            <small>
                              {table.fields.find((f) => f.id === edge.field)?.label} <ArrowRight size={12} />{" "}
                              {to.fields.find((f) => f.id === edge.key)?.label}
                            </small>
                          </div>
                        </div>
                        {node(to)}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
        {!model.relations.length && (
          <p className="hint">当前为单表分析，可关联另一张表的唯一标识，按更多维度问数。</p>
        )}
      </div>
      <div className="spread">
        <h3>
          {selected.label} <span className="muted">· {selected.fields.length} 个字段</span>
        </h3>
        <span className="hint">点击实体查看字段</span>
      </div>
      <div className="table-wrap onto-fields">
        <table>
          <thead>
            <tr>
              <th>字段名称</th>
              <th>物理列</th>
              <th>类型</th>
              <th>别名</th>
              <th>关联与约束</th>
            </tr>
          </thead>
          <tbody>
            {selected.fields.map((field) => {
              const links = model.relations.filter((edge) => edge.from === selected.id && edge.field === field.id)
              return (
                <tr key={field.id}>
                  <td>{field.label}</td>
                  <td>
                    <code>{field.id}</code>
                  </td>
                  <td>{kinds[field.type]}</td>
                  <td className={field.aliases?.length ? "" : "onto-none"}>{field.aliases?.join("、") || "—"}</td>
                  <td className={!links.length && selected.key !== field.id ? "onto-none" : ""}>
                    {field.id === selected.key && (
                      <span className="onto-pill">
                        <KeyRound size={13} />
                        主键
                      </span>
                    )}
                    {links.map((edge) => (
                      <button className="onto-pill" key={edge.to} onClick={() => select(edge.to)}>
                        <Link2 size={13} />
                        {model.tables.find((t) => t.id === edge.to)?.label} · {edge.key}
                      </button>
                    ))}
                    {!links.length && selected.key !== field.id && "—"}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}

function Editor({
  data,
  workspace,
  onSaved,
  editor,
  notify,
  done,
}: Props & { editor: Metric | "create" | "link"; done: () => void }) {
  const [preview, stage] = useState<RevisionPreview>()
  const first = data.model.tables[0]
  const metric = typeof editor === "string" ? undefined : editor
  const [tableId, setTableId] = useState(metric?.table ?? first.id)
  const [agg, setAgg] = useState<Metric["agg"]>(
    metric?.agg ?? (first.fields.some((f) => f.type === "number") ? "sum" : "count"),
  )
  const [field, setField] = useState(metric?.field ?? first.fields[0].id)
  const [other, setOther] = useState<Table>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const table = data.model.tables.find((t) => t.id === tableId) ?? first
  const numeric = editor !== "link" && agg !== "count" && agg !== "distinct"
  const columns = table.fields.filter((f) => !numeric || f.type === "number")
  const chosen = columns.find((f) => f.id === field) ?? columns[0]
  const keys = other?.fields.filter((f) => f.type === chosen?.type)
  const sources = workspace.sources.filter((item) => item.id !== data.id)

  async function dimension(id: string) {
    setOther(undefined)
    setError("")
    if (!id) return
    setBusy(true)
    await api<Dataset>(`dataset?id=${encodeURIComponent(id)}`)
      .then((source) => setOther(source.model.tables[0]))
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setBusy(false))
  }
  async function submit(form: FormData) {
    setError("")
    const input = Object.fromEntries(form.entries())
    if (editor === "create" && data.model.metrics.some((item) => item.id === input.id)) {
      setError("此标识已经存在，请更换标识或编辑原指标。")
      return
    }
    const target = { id: data.id, version: data.version }
    const request =
      editor === "link"
        ? api<RevisionPreview>("revisions/preview", {
            ...target,
            link: {
              source: input.source,
              from: table.id,
              field: chosen.id,
              key: input.key,
              version: sources.find((item) => item.id === input.source)?.version,
            },
          })
        : api<RevisionPreview>("revisions/preview", {
            ...target,
            metric: {
              ...input,
              field: chosen.id,
              agg,
              table: table.id,
              aliases: String(input.aliases)
                .split(/[,，、]/)
                .map((item) => item.trim())
                .filter(Boolean),
            },
          })
    setBusy(true)
    await request
      .then(stage)
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setBusy(false))
  }
  if (editor === "link" && !sources.length)
    return <p className="muted">请先在数据源中导入另一张表，确保关联列唯一且没有空值。</p>
  return (
    <>
      {preview && (
        <ModelDiff
          data={data}
          preview={preview}
          onSaved={onSaved}
          notify={notify}
          done={done}
          back={() => stage(undefined)}
        />
      )}
      <div hidden={!!preview}>
        <form
          className="ontology-form stack"
          onSubmit={(event) => {
            event.preventDefault()
            void submit(new FormData(event.currentTarget))
          }}
        >
          {editor === "link" ? (
            <>
              <label>
                来源实体
                <select
                  aria-label="关联起点"
                  value={table.id}
                  onChange={(event) => setTableId(event.target.value)}
                >
                  {data.model.tables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label} · {t.id}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                来源字段 · {table.label}
                <select aria-label="来源字段" value={chosen.id} onChange={(event) => setField(event.target.value)}>
                  {table.fields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label} · {kinds[f.type]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                维度数据源
                <select
                  name="source"
                  required
                  defaultValue=""
                  disabled={busy}
                  onChange={(event) => void dimension(event.target.value)}
                >
                  <option value="">选择数据源</option>
                  {sources.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · v{item.version}
                    </option>
                  ))}
                </select>
              </label>
              {other && (
                <label>
                  目标唯一键 · {other.label}
                  <select
                    name="key"
                    required
                    key={`${other.id}-${table.id}-${chosen.id}`}
                    defaultValue={other.key ?? ""}
                  >
                    <option value="">选择同类型字段</option>
                    {keys?.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label} · {kinds[f.type]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {other && !keys?.length && <p className="error">找不到类型匹配的字段，请切换来源字段或数据源。</p>}
              <p className="hint">
                将目标表当前数据复制到本模型，后续不会自动同步。每个非空来源值都需匹配一条目标记录。
              </p>
            </>
          ) : (
            <>
              <div className="onto-columns">
                <label>
                  指标名称
                  <input
                    name="label"
                    defaultValue={metric?.label}
                    placeholder="如 平均实收"
                    required
                    maxLength={80}
                  />
                </label>
                <label>
                  单位
                  <input name="unit" defaultValue={metric?.unit} placeholder="如 元" maxLength={12} />
                </label>
              </div>
              <label>
                唯一标识
                <input
                  name="id"
                  defaultValue={metric?.id}
                  readOnly={!!metric}
                  placeholder="如 avg_paid"
                  required
                  maxLength={60}
                  pattern="[a-z][a-z0-9_]*"
                  title="请以小写字母开头，使用小写字母、数字和下划线"
                />
              </label>
              <label>
                来源实体
                <select value={table.id} onChange={(event) => setTableId(event.target.value)}>
                  {data.model.tables.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label} · {item.id}
                    </option>
                  ))}
                </select>
              </label>
              <div className="onto-columns">
                <label>
                  汇总方式
                  <select value={agg} onChange={(event) => setAgg(event.target.value as Metric["agg"])}>
                    {Object.entries(aggregations).map(([value, name]) => (
                      <option value={value} key={value}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  来源字段
                  <select required value={chosen?.id ?? ""} onChange={(event) => setField(event.target.value)}>
                    {!columns.length && <option value="">请改用计数</option>}
                    {columns.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                别名
                <input
                  name="aliases"
                  placeholder="用逗号分隔，最多 20 个"
                  defaultValue={metric?.aliases?.join("，")}
                />
              </label>
              <label>
                口径说明
                <textarea
                  name="description"
                  maxLength={300}
                  rows={3}
                  defaultValue={metric?.description}
                  placeholder="说明统计范围和计算方法"
                />
              </label>
            </>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="spread">
            <span className="hint">新版本 v{data.version + 1} 对工作区生效</span>
            <button
              type="submit"
              className="btn primary"
              disabled={busy || !chosen || (editor === "link" && !keys?.length)}
            >
              <Check size={16} />
              {busy ? "处理中…" : editor === "link" ? "预览关联" : "预览指标"}
            </button>
          </div>
        </form>
      </div>
    </>
  )
}

function Exchange({ data, writable, onSaved, notify }: Props) {
  const [text, setText] = useState("")
  const [checked, setChecked] = useState<RevisionPreview>()
  const [extra, collect] = useState<{ ontology: string; mapping: string }>()
  const [error, setError] = useState("")
  const [pending, setPending] = useState(true)
  const path = `export?id=${encodeURIComponent(data.id)}&kind=`
  const keyless = data.model.tables.find((table) => !table.key)
  const reload = useCallback(() => {
    setPending(true)
    setError("")
    setChecked(undefined)
    collect(undefined)
    api<{ yaml: string }>(`${path}model`)
      .then((result) => setText(result.yaml))
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setPending(false))
  }, [path])
  useEffect(reload, [reload])
  function edit(value: string) {
    setText(value)
    setChecked(undefined)
    setError("")
  }
  async function open(inputs: File[]) {
    if (inputs.some((f) => f.size > 500000)) throw new Error("每份文件最多 500 KB。")
    if (inputs.length === 1) {
      collect(undefined)
      edit(await inputs[0].text())
      return
    }
    const entries = Object.fromEntries(
      await Promise.all(inputs.map(async (f) => [f.name.replace(/\.(ya?ml|json)$/i, ""), await f.text()])),
    )
    if (inputs.length !== 3 || !entries.model || !entries.ontology || !entries.mapping)
      throw new Error("请单独选择语义模型，或同时选择 model、ontology、mapping 三份文件。")
    collect({ ontology: entries.ontology, mapping: entries.mapping })
    edit(entries.model)
  }
  async function submit() {
    setPending(true)
    setError("")
    await api<RevisionPreview>("revisions/preview", {
      id: data.id,
      version: data.version,
      files: { model: text, ...extra },
    })
      .then(setChecked)
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setPending(false))
  }
  async function save(kind: string) {
    await api<{ yaml: string }>(path + kind)
      .then((result) => download(`${kind}.yaml`, result.yaml, "application/yaml"))
      .catch((reason: Error) => notify(reason.message))
  }
  return (
    <>
      <div className="spread onto-top">
        <h3>下载已发布版本</h3>
        <span className="hint">Apache Ossie · 0.3.0.dev0 · 草案</span>
      </div>
      <div className="onto-files">
        {files.map((file) => (
          <button
            className="panel"
            key={file.id}
            disabled={file.id === "mapping" && !!keyless}
            onClick={() => void save(file.id)}
          >
            <span className="spread">
              <strong>{file.name}</strong>
              <Download size={17} />
            </span>
            <code>{file.id}.yaml</code>
            <span className="hint">
              {file.id === "mapping" && keyless ? `请先为「${keyless.label}」定义主键` : file.text}
            </span>
          </button>
        ))}
      </div>
      <p className="hint">
        三份文件请放在同一目录，保留原文件名。文件仅包含定义。导出映射需要每张表都定义唯一主键。
        {writable && (
          <button
            className="btn"
            onClick={() =>
              void api("revisions/manifest", {})
                .then((result) => download("manifest.json", JSON.stringify(result, null, 2), "application/json"))
                .catch((error: Error) => notify(error.message))
            }
          >
            下载兼容清单
          </button>
        )}
      </p>
      <section className="stack panel">
        <div className="spread onto-top">
          <h3>{writable ? "编辑语义模型" : "查看语义模型"}</h3>
          {writable && (
            <label className="btn onto-upload">
              <Upload size={15} />
              导入 YAML / JSON
              <input
                type="file"
                multiple
                disabled={pending}
                accept=".yaml,.yml,.json"
                onChange={(event) => {
                  const inputs = Array.from(event.target.files ?? [])
                  event.target.value = ""
                  if (!inputs.length) return
                  setPending(true)
                  setChecked(undefined)
                  open(inputs)
                    .catch((error: Error) => setError(error.message || "文件读取失败，请重新选择。"))
                    .finally(() => setPending(false))
                }}
              />
            </label>
          )}
        </div>
        {writable && (
          <p className="hint">
            选择
            model.yaml，或同时选中三份文件。仅支持与当前表结构匹配的单列多对一关联与基础聚合，发布后保留明细数据。
            {extra && <strong> 已载入三份文件，验证时将一并校验本体和映射。</strong>}
          </p>
        )}
        <textarea
          className="onto-yaml"
          aria-label="语义模型 YAML"
          spellCheck={false}
          rows={16}
          readOnly={!writable || pending}
          value={text}
          onChange={(event) => edit(event.target.value)}
          placeholder={pending ? "正在读取…" : "粘贴语义模型 YAML 或 JSON"}
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {checked && (
          <ModelDiff
            data={data}
            preview={checked}
            onSaved={onSaved}
            notify={notify}
            back={() => setChecked(undefined)}
            done={reload}
          />
        )}
        <div className="spread onto-top">
          <button className="btn" disabled={pending} onClick={reload}>
            <Database size={15} />
            重新载入 v{data.version}
          </button>
          {writable && !checked && (
            <button className="btn primary" disabled={pending || !text.trim()} onClick={() => void submit()}>
              <GitMerge size={15} />
              验证模型
            </button>
          )}
        </div>
      </section>
    </>
  )
}
