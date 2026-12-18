import type { Database } from "bun:sqlite"
import { z } from "zod"
import type { Model, Plan } from "../shared/model"
import { seed } from "./seed"
import type { Actor } from "./tenancy"

type Resource = { id: string; version: number; model: Model }
const policy = z.object({
  dataset: z.string().min(1).max(100),
  version: z.number().int().positive(),
  filter: z.object({ field: z.string(), value: z.string().min(1).max(4000) }).optional(),
  hidden: z.array(z.string()).max(800).default([]),
})
type Rule = z.infer<typeof policy>
type Grants = { model: Model; filter?: Rule["filter"] }
type AccessRecord = { revision: string; policy: string | null }

export function access(db: Database, audit: (actor: Actor, action: string, detail?: string) => void) {
  db.run(`
    CREATE TABLE IF NOT EXISTS thread_access (
      thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
      revision TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS revoke_old_source_version AFTER UPDATE OF version ON sources
    WHEN OLD.version <> NEW.version BEGIN
      UPDATE auth_access SET revision=lower(hex(randomblob(16)))
      WHERE space_id=OLD.space AND json_extract(policy,'$.dataset')=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS revoke_removed_source AFTER DELETE ON sources BEGIN
      UPDATE auth_access SET revision=lower(hex(randomblob(16)))
      WHERE space_id=OLD.space AND json_extract(policy,'$.dataset')=OLD.id;
    END;
  `)
  function read(actor: Actor) {
    return db
      .query<AccessRecord, [string, string]>(
        "SELECT revision,policy FROM auth_access WHERE user_id=? AND space_id=?",
      )
      .get(actor.userId, actor.spaceId)
  }
  function revision(actor: Actor) {
    return read(actor)?.revision ?? "0"
  }
  function restricted(actor: Actor) {
    return Boolean(read(actor)?.policy)
  }
  function allowed(actor: Actor, id: string) {
    const saved = read(actor)?.policy
    if (!saved) return true
    const rule: Rule = JSON.parse(saved)
    if (rule.dataset !== id) return false
    const version = db
      .query<{ version: number }, [string, string]>("SELECT version FROM sources WHERE space=? AND id=?")
      .get(actor.spaceId, id)?.version
    return rule.version === (version ?? (id === "retail" ? 1 : undefined))
  }
  function history(actor: Actor, threadId: string) {
    const row = db
      .query<{ revision: string; dataset: string }, [string, string, string]>(`
      SELECT coalesce(a.revision,'0') revision,t.dataset FROM threads t LEFT JOIN thread_access a ON a.thread_id=t.id
      WHERE t.id=? AND t.space=? AND t.user=?`)
      .get(threadId, actor.spaceId, actor.userId)
    return !!row && row.revision === revision(actor) && allowed(actor, row.dataset)
  }
  function bind(actor: Actor, threadId: string) {
    db.run("INSERT INTO thread_access(thread_id,revision) VALUES(?,?)", [threadId, revision(actor)])
  }

  function resolveAccess(actor: Actor, resource: Resource, operation = "read"): Grants {
    const membership = db
      .query<{ role: string }, [string, string]>("SELECT role FROM auth_members WHERE user_id=? AND space_id=?")
      .get(actor.userId, actor.spaceId)
    if (!membership || (actor.revision && actor.revision !== revision(actor))) deny()
    const saved = read(actor)?.policy
    if (
      (saved || membership.role === "viewer") &&
      ["write", "publish", "delete", "manage", "pin"].includes(operation)
    )
      deny()
    if (!saved) return { model: resource.model }
    const rule: Rule = JSON.parse(saved)
    if (rule.dataset !== resource.id || rule.version !== resource.version || !allowed(actor, resource.id)) deny()
    return { model: project(resource.model, rule), filter: rule.filter }
  }
  function scope<T extends Resource>(actor: Actor, resource: T, operation = "read"): T {
    return { ...resource, model: resolveAccess(actor, resource, operation).model }
  }

  function handle(req: Request, actor: Actor, body: unknown) {
    const path = new URL(req.url).pathname
    if (path !== "/api/access" && !path.startsWith("/api/access/")) return
    if (actor.role !== "owner" || !db.query("SELECT 1 FROM spaces WHERE id=? AND kind='team'").get(actor.spaceId))
      deny()
    const list = () =>
      Response.json({
        rules: db
          .query<{ id: string; policy: string }, [string]>(`
      SELECT a.user_id AS id,a.policy FROM auth_access a JOIN auth_members m USING(user_id,space_id)
      WHERE a.space_id=? AND a.policy IS NOT NULL`)
          .all(actor.spaceId)
          .map((row) => ({ id: row.id, ...JSON.parse(row.policy) })),
      })
    if (path === "/api/access" && req.method === "GET") return list()
    if (req.method !== "POST" || !["/api/access/set", "/api/access/invite"].includes(path)) deny()
    const candidate =
      path === "/api/access/set"
        ? z.object({ id: z.string(), reset: z.boolean().optional() }).parse(body)
        : undefined
    if (
      candidate &&
      !db
        .query("SELECT 1 FROM auth_members WHERE user_id=? AND space_id=? AND role<>'owner'")
        .get(candidate.id, actor.spaceId)
    )
      deny()
    const rule = candidate?.reset ? null : policy.parse(body)
    if (rule) {
      const saved = db
        .query<{ model: string; version: number }, [string, string]>(
          "SELECT model,version FROM sources WHERE space=? AND id=?",
        )
        .get(actor.spaceId, rule.dataset)
      if (!saved && rule.dataset !== "retail") deny()
      if ((saved?.version ?? 1) !== rule.version) deny("数据源已更新，请重新选择。", 409)
      project(saved ? JSON.parse(saved.model) : seed(), rule)
    }
    return db.transaction(() => {
      if (!candidate && rule) {
        const code = crypto.randomUUID()
        const hash = Bun.SHA256.hash(code, "hex")
        const expiresAt = Date.now() + 86400000
        db.run("INSERT INTO auth_invites(hash,space_id,role,expires_at) VALUES(?,?,'viewer',?)", [
          hash,
          actor.spaceId,
          expiresAt,
        ])
        db.run("INSERT INTO auth_invite_access(hash,policy) VALUES(?,?)", [hash, JSON.stringify(rule)])
        audit(actor, "生成受限邀请码", rule.dataset)
        return Response.json({ code, expiresAt })
      }
      if (!candidate) deny()
      setAccess(db, candidate.id, actor.spaceId, rule ? JSON.stringify(rule) : null)
      audit(actor, rule ? "限定数据范围" : "恢复角色权限", `${candidate.id} · ${rule?.dataset ?? "全部"}`)
      return list()
    })()
  }
  return { handle, allowed, restricted, bind, history, revision, scope, resolveAccess }
}

