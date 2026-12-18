import { useEffect, useState } from "react"
import type { Dataset, Workspace } from "../shared/app"
import type { Member } from "../shared/session"
import { api } from "./client"
import "./access.css"

type Rule = {
  id: string
  dataset: string
  version: number
  filter?: { field: string; value: string }
  hidden: string[]
}
type Invite = { id: string; role: "viewer" | "editor"; restricted: number; expiresAt: number }
type Admin = { rules: Rule[]; sources: Workspace["sources"]; invites: Invite[] }

export function AccessMatrix({ members }: { members: Member[] }) {
  const [open, toggle] = useState(false)
  const [admin, setAdmin] = useState<Admin>()
  const [member, choose] = useState("")
  const [busy, wait] = useState(false)
  const [error, report] = useState("")
  const [message, notify] = useState("")
  const [invite, copied] = useState("")
  function run(task: Promise<unknown>) {
    wait(true)
    report("")
    notify("")
    copied("")
    task.catch((error: Error) => report(error.message)).finally(() => wait(false))
  }
  async function refresh() {
    const [rules, workspace, invites] = await Promise.all([
      api<{ rules: Rule[] }>("access"),
      api<Workspace>("workspace"),
      api<{ invites: Invite[] }>("spaces/invites"),
    ])
    setAdmin({ ...rules, sources: workspace.sources, ...invites })
  }
  function save(input: Omit<Rule, "id">) {
    if (member) {
      run(
        api("access/set", { ...input, id: member })
          .then(refresh)
          .then(() => notify("权限已生效，原对话与全员看板已对该成员隐藏。")),
      )
      return
    }
    run(
      api<{ code: string }>("access/invite", input).then(async (result) => {
        await refresh()
        copied(result.code)
      }),
    )
  }
  return (
    <div className="stack account-access">
      <button
        className="btn"
        type="button"
        disabled={busy}
        aria-expanded={open}
        onClick={() => {
          if (!open) run(refresh())
          toggle(!open)
        }}
      >
        {open ? "收起数据权限" : "数据权限与邀请管理"}
      </button>
      {open && (
        <section className="panel stack">
          <h3>数据权限</h3>
          <p className="hint">
            限定后仅可查看所选数据源和版本，编辑者也转为只读。更改范围会隐藏此前对话。发布新版本后，请重新授权。
          </p>
          {admin && (
            <>
              <label>
                授权对象
                <select
                  value={member}
                  disabled={busy}
                  onChange={(e) => {
                    choose(e.target.value)
                    notify("")
                    report("")
                    copied("")
                  }}
                >
                  <option value="">新成员 · 生成受限邀请</option>
                  {members
                    .filter((m) => m.role !== "owner")
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} · {m.id.slice(0, 6)} ·{" "}
                        {admin.rules.some((r) => r.id === m.id) ? "受限" : "按角色"}
                      </option>
                    ))}
                </select>
              </label>
              <ScopeForm
                key={member}
                sources={admin.sources}
                rule={admin.rules.find((rule) => rule.id === member)}
                busy={busy}
                save={save}
              />
              {member && admin.rules.some((rule) => rule.id === member) && (
                <button
                  className="btn danger"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    run(
                      api("access/set", { id: member, reset: true })
                        .then(refresh)
                        .then(() => notify("已恢复原角色对所有数据源的权限。")),
                    )
                  }
                >
                  解除限制并恢复全部角色权限
                </button>
              )}
            </>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {message && (
            <p className="success" role="status">
              {message}
            </p>
          )}
          {invite && (
            <label>
              一次性受限邀请码
              <input readOnly value={invite} onFocus={(e) => e.currentTarget.select()} />
            </label>
          )}
          <h3>待使用的邀请</h3>
          {admin?.invites.length === 0 && <p className="hint">暂无待使用的邀请。</p>}
          {admin?.invites.map((item) => (
            <div className="spread" key={item.id}>
              <div>
                {item.restricted ? "受限查看者" : item.role === "editor" ? "编辑者" : "查看者"}
                <p className="hint">{new Date(item.expiresAt).toLocaleString("zh-CN")} 到期</p>
              </div>
              <button
                className="btn danger"
                disabled={busy}
                type="button"
                onClick={() => {
                  run(
                    api("spaces/revoke", { id: item.id })
                      .then(refresh)
                      .then(() => notify("邀请已撤回。")),
                  )
                }}
              >
                撤回邀请
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

function ScopeForm({
  sources,
  rule,
  busy,
  save,
}: {
  sources: Admin["sources"]
  rule?: Rule
  busy: boolean
  save: (input: Omit<Rule, "id">) => void
}) {
  const [id, select] = useState(rule?.dataset ?? sources[0]?.id ?? "")
  const [data, show] = useState<Dataset>()
  const [error, report] = useState("")
  const [field, filter] = useState(rule?.filter?.field ?? "")
  const [value, write] = useState(rule?.filter?.value ?? "")
  const [hidden, hide] = useState(rule?.hidden ?? [])
  useEffect(() => {
    let active = true
    report("")
    show(undefined)
    if (id)
      api<Dataset>(`dataset?id=${encodeURIComponent(id)}`)
        .then((data) => active && show(data))
        .catch((e: Error) => active && report(e.message))
    return () => {
      active = false
    }
  }, [id])
  const fields =
    data?.model.tables.flatMap((table) =>
      table.fields.map((f) => ({
        label: `${table.label} · ${f.label}`,
        id: `${table.id}.${f.id}`,
        type: f.type,
        linked: data.model.relations.some(
          (r) => (r.from === table.id && r.field === f.id) || (r.to === table.id && r.key === f.id),
        ),
      })),
    ) ?? []
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault()
        if (data)
          save({ dataset: id, version: data.version, filter: field ? { field, value } : undefined, hidden })
      }}
    >
      <label>
        仅允许此数据源
        <select
          required
          value={id}
          onChange={(e) => {
            select(e.target.value)
            filter("")
            write("")
            hide([])
          }}
        >
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · v{s.version}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {data && (
        <>
          {rule && rule.dataset === id && rule.version !== data.version && (
            <p className="hint">原授权绑定 v{rule.version}，请检查新版本字段和范围。</p>
          )}
          <label>
            行范围
            <select
              value={field}
              onChange={(e) => {
                filter(e.target.value)
                write("")
              }}
            >
              <option value="">全部行</option>
              {fields
                .filter((f) => f.type === "text")
                .map((f) => (
                  <option value={f.id} key={f.id}>
                    {f.label}
                  </option>
                ))}
            </select>
          </label>
          {field && (
            <label>
              仅允许完全匹配的值
              <input value={value} required placeholder="例如 华南" onChange={(e) => write(e.target.value)} />
            </label>
          )}
          <div>
            <b>可见列</b>
            <p className="hint">取消勾选可隐藏字段及相关指标。跨表关联键需保留。</p>
          </div>
          <div className="access-fields">
            {fields.map((f) => (
              <label key={f.id}>
                <input
                  type="checkbox"
                  checked={!hidden.includes(f.id)}
                  disabled={f.linked}
                  onChange={(e) =>
                    hide(e.target.checked ? hidden.filter((key) => key !== f.id) : [...hidden, f.id])
                  }
                />
                {f.label}
              </label>
            ))}
          </div>
          <button type="submit" className="btn primary" disabled={busy}>
            应用数据范围
          </button>
        </>
      )}
    </form>
  )
}
