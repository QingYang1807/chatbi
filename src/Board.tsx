import { useState, useEffect } from "react"
import { ArrowRight, Bell, CalendarDays, LayoutDashboard, Pause, Play, RotateCw, Trash2 } from "lucide-react"
import type { Workspace, Card } from "../shared/app"
import type { Inbox, Report, Subscription } from "../shared/reports"
import { api, measure } from "./client"
import { Modal } from "./Modal"
import { Plot } from "./Plot"
import { Donut } from "./Donut"
import "./board.css"

const time = (value: number, zone?: string) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: zone,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
const options = [
  ["Asia/Shanghai", "上海"],
  ["Asia/Hong_Kong", "香港"],
  ["Asia/Tokyo", "东京"],
  ["Asia/Singapore", "新加坡"],
  ["America/New_York", "纽约"],
  ["America/Los_Angeles", "洛杉矶"],
  ["Europe/London", "伦敦"],
  ["UTC", "UTC"],
]

export function Board(p: {
  work: Workspace
  writable: boolean
  restricted?: boolean
  ask: (card: Card) => void
  go: () => void
  remove: (card: Card) => void
  refresh: () => Promise<void>
  notify: (message: string) => void
}) {
  const [tab, show] = useState("cards")
  const [inbox, set] = useState<Inbox>({ subscriptions: [], reports: [] })
  const [selected, choose] = useState<Card>()
  const [cancel, confirm] = useState<Subscription>()
  const [busy, wait] = useState(false)
  const [error, report] = useState("")
  const [failure, mark] = useState<Record<string, string>>({})
  useEffect(() => {
    if (p.restricted) return
    let active = true
    const poll = () =>
      api<Inbox>("reports")
        .then((next) => {
          if (active) set(next)
        })
        .catch((e) => {
          if (active) report(e.message)
        })
    poll()
    const task = setInterval(() => {
      if (!document.hidden) poll()
    }, 60000)
    return () => {
      clearInterval(task)
      active = false
    }
  }, [p.restricted])
  if (p.restricted)
    return <p className="muted">当前账号有独立的数据范围，空间共享看板不可用。请到智能问数查看已授权的数据。</p>
  const cards = p.work.board
  const subscription = inbox.subscriptions.find((s) => s.pin === selected?.id)
  async function perform(path: string, id: string, settings?: FormData) {
    if (busy) return
    wait(true)
    report("")
    await api<Report | Card | Subscription>(`${path}`, {
      id,
      frequency: settings?.get("frequency"),
      zone: settings?.get("zone"),
    })
      .then(async (result) => {
        mark((previous) => ({ ...previous, [id]: "" }))
        choose(undefined)
        confirm(undefined)
        const [next] = await Promise.all([api<Inbox>("reports"), p.refresh()])
        set(next)
        if (path === "reports/subscribe") p.notify("订阅已保存，报告仅发送到你的站内收件箱")
        if ("status" in result) {
          show("inbox")
          if (result.status === "failed") report(result.error ?? "运行失败")
        }
      })
      .catch((e) => {
        if (path === "board/refresh") mark((previous) => ({ ...previous, [id]: e.message }))
        else report(e.message)
      })
      .finally(() => wait(false))
  }
  const scheduled = (sub: Subscription) => (
    <div className="schedule-line">
      <div>
        <b>{sub.frequency === "daily" ? "每天" : "每周一"} 08:00</b>
        <p className="hint">
          {sub.zone} · {sub.paused ? "已暂停" : `下次 ${time(sub.next, sub.zone)}`}
        </p>
      </div>
      <div className="row">
        <button className="subtle" disabled={busy || !!sub.paused} onClick={() => perform("reports/run", sub.id)}>
          <Play />
          试跑
        </button>
        <button
          className="subtle"
          disabled={busy}
          onClick={() => perform(sub.paused ? "reports/resume" : "reports/pause", sub.id)}
        >
          {sub.paused ? <Play /> : <Pause />}
          {sub.paused ? "恢复" : "暂停"}
        </button>
        <button className="subtle" disabled={busy} onClick={() => confirm(sub)}>
          取消订阅
        </button>
      </div>
    </div>
  )
  return (
    <section className="stack board-space">
      <div className="spread board-tabs">
        <div className="tabs">
          <button
            aria-pressed={tab === "cards"}
            className={tab === "cards" ? "selected" : ""}
            onClick={() => show("cards")}
          >
            <LayoutDashboard />
            全部卡片 {cards.length}
          </button>
          <button
            aria-pressed={tab === "inbox"}
            className={tab === "inbox" ? "selected" : ""}
            onClick={() => show("inbox")}
          >
            <Bell />
            站内报告 {inbox.reports.length}
          </button>
        </div>
        <button className="btn" onClick={p.go}>
          去问数
          <ArrowRight />
        </button>
      </div>
      {error && !selected && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {tab === "cards" ? (
        <>
          {!cards.length ? (
            <div className="empty stack">
              <LayoutDashboard />
              <h2>还没有保存的图表</h2>
              <p className="muted">
                {p.writable ? "打开任意回答，点击「加入看板」保存快照或可更新的查询。" : "请联系编辑者添加图表。"}
              </p>
            </div>
          ) : (
            <p className="muted">空间共享 · 固定快照保留原始结果，动态查询可按最新数据重新计算。</p>
          )}
          <div className="board">
            {cards.map((c) => {
              const source = p.work.sources.find((s) => s.id === c.dataset)
              const sub = inbox.subscriptions.find((s) => s.pin === c.id)
              const a = c.answer
              const change =
                a.previous === undefined
                  ? undefined
                  : a.metric.unit === "%"
                    ? a.total - a.previous
                    : a.previous > 0
                      ? 100 * (a.total / a.previous - 1)
                      : undefined
              return (
                <article className="panel stack report-card" key={c.id}>
                  <div className="spread">
                    <div className="row">
                      <span className={c.live ? "live-label" : "fixed-label"}>
                        {c.live ? "动态查询" : "固定快照"}
                      </span>
                      <h3>{c.name}</h3>
                    </div>
                    {p.writable && (
                      <button aria-label="移除卡片" className="icon-btn" onClick={() => p.remove(c)}>
                        <Trash2 />
                      </button>
                    )}
                  </div>
                  <p className="hint">
                    {source?.name} v{c.version} · {time(c.refreshed ?? c.created)}{" "}
                    {c.live && source?.version !== c.version && " · 有新版本"}
                  </p>
                  <div className="row kpi">
                    <h2>{measure(a.total, a.metric.unit)}</h2>
                    {change !== undefined && (
                      <small className={change >= 0 ? "success" : "error"}>
                        {a.plan.compare === "year" ? "同比" : "环比"} {change >= 0 ? "+" : ""}
                        {change.toFixed(a.metric.unit === "%" ? 2 : 1)}
                        {a.metric.unit === "%" ? " 个百分点" : "%"}
                      </small>
                    )}
                  </div>
                  {a.plan.start && (
                    <p className="hint">
                      {a.plan.relative} {a.plan.start} — {a.plan.end}
                    </p>
                  )}
                  {a.chart === "pie" ? (
                    <Donut answer={a} />
                  ) : (
                    a.chart !== "number" && <Plot answer={a} style={a.chart} small />
                  )}
                  {a.measures && (
                    <div className="mini-metrics">
                      {a.measures.slice(1).map((m) => (
                        <span key={m.metric.id}>
                          {m.metric.label} <b>{measure(m.total, m.metric.unit)}</b>
                        </span>
                      ))}
                    </div>
                  )}
                  {failure[c.id] && (
                    <p role="alert" className="error">
                      {failure[c.id]} · 保留上次成功结果
                    </p>
                  )}
                  <div className="card-ops">
                    <button className="btn" onClick={() => p.ask(c)}>
                      查看依据与追问
                      <ArrowRight />
                    </button>
                    {c.live && (
                      <>
                        <button className="btn" disabled={busy} onClick={() => perform("board/refresh", c.id)}>
                          <RotateCw />
                          刷新
                        </button>
                        <button
                          className="btn"
                          onClick={() => {
                            report("")
                            choose(c)
                          }}
                        >
                          <Bell />
                          {sub ? "编辑订阅" : "订阅"}
                        </button>
                      </>
                    )}
                  </div>
                  {sub && scheduled(sub)}
                </article>
              )
            })}
          </div>
        </>
      ) : (
        <>
          <p className="muted">只有你可以看到自己的订阅。每项订阅保留最近 10 次运行，本页展示最近 30 份报告。</p>
          {!inbox.reports.length && (
            <div className="empty stack">
              <CalendarDays />
              <h2>还没有站内报告</h2>
              <p className="muted">订阅动态查询后可立即试跑。</p>
            </div>
          )}
          {inbox.reports.map((r) => {
            const sub = inbox.subscriptions.find((s) => s.id === r.subscription)
            const card = r.card
            return (
              <article key={r.id} className="panel stack report-row">
                <div className="spread">
                  <h3>{cards.find((c) => c.id === sub?.pin)?.name}</h3>
                  <span className="hint">
                    {time(r.started)} · 第 {r.attempt} 次
                  </span>
                </div>
                {card ? (
                  <>
                    <p>{card.answer.summary}</p>
                    <div className="spread">
                      <small>
                        v{card.version} · {card.answer.plan.start ?? "全部日期"} {card.answer.plan.end}
                      </small>
                      <button className="btn" onClick={() => p.ask(card)}>
                        查看报告
                        <ArrowRight />
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="spread">
                    <p className="error">{r.error}</p>
                    <button
                      className="btn"
                      disabled={busy || !!sub?.paused}
                      onClick={() => perform("reports/retry", r.id)}
                    >
                      重试
                    </button>
                  </div>
                )}
              </article>
            )
          })}
        </>
      )}
      {selected && (
        <Modal title="订阅站内报告" close={() => choose(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              perform("reports/subscribe", selected.id, new FormData(e.currentTarget))
            }}
          >
            <h3>{selected.name}</h3>
            <label>
              频率
              <select name="frequency" defaultValue={subscription?.frequency ?? "weekly"}>
                <option value="weekly">每周一 08:00</option>
                <option value="daily">每天 08:00</option>
              </select>
            </label>
            <label>
              发送时区
              <select name="zone" defaultValue={subscription?.zone ?? "Asia/Shanghai"}>
                {options.map(([key, name]) => (
                  <option value={key} key={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <p className="hint">
              将使用当时已发布的数据和指标，按你的最新权限执行。相对日期以数据截止日为准。报告仅在站内可见。
            </p>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <button disabled={busy} className="btn primary">
              保存订阅
            </button>
          </form>
        </Modal>
      )}
      {cancel && (
        <Modal title="取消订阅" close={() => confirm(undefined)}>
          <div className="stack">
            <p>取消后，该订阅的站内报告也会移除。若希望保留报告，请选择暂停。</p>
            <button disabled={busy} className="btn danger" onClick={() => perform("reports/cancel", cancel.id)}>
              确认取消订阅
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
