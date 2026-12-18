import type { Database } from "bun:sqlite"
import { z } from "zod"
import type { Subscription, Frequency, Report, Inbox } from "../shared/reports"
import type { Actor } from "./tenancy"
import type { access } from "./access"
import type { savedQueries } from "./saved-query"

// Calendar 08:00, including dates on which UTC offsets change. Re-evaluate
// the offset on the target day, not the offset in effect when created.
export function nextDelivery(after: number, frequency: Frequency, zone: string) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
  function local(t: number) {
    const x = Object.fromEntries(format.formatToParts(t).map((p) => [p.type, Number(p.value)]))
    return Date.UTC(x.year, x.month - 1, x.day, x.hour, x.minute, x.second)
  }
  const now = local(after)
  const date = new Date(now)
  date.setUTCHours(8, 0, 0, 0)
  if (date.valueOf() <= now) date.setUTCDate(date.getUTCDate() + 1)
  if (frequency === "weekly") date.setUTCDate(date.getUTCDate() + ((8 - date.getUTCDay()) % 7))
  const expected = date.valueOf()
  const candidate = expected + (expected - local(expected))
  return candidate + (expected - local(candidate))
}
const zones = new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])
const target = z.object({ id: z.string().min(1).max(60) })
const setup = target.extend({
  frequency: z.enum(["daily", "weekly"]),
  zone: z.string().refine((s) => zones.has(s)),
})
type Stored = Subscription & { user: string; space: string; revision: string }
const fail = (error: string, status: number): never => {
  throw Response.json({ error }, { status })
}