export function setAccess(db: Database, user: string, space: string, rule: string | null) {
  db.run(
    `INSERT INTO auth_access(user_id,space_id,revision,policy) VALUES(?,?,?,?)
    ON CONFLICT(user_id,space_id) DO UPDATE SET revision=excluded.revision,policy=excluded.policy`,
    [user, space, crypto.randomUUID(), rule],
  )
}

// All analysis, metadata and downloads use these same physical rows, including linked dimensions.
// Only single-root, many-to-one trees are accepted for row policies.
function project(model: Model, rule: Rule): Model {
  const hidden = new Set(rule.hidden)
  const fields = new Map<string, Model["tables"][number]["fields"][number]>(
    model.tables.flatMap((t) => t.fields.map((f) => [`${t.id}.${f.id}`, f] as const)),
  )
  if (rule.hidden.some((key) => !fields.has(key))) deny("所选列不存在。", 400)
  if (model.relations.some((r) => hidden.has(`${r.from}.${r.field}`) || hidden.has(`${r.to}.${r.key}`)))
    deny("关联键需要保留，请选择其他列。", 400)
  const rows = new Map(model.tables.map((t) => [t.id, t.rows]))
  if (rule.filter) {
    const field = rule.filter.field
    const value = rule.filter.value
    const [entity, column] = field.split(".")
    if (fields.get(field)?.type !== "text") deny("请指定文本字段作为行条件。", 400)
    const selected = rows.get(entity)?.filter((row) => row[column] === value)
    if (!selected?.length) deny("找不到该授权值。", 400)
    rows.set(entity, selected)
    const root = model.tables[0].id
    const visited = new Set([root])
    const ordered: Model["relations"] = []
    while (ordered.length < model.relations.length) {
      const next = model.relations.filter((edge) => visited.has(edge.from) && !visited.has(edge.to))
      if (!next.length) deny("行权限仅支持由主表单向关联的维度树。", 400)
      for (const edge of next) {
        if (visited.has(edge.to)) deny("同一维度存在多条关联路径。", 400)
        visited.add(edge.to)
        ordered.push(edge)
      }
    }
    if (visited.size !== model.tables.length) deny("请先将所有数据表关联到主表。", 400)
    const filtered = new Set([entity])
    for (const edge of ordered.toReversed()) {
      if (!filtered.has(edge.to)) continue
      const keys = new Set(rows.get(edge.to)?.map((row) => row[edge.key]))
      rows.set(
        edge.from,
        (rows.get(edge.from) ?? []).filter((row) => keys.has(row[edge.field])),
      )
      filtered.add(edge.from)
    }
    for (const edge of ordered) {
      const keys = new Set(rows.get(edge.from)?.map((row) => row[edge.field]))
      rows.set(
        edge.to,
        (rows.get(edge.to) ?? []).filter((row) => keys.has(row[edge.key])),
      )
    }
  }
  const tables = model.tables.map((table) => {
    const visible = table.fields.filter((field) => !hidden.has(`${table.id}.${field.id}`))
    if (!visible.length) deny("每个实体至少保留一列。", 400)
    return {
      ...table,
      fields: visible,
      key: table.key && hidden.has(`${table.id}.${table.key}`) ? undefined : table.key,
      rows: (rows.get(table.id) ?? []).map((row) => Object.fromEntries(visible.map((f) => [f.id, row[f.id]]))),
    }
  })
  const metrics = model.metrics.filter((m) => !hidden.has(`${m.table}.${m.field}`))
  if (!metrics.length) deny("至少保留一个可用指标。", 400)
  // Ingestion profiles include original headers, row counts and connector metadata.
  return { name: model.name, relations: model.relations, tables, metrics }
}

export function scopePlan(plan: Plan, grants: Grants): Plan {
  const fields = new Set(grants.model.tables.flatMap((t) => t.fields.map((f) => `${t.id}.${f.id}`)))
  const ids = [
    plan.metric,
    ...(plan.measures ?? []),
    ...(plan.ratio ? [plan.ratio.numerator, plan.ratio.denominator] : []),
  ]
  if (
    ids.some((id) => !grants.model.metrics.some((m) => m.id === id)) ||
    (plan.group && !fields.has(plan.group)) ||
    (plan.pivot && !fields.has(plan.pivot)) ||
    plan.filters.some((f) => !fields.has(f.field))
  )
    deny()
  const rule = grants.filter
  if (!rule || !fields.has(rule.field)) return plan
  const existing = plan.filters.find((f) => f.field === rule.field)
  if (existing && existing.value !== rule.value) deny()
  return existing ? plan : { ...plan, filters: [...plan.filters, rule] }
}

function deny(error = "无权访问该数据或授权已过期。", status = 403): never {
  throw Response.json({ error }, { status })
}
