import { Building2, Check, Copy, LogOut, RefreshCw, UserRound } from "lucide-react"
import { type FormEvent, useEffect, useState } from "react"
import type { AuditEvent, Member, Role, Session } from "../shared/session"
import { api } from "./client"
import { AccessMatrix } from "./AccessMatrix"
import { Recovery } from "./Recovery"
import { TrialUsage } from "./TrialUsage"

const pages = [
  { id: "account", label: "账号与空间" },
  { id: "team", label: "团队协作" },
  { id: "audit", label: "审计记录" },
  { id: "usage", label: "用量" },
] as const
const roles = { owner: "所有者", editor: "编辑者", viewer: "查看者" } satisfies Record<Role, string>
const actions: Record<string, string> = {
  "query.run": "执行查询",
  "board.pin": "添加看板卡片",
  "board.remove": "移除看板卡片",
  "dataset.import": "导入数据源",
  "dataset.delete": "删除数据源",
  "model.publish": "发布语义模型",
  "metric.publish": "发布指标",
  "model.link": "关联数据表",
}

type Props = {
  session: Session
  onSession: (value: Session) => void
  tab: (typeof pages)[number]["id"]
}

export function Account({ session, onSession, tab }: Props) {
  const [view, setView] = useState({ page: tab })
  const page = view.page
  const [login, setLogin] = useState(false)
  const [members, setMembers] = useState<Member[]>()
  const [events, setEvents] = useState<AuditEvent[]>()
  const [remove, setRemove] = useState("")
  const [invite, setInvite] = useState<{ code: string; expiresAt: number; role: string }>()
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const team = session.space.kind === "team"
  const owner = session.space.role === "owner"

  useEffect(() => {
    setError("")
    setRemove("")
    setEvents(undefined)
    setMembers(undefined)
    let active = true
    const request =
      view.page === "team" && session.space.kind === "team"
        ? api<{ members: Member[] }>("spaces/members").then((data) => active && setMembers(data.members))
        : view.page === "audit" && session.space.role === "owner"
          ? api<{ events: AuditEvent[] }>("spaces/audit").then((data) => active && setEvents(data.events))
          : null
    request?.catch((err: Error) => active && setError(err.message))
    return () => {
      active = false
    }
  }, [view, session.space])

  function run(task: Promise<unknown>) {
    setSaving(true)
    setError("")
    task.catch((err: Error) => setError(err.message)).finally(() => setSaving(false))
  }

  function enter(path: string, body: object) {
    run(api<Session>(path, body).then(onSession))
  }

  function logout(global: boolean) {
    run(
      api<{ redirect: string }>("auth/logout", { global }).then((result) => {
        sessionStorage.clear()
        window.location.replace(result.redirect)
      }),
    )
  }

  function submit(path: string) {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      if (!data.get("name")) data.delete("name")
      enter(path, Object.fromEntries(data))
    }
  }

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const role = String(new FormData(event.currentTarget).get("role"))
    run(
      api<{ code: string; expiresAt: number }>("spaces/invite", { role }).then((value) => {
        setInvite({ ...value, role })
        setCopied(false)
      }),
    )
  }

  function revoke(id: string) {
    run(
      api<{ members: Member[] }>("spaces/remove", { id }).then((data) => {
        setMembers(data.members)
        setRemove("")
      }),
    )
  }

  const refresh = (
    <button
      type="button"
      className="icon-btn"
      aria-label="刷新列表"
      disabled={saving}
      onClick={() => setView({ page })}
    >
      <RefreshCw size={16} />
    </button>
  )

  return (
    <div className="stack" aria-busy={saving}>
      <nav className="tabs account-tabs" aria-label="空间设置">
        {pages
          .filter((item) => item.id !== "usage" || owner)
          .map((item) => (
            <button
              type="button"
              key={item.id}
              aria-pressed={page === item.id}
              className={page === item.id ? "active" : ""}
              disabled={saving}
              onClick={() => setView({ page: item.id })}
            >
              {item.label}
            </button>
          ))}
      </nav>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {page === "account" && session.user.guest && (
        <form className="stack" method="post" onSubmit={submit(login ? "auth/login" : "auth/register")}>
          <h3>{login ? "登录已有账号" : "保存访客空间"}</h3>
          <p className={login ? "hint" : "muted"}>
            {login
              ? "登录后将无法再访问当前访客空间。需要保留这些数据，请先注册新账号。"
              : "访客空间绑定当前浏览器，有效期 30 天。注册后可保留数据，并在其他设备登录。"}
          </p>
          {!login && (
            <label className="has">
              昵称（选填）
              <input name="name" autoComplete="nickname" maxLength={40} placeholder="团队中显示的名字" />
            </label>
          )}
          <label className="has">
            邮箱
            <input
              name="email"
              type="email"
              autoComplete="username"
              required
              maxLength={254}
              placeholder="name@example.com"
            />
          </label>
          <label className="has">
            密码
            <input
              name="password"
              type="password"
              autoComplete={login ? "current-password" : "new-password"}
              minLength={10}
              maxLength={128}
              required
              placeholder="10 至 128 个字符"
            />
          </label>
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? "提交中…" : login ? "登录" : "注册并保留数据"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={() => {
              setLogin(!login)
              setError("")
            }}
          >
            {login ? "返回注册" : "登录已有账号"}
          </button>
        </form>
      )}
      {page === "account" && session.user.guest && login && <Recovery guest />}
      {page === "usage" && owner && <TrialUsage />}
      {page === "account" && !session.user.guest && (
        <>
          <div className="spread panel">
            <div>
              <h3>{session.user.name}</h3>
              {session.user.email && <p className="muted">{session.user.email}</p>}
              {session.provider && <p className="hint">清扬统一身份认证</p>}
            </div>
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => (session.provider ? logout(false) : enter("auth/logout", {}))}
            >
              <LogOut size={16} /> {session.provider ? "退出 ChatBI" : "退出登录"}
            </button>
          </div>
          <h3>切换空间</h3>
          {session.space.restricted && (
            <p className="hint">当前仅可查询获授权的行与列，数据源或授权版本变化后请联系空间所有者。</p>
          )}
          {session.spaces.map((space) => (
            <div className="spread" key={space.id}>
              <div className="row">
                {space.kind === "team" ? <Building2 size={17} /> : <UserRound size={17} />}
                <div>
                  {space.name}
                  <p className="hint">{roles[space.role]}</p>
                </div>
              </div>
              {space.id === session.space.id ? (
                <span className="row success">
                  <Check size={16} />
                  当前
                </span>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={saving}
                  aria-label={`切换到${space.name}`}
                  onClick={() => enter("spaces/switch", { id: space.id })}
                >
                  切换
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            className="btn primary"
            onClick={() => setView({ page: "team" })}
            disabled={saving}
          >
            {team ? "管理团队协作" : "创建或加入团队"}
          </button>
          {session.provider ? (
            <div className="panel stack">
              <h3>清扬账号</h3>
              <p className="hint">
                密码和账号恢复由清扬身份中心管理。只退出 ChatBI
                后，仍可通过清扬账号快速登录。使用共享设备时，请同时退出清扬账号。
              </p>
              <button className="btn" type="button" disabled={saving} onClick={() => logout(true)}>
                同时退出清扬账号
              </button>
            </div>
          ) : (
            <Recovery guest={false} />
          )}
        </>
      )}
      {page === "team" && session.user.guest && (
        <>
          <h3>和团队共享数据与看板</h3>
          <p className="muted">注册或登录后即可创建独立团队空间，或使用邀请码加入团队。你的个人空间仍然独立。</p>
          <button className="btn primary" type="button" onClick={() => setView({ page: "account" })}>
            注册或登录
          </button>
        </>
      )}
      {page === "team" && !session.user.guest && (
        <>
          {team && (
            <>
              <div className="spread">
                <h3>{session.space.name} · 成员</h3>
                {refresh}
              </div>
              {!members && !error && (
                <p className="muted" role="status">
                  正在加载成员…
                </p>
              )}
              {members?.map((member) => (
                <div key={member.id} className="spread">
                  <div>
                    {member.name}
                    {member.id === session.user.id && "（我）"}
                    <p className="hint">{roles[member.role]}</p>
                  </div>
                  {owner &&
                    member.role !== "owner" &&
                    (remove === member.id ? (
                      <div className="row">
                        <button type="button" className="btn" disabled={saving} onClick={() => setRemove("")}>
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn danger"
                          disabled={saving}
                          onClick={() => revoke(member.id)}
                        >
                          确认移除
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn danger"
                        aria-label={`移除${member.name}`}
                        disabled={saving}
                        onClick={() => setRemove(member.id)}
                      >
                        移除
                      </button>
                    ))}
                </div>
              ))}
              {owner && <AccessMatrix key={invite?.code ?? "permissions"} members={members ?? []} />}
              {owner && (
                <div className="panel stack">
                  <h3>邀请成员 · 全部数据源</h3>
                  <p className="hint">
                    需要限制数据范围时，请在上方生成受限邀请。普通邀请可查看全部团队数据、模型和看板。
                  </p>
                  {invite ? (
                    <>
                      <label className="has">
                        {invite.role === "viewer" ? "查看者" : "编辑者"}邀请码
                        <input readOnly value={invite.code} onFocus={(e) => e.currentTarget.select()} />
                      </label>
                      <p className="hint">
                        仅可使用一次，{new Date(invite.expiresAt).toLocaleString("zh-CN")} 过期。
                      </p>
                      <div className="row">
                        <button
                          type="button"
                          className="btn primary"
                          disabled={saving}
                          onClick={() => {
                            if (!navigator.clipboard) return setError("请点选邀请码后手动复制。")
                            run(navigator.clipboard.writeText(invite.code).then(() => setCopied(true)))
                          }}
                        >
                          {copied ? <Check size={16} /> : <Copy size={16} />}
                          {copied ? "已复制" : "复制邀请码"}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={saving}
                          onClick={() => setInvite(undefined)}
                        >
                          邀请更多成员
                        </button>
                      </div>
                    </>
                  ) : (
                    <form className="row" onSubmit={issue}>
                      <select name="role" aria-label="邀请权限" defaultValue="viewer">
                        <option value="viewer">查看者</option>
                        <option value="editor">编辑者</option>
                      </select>
                      <button type="submit" className="btn primary" disabled={saving}>
                        生成邀请码
                      </button>
                    </form>
                  )}
                </div>
              )}
            </>
          )}
          <form className="stack" onSubmit={submit("spaces/join")}>
            <label className="has">
              加入团队
              <input name="code" required autoComplete="off" placeholder="粘贴一次性邀请码" />
            </label>
            <button type="submit" className="btn" disabled={saving}>
              加入团队空间
            </button>
          </form>
          <form className="stack" onSubmit={submit("spaces/create")}>
            <label className="has">
              新建团队
              <input name="name" required maxLength={40} autoComplete="off" placeholder="团队空间名称" />
            </label>
            <p className="hint">新空间独立存放团队数据、模型和看板，不会复制个人空间的内容。</p>
            <button type="submit" className="btn primary" disabled={saving}>
              创建团队空间
            </button>
          </form>
        </>
      )}
      {page === "audit" &&
        (owner ? (
          <>
            <div className="spread">
              <h3>{session.space.name} · 最近 100 条操作</h3>
              {refresh}
            </div>
            {!events && !error && (
              <p role="status" className="muted">
                正在加载记录…
              </p>
            )}
            {events?.length === 0 && <p className="muted">暂无记录。执行查询或导入数据后可在此查看。</p>}
            {events?.map((event) => (
              <div key={event.id}>
                <strong>{actions[event.action] ?? event.action}</strong>
                {event.detail && ` · ${event.detail}`}
                <p className="hint">
                  {event.name} · {new Date(event.at).toLocaleString("zh-CN")}
                </p>
              </div>
            ))}
          </>
        ) : (
          <p className="muted">仅空间所有者可以查看审计记录。</p>
        ))}
    </div>
  )
}
