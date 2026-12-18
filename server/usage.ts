import type { Database } from "bun:sqlite"
import { changeSchema, entitlements } from "./entitlements"
import type { Actor } from "./tenancy"

type Charge = { correction?: boolean; reuse?: boolean; costMicros?: number }
type Attempt = {
  id: number
  user: string
  state: "pending" | "settled" | "refunded"
  elapsed: number
  cost: number | null
  correction: number
  reuse: number
}
const month = () => new Date().toISOString().slice(0, 7)

export function usage(db: Database, audit: (actor: Actor, action: string, detail?: string) => void) {
  const plans = entitlements(db)
  db.run(`
    CREATE TABLE IF NOT EXISTS pilot_usage(
      id INTEGER PRIMARY KEY,space TEXT NOT NULL REFERENCES spaces(id),user TEXT NOT NULL,
      event TEXT NOT NULL,period TEXT NOT NULL,state TEXT NOT NULL,started INTEGER NOT NULL,
      elapsed INTEGER NOT NULL DEFAULT 0,cost INTEGER,correction INTEGER NOT NULL DEFAULT 0,reuse INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_query ON pilot_usage(space,user,event) WHERE state<>'refunded';
    CREATE INDEX IF NOT EXISTS pilot_month ON pilot_usage(space,period,state);
    CREATE TABLE IF NOT EXISTS pilot_notes(
      id INTEGER PRIMARY KEY,space TEXT NOT NULL REFERENCES spaces(id),user TEXT NOT NULL,
      period TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL
    );
  `)
  function reserve(actor: Actor, event: string) {
    const now = Date.now()
    const id = db
      .transaction(() => {
        // A crashed process can leave a reservation. Normal requests have a 90-second timeout.
        db.run(
          "UPDATE pilot_usage SET state='refunded',elapsed=?-started WHERE space=? AND state='pending' AND started<?",
          [now, actor.spaceId, now - 600000],
        )
        if (
          db
            .query("SELECT 1 FROM pilot_usage WHERE space=? AND user=? AND event=? AND state<>'refunded'")
            .get(actor.spaceId, actor.userId, event)
        )
          throw Response.json({ error: "本次请求已提交，请查看对话记录。" }, { status: 409 })
        const period = month()
        const total = db
          .query<{ count: number }, [string, string]>(
            "SELECT count(*) count FROM pilot_usage WHERE space=? AND period=? AND state<>'refunded'",
          )
          .get(actor.spaceId, period)
        if ((total?.count ?? 0) >= plans.entitlement(actor.spaceId, "query").limit)
          throw Response.json({ error: "本月问数额度已用完，仍可查看历史和导出数据。" }, { status: 429 })
        return Number(
          db.run("INSERT INTO pilot_usage(space,user,event,period,state,started) VALUES(?,?,?,?,'pending',?)", [
            actor.spaceId,
            actor.userId,
            event,
            period,
            now,
          ]).lastInsertRowid,
        )
      })
      .immediate()
    return { finish: (ok: boolean, details: Charge = {}) => recordUsage({ id, ok, ...details }) }
  }

  function recordUsage(event: Charge & { id: number; ok: boolean }) {
    const cost = event.costMicros
    return (
      db.run(
        `UPDATE pilot_usage SET state=?,elapsed=max(0,?-started),cost=?,correction=?,reuse=? WHERE id=? AND state='pending'`,
        [
          event.ok ? "settled" : "refunded",
          Date.now(),
          cost !== undefined && Number.isFinite(cost) && cost >= 0 ? Math.round(cost) : null,
          Number(!!event.correction),
          Number(!!event.reuse),
          event.id,
        ],
      ).changes === 1
    )
  }

  function note(actor: Actor, kind: "correction" | "reuse") {
    db.run("INSERT INTO pilot_notes(space,user,period,kind,at) VALUES(?,?,?,?,?)", [
      actor.spaceId,
      actor.userId,
      month(),
      kind,
      Date.now(),
    ])
  }
  function summary(space: string) {
    const period = month()
    const grant = plans.entitlement(space, "query")
    const attempts = db
      .query<Attempt, [string, string]>(
        "SELECT id,user,state,elapsed,cost,correction,reuse FROM pilot_usage WHERE space=? AND period=? ORDER BY id",
      )
      .all(space, period)
    const completed = attempts.filter((a) => a.state !== "pending")
    const settled = completed.filter((a) => a.state === "settled")
    const times = settled.map((a) => a.elapsed).sort((a, b) => a - b)
    const first = Array.from(new Map(completed.toReversed().map((a) => [a.user, a.state])).values())
    const pending = attempts.length - completed.length
    const remaining = Math.max(0, grant.limit - pending - settled.length)
    const notes = db
      .query<{ kind: string; count: number }, [string, string]>(
        "SELECT kind,count(*) count FROM pilot_notes WHERE space=? AND period=? GROUP BY kind",
      )
      .all(space, period)
    function count(kind: "correction" | "reuse") {
      return (
        (notes.find((n) => n.kind === kind)?.count ?? 0) + settled.reduce((total, row) => total + row[kind], 0)
      )
    }
    return {
      ...grant,
      period,
      used: settled.length,
      pending,
      remaining,
      nearLimit: remaining <= grant.limit * 0.2,
      failed: completed.length - settled.length,
      first: first.length,
      firstSuccess: first.filter((s) => s === "settled").length,
      p50: times[Math.ceil(times.length * 0.5) - 1] ?? null,
      p95: times[Math.ceil(times.length * 0.95) - 1] ?? null,
      costMicros: settled.reduce((sum, a) => sum + (a.cost ?? 0), 0),
      knownCosts: settled.filter((a) => a.cost !== null).length,
      reuse: count("reuse"),
      correction: count("correction"),
      sandbox: Bun.env.CHATBI_BILLING_SANDBOX === "1",
    }
  }

  function reconcile(space: string) {
    const events = db
      .query<{ user: string; event: string; state: string }, [string]>(
        "SELECT user,event,state FROM pilot_usage WHERE space=? ORDER BY id",
      )
      .all(space)
    const settled = events.filter((e) => e.state === "settled").length
    const changes =
      db.query<{ count: number }, [string]>("SELECT count(*) count FROM pilot_changes WHERE space=?").get(space)
        ?.count ?? 0
    const active = events.filter((e) => e.state !== "refunded")
    const ok = new Set(active.map((e) => JSON.stringify([e.user, e.event]))).size === active.length
    return { ok, settled, changes, pending: active.length - settled, refunded: events.length - active.length }
  }
  function handle(req: Request, actor: Actor, body: unknown) {
    const path = new URL(req.url).pathname
    if (path !== "/api/usage" && path !== "/api/usage/plan") return
    if (actor.role !== "owner") throw Response.json({ error: "仅空间所有者可以查看用量。" }, { status: 403 })
    if (req.method === "GET" && path === "/api/usage") return Response.json(summary(actor.spaceId))
    if (req.method === "POST" && path === "/api/usage/plan" && Bun.env.CHATBI_BILLING_SANDBOX === "1") {
      const input = changeSchema.omit({ space: true }).parse(body)
      if (plans.apply({ ...input, space: actor.spaceId })) audit(actor, "本地沙箱套餐变更", input.plan)
      return Response.json(summary(actor.spaceId))
    }
    throw Response.json({ error: "当前实例未开放套餐操作。" }, { status: 403 })
  }
  return { ...plans, reserve, recordUsage, summary, reconcile, note, handle }
}