export function schedules(
  db: Database,
  acl: ReturnType<typeof access>,
  saved: ReturnType<typeof savedQueries>,
  audit: (actor: Actor, action: string, detail?: string) => void,
) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS subscriptions(
   id TEXT PRIMARY KEY, pin TEXT NOT NULL REFERENCES pins(id) ON DELETE CASCADE,
   space TEXT NOT NULL, user TEXT NOT NULL, revision TEXT NOT NULL,
   frequency TEXT NOT NULL, zone TEXT NOT NULL, next INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
   UNIQUE(user,pin),FOREIGN KEY(user,space) REFERENCES auth_members(user_id,space_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS due_reports ON subscriptions(paused,next);
  CREATE TABLE IF NOT EXISTS report_runs(
   id TEXT PRIMARY KEY, subscription TEXT NOT NULL REFERENCES subscriptions ON DELETE CASCADE,
   scheduled INTEGER NOT NULL, result TEXT NOT NULL, UNIQUE(subscription,scheduled)
  );
 `)
  function get(id: string) {
    return (
      db.query<Stored, [string]>("SELECT * FROM subscriptions WHERE id=?").get(id) ?? fail("订阅不存在。", 404)
    )
  }
  function check(s: Stored, actor: Actor) {
    if (s.space !== actor.spaceId || s.user !== actor.userId || s.revision !== acl.revision(actor))
      fail("订阅不存在。", 404)
  }
  function runSchedule(id: string, scheduledAt: number, retry = false): Report {
    const s = get(id)
    const row = db
      .query<{ role: Actor["role"]; guest: number }, [string, string]>(
        "SELECT m.role,u.email IS NULL AS guest FROM auth_members m JOIN auth_users u ON m.user_id=u.id WHERE m.space_id=? AND m.user_id=?",
      )
      .get(s.space, s.user)
    if (!row) return fail("成员已移除。", 403)
    const actor: Actor = { spaceId: s.space, userId: s.user, role: row.role, guest: !!row.guest }
    check(s, actor)
    if (acl.restricted(actor)) fail("当前授权不允许订阅此卡片。", 403)
    if (s.paused) fail("请先恢复订阅。", 409)
    const savedRun = db
      .query<{ result: string }, [string, number]>(
        "SELECT result FROM report_runs WHERE subscription=? AND scheduled=?",
      )
      .get(id, scheduledAt)
    const existing: Report | undefined = savedRun ? JSON.parse(savedRun.result) : undefined
    if (existing && (!retry || existing.status === "done")) return existing
    const start = {
      id: existing?.id ?? crypto.randomUUID(),
      subscription: id,
      scheduled: scheduledAt,
      started: Date.now(),
      attempt: (existing?.attempt ?? 0) + 1,
    }
    function calculate(): Report {
      try {
        const card = saved.refreshCard(s.pin, actor, Date.now())
        return { ...start, finished: Date.now(), status: "done", card }
      } catch (e) {
        return {
          ...start,
          finished: Date.now(),
          status: "failed",
          error:
            e instanceof Error && /[一-龥]/.test(e.message) ? e.message : "数据源不可用，请核对当前版本及权限。",
        }
      }
    }
    const report = calculate()
    db.run(
      "INSERT INTO report_runs VALUES (?,?,?,?) ON CONFLICT(subscription,scheduled) DO UPDATE SET result=excluded.result",
      [report.id, id, scheduledAt, JSON.stringify(report)],
    )
    db.run(
      "DELETE FROM report_runs WHERE subscription=? AND id NOT IN (SELECT id FROM report_runs WHERE subscription=? ORDER BY scheduled DESC LIMIT 10)",
      [id, id],
    )
    audit(actor, `report.${report.status}`, s.pin)
    return report
  }
  function tick(now = Date.now()) {
    const due = db
      .query<Stored, [number]>("SELECT * FROM subscriptions WHERE paused=0 AND next<=? ORDER BY next LIMIT 5")
      .all(now)
    for (const s of due) {
      db.transaction(() => {
        const actor = { spaceId: s.space, userId: s.user, role: "viewer", guest: false } as const
        if (acl.restricted(actor) || acl.revision(actor) !== s.revision) {
          db.run("UPDATE subscriptions SET paused=1 WHERE id=?", [s.id])
          return
        }
        runSchedule(s.id, s.next)
        db.run("UPDATE subscriptions SET next=? WHERE id=?", [nextDelivery(now, s.frequency, s.zone), s.id])
      })()
    }
  }
  function handle(path: string, method: string, actor: Actor, body: unknown) {
    if (acl.restricted(actor)) fail("当前权限不允许使用共享看板与报告。", 403)
    const revision = acl.revision(actor)
    const identity: [string, string, string] = [actor.spaceId, actor.userId, revision]
    if (method === "GET" && path === "reports") {
      const subscriptions = db
        .query<Subscription, typeof identity>(
          "SELECT id,pin,frequency,zone,next,paused FROM subscriptions WHERE space=? AND user=? AND revision=? ORDER BY next",
        )
        .all(...identity)
      const reports = db
        .query<{ result: string }, typeof identity>(
          "SELECT result FROM report_runs r JOIN subscriptions s ON s.id=r.subscription WHERE s.space=? AND s.user=? AND s.revision=? ORDER BY r.scheduled DESC LIMIT 30",
        )
        .all(...identity)
        .map((r) => JSON.parse(r.result) as Report)
      return Response.json({ subscriptions, reports } satisfies Inbox)
    }
    if (method !== "POST") return fail("请使用 POST。", 405)
    const id = target.parse(body).id
    if (path === "board/refresh") {
      const card = saved.refreshCard(id, actor, Date.now())
      audit(actor, "board.refresh", id)
      return Response.json(card)
    }
    if (path === "reports/subscribe") {
      const input = setup.parse(body)
      saved.get(input.id, actor)
      const next = nextDelivery(Date.now(), input.frequency, input.zone)
      db.run("DELETE FROM subscriptions WHERE pin=? AND user=? AND revision<>?", [id, actor.userId, revision])
      const row = db
        .query<Subscription, [string, string, string, string, string, Frequency, string, number]>(`
      INSERT INTO subscriptions(id,pin,space,user,revision,frequency,zone,next) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(user,pin) DO UPDATE SET frequency=excluded.frequency,zone=excluded.zone,next=excluded.next,paused=0
      RETURNING id,pin,frequency,zone,next,paused`)
        .get(crypto.randomUUID(), id, ...identity, input.frequency, input.zone, next)
      audit(actor, "report.subscribe", id)
      return Response.json(row)
    }
    const retry =
      path === "reports/retry"
        ? (db
            .query<{ subscription: string; scheduled: number }, [string]>(
              "SELECT subscription,scheduled FROM report_runs WHERE id=?",
            )
            .get(id) ?? fail("报告不存在。", 404))
        : undefined
    const s = get(retry?.subscription ?? id)
    check(s, actor)
    if (retry || path === "reports/run")
      return Response.json(db.transaction(() => runSchedule(s.id, retry?.scheduled ?? Date.now(), !!retry))())
    if (path === "reports/cancel") db.run("DELETE FROM subscriptions WHERE id=?", [s.id])
    else if (path === "reports/pause" || path === "reports/resume")
      db.run("UPDATE subscriptions SET paused=?,next=? WHERE id=?", [
        Number(path === "reports/pause"),
        nextDelivery(Date.now(), s.frequency, s.zone),
        s.id,
      ])
    else return fail("未知订阅操作。", 404)
    audit(actor, path, s.pin)
    return Response.json({ ok: true })
  }
  return { tick, handle, runSchedule }
}
