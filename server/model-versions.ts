import type { Database } from "bun:sqlite"
import type { Model, Metric } from "../shared/model"
import type { History, RevisionPreview } from "../shared/revisions"
import type { Actor } from "./tenancy"
import type { Current } from "./snapshots"
import { manifest, exportModel } from "./ossie"
import { execute } from "./query"

type Version = History["versions"][number]
type Stored = Omit<Version, "summary"> & { summary: string }
type Draft = { author: string; model: string; info: string; status: string }
type Save = (model: Model, id: string, version: number, action: string) => Response

function allowed(actor: Actor) {
  return actor.role === "owner" || (actor.role === "editor" && process.env.CHATBI_REVIEW_ROLE === "editor")
}
function authorize(actor: Actor) {
  if (!allowed(actor)) throw Response.json({ error: "请先提交审核，由空间所有者发布。" }, { status: 403 })
}

export function modelVersions(db: Database) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS model_versions(
   space TEXT NOT NULL, dataset TEXT NOT NULL, version INTEGER NOT NULL,
   time INTEGER NOT NULL, author TEXT NOT NULL, reviewer TEXT NOT NULL, action TEXT NOT NULL,
   summary TEXT NOT NULL, spec TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'published',
   PRIMARY KEY(space,dataset,version)
  );
  CREATE TABLE IF NOT EXISTS revision_previews(
   id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, dataset TEXT NOT NULL,
   version INTEGER NOT NULL, time INTEGER NOT NULL, author TEXT NOT NULL,
   model TEXT NOT NULL, info TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft'
  );
  CREATE INDEX IF NOT EXISTS staged ON revision_previews(space,dataset,version,status);
  CREATE TABLE IF NOT EXISTS refresh_failures(
   space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, dataset TEXT NOT NULL, time INTEGER NOT NULL, message TEXT NOT NULL, PRIMARY KEY(space,dataset)
  );
  CREATE TRIGGER IF NOT EXISTS purge_versions AFTER DELETE ON sources BEGIN
   DELETE FROM model_versions WHERE space=OLD.space AND dataset=OLD.id;
   DELETE FROM revision_previews WHERE space=OLD.space AND dataset=OLD.id;
   DELETE FROM refresh_failures WHERE space=OLD.space AND dataset=OLD.id;
  END;
 `)
  db.run(
    `INSERT OR IGNORE INTO model_versions(space,dataset,version,time,author,reviewer,action,summary,spec,model)
   SELECT space,id,version,updated,'历史数据','','migrate','["迁移时的已发布版本"]',?,model FROM sources`,
    [manifest.spec],
  )
  const name = (actor: Actor) =>
    db.query<{ name: string }, [string]>("SELECT name FROM auth_users WHERE id=?").get(actor.userId)?.name ??
    "已移除成员"
  function record(actor: Actor, id: string, version: number, model: Model, action: string) {
    const author = action === "seed" ? "系统" : name(actor)
    db.run(
      `INSERT INTO model_versions(space,dataset,version,time,author,reviewer,action,summary,spec,model)
    VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [
        actor.spaceId,
        id,
        version,
        Date.now(),
        author,
        author,
        action,
        JSON.stringify([`${model.name} · ${model.tables[0].rows.length} 行 · ${model.metrics.length} 项指标`]),
        manifest.spec,
        JSON.stringify(model),
      ],
    )
    db.run("DELETE FROM revision_previews WHERE space=? AND dataset=? AND version<?", [actor.spaceId, id, version])
  }
  function history(actor: Actor, current: Current, postgres: boolean): History {
    const keys: [string, string] = [actor.spaceId, current.id]
    const versions = db
      .query<Stored, [string, string]>(
        "SELECT version,time,author,reviewer,action,summary,spec FROM model_versions WHERE space=? AND dataset=? ORDER BY version DESC",
      )
      .all(...keys)
    const proposals = db
      .query<{ info: string }, [string, string, number]>(
        "SELECT info FROM revision_previews WHERE space=? AND dataset=? AND version=? AND status='pending' ORDER BY time DESC",
      )
      .all(...keys, current.version)
    const failure = db
      .query<NonNullable<History["failure"]>, [string, string]>(
        "SELECT message,time FROM refresh_failures WHERE space=? AND dataset=?",
      )
      .get(...keys)
    return {
      versions: versions.length
        ? versions.map((v) => ({ ...v, summary: JSON.parse(v.summary) }))
        : [
            {
              version: 1,
              author: "系统",
              reviewer: "",
              action: "seed",
              spec: manifest.spec,
              time: 0,
              summary: ["示例数据"],
            },
          ],
      proposals: proposals.map((p) => JSON.parse(p.info)),
      canApprove: allowed(actor),
      failure: failure ?? undefined,
      postgres,
    }
  }
  function read(actor: Actor, current: Current, version: number) {
    if (version === current.version) return current
    const row = db
      .query<{ model: string; time: number }, [string, string, number]>(
        "SELECT model,time FROM model_versions WHERE space=? AND dataset=? AND version=?",
      )
      .get(actor.spaceId, current.id, version)
    if (!row) throw Response.json({ error: "该版本不存在。" }, { status: 404 })
    return { id: current.id, version, updated: row.time, model: JSON.parse(row.model) as Model }
  }
  function stage(actor: Actor, current: Current, next: Model, action: string, reason?: string): RevisionPreview {
    exportModel(next)
    const diff = compare(current.model, next)
    const preview: RevisionPreview = {
      id: crypto.randomUUID(),
      version: current.version,
      name: next.name,
      action,
      author: name(actor),
      approval: !allowed(actor),
      summary: reason ? [reason, ...diff.summary] : diff.summary,
      trials: diff.trials,
      affected: db
        .query<{ name: string }, [string, string]>("SELECT name FROM pins WHERE space=? AND dataset=?")
        .all(actor.spaceId, current.id)
        .map((p) => p.name),
      quality: next.source?.quality,
      fingerprint: next.source?.watermark,
    }
    db.transaction(() => {
      db.run("DELETE FROM revision_previews WHERE space=? AND dataset=? AND author=? AND status='draft'", [
        actor.spaceId,
        current.id,
        actor.userId,
      ])
      db.run(
        "INSERT INTO revision_previews(id,space,dataset,version,time,author,model,info) VALUES(?,?,?,?,?,?,?,?)",
        [
          preview.id,
          actor.spaceId,
          current.id,
          current.version,
          Date.now(),
          actor.userId,
          JSON.stringify(next),
          JSON.stringify(preview),
        ],
      )
    })()
    return preview
  }
  function proposal(actor: Actor, current: Current, previewId: string) {
    const row = db
      .query<Draft, [string, string, string, number]>(
        "SELECT author,model,info,status FROM revision_previews WHERE id=? AND space=? AND dataset=? AND version=?",
      )
      .get(previewId, actor.spaceId, current.id, current.version)
    if (!row || (row.status === "draft" && row.author !== actor.userId))
      throw Response.json({ error: "预览已失效，请重新预览。" }, { status: 409 })
    return { ...row, preview: JSON.parse(row.info) as RevisionPreview }
  }
  function propose(actor: Actor, current: Current, id: string) {
    const row = proposal(actor, current, id)
    if (row.status !== "draft") throw new Error("此版本已提交审核。")
    db.run("DELETE FROM revision_previews WHERE space=? AND dataset=? AND author=? AND status='pending'", [
      actor.spaceId,
      current.id,
      actor.userId,
    ])
    db.run("UPDATE revision_previews SET status='pending' WHERE id=?", [id])
  }
  function reject(actor: Actor, current: Current, id: string) {
    authorize(actor)
    if (proposal(actor, current, id).status !== "pending") throw new Error("预览尚未提交审核。")
    db.run("DELETE FROM revision_previews WHERE id=?", [id])
  }
  function publishRevision(
    previewId: string,
    expectedVersion: number,
    actor: Actor,
    current: Current,
    save: Save,
  ) {
    authorize(actor)
    if (current.version !== expectedVersion)
      throw Response.json({ error: "版本已变化，请重新预览。" }, { status: 409 })
    const row = proposal(actor, current, previewId)
    if (
      row.author !== actor.userId &&
      !db
        .query(`SELECT 1 FROM auth_members m
      LEFT JOIN auth_access a USING(user_id,space_id)
      WHERE m.user_id=? AND m.space_id=? AND m.role IN ('editor','owner') AND a.policy IS NULL`)
        .get(row.author, actor.spaceId)
    )
      throw Response.json({ error: "提案人的权限已变化，请驳回并重新提交。" }, { status: 409 })
    const next = current.version + 1
    const model: Model = JSON.parse(row.model)
    if (model.source && row.preview.action.startsWith("snapshot.")) model.source.refreshed = Date.now()
    const result = save(model, current.id, next, row.preview.action)
    db.run("UPDATE model_versions SET author=?,reviewer=?,summary=? WHERE space=? AND dataset=? AND version=?", [
      row.preview.author,
      name(actor),
      JSON.stringify(row.preview.summary),
      actor.spaceId,
      current.id,
      next,
    ])
    if (row.preview.action.startsWith("snapshot.") || row.preview.action === "model.restore")
      db.run("DELETE FROM refresh_failures WHERE space=? AND dataset=?", [actor.spaceId, current.id])
    return result
  }
  return { authorize, record, history, read, stage, propose, reject, publishRevision }
}

function formula(m: Metric) {
  const sql =
    m.agg === "distinct"
      ? `COUNT(DISTINCT ${m.table}.${m.field})`
      : `${m.agg.toUpperCase()}(${m.table}.${m.field})`
  return [m.label, sql, m.unit, m.aliases?.join("、"), m.description].filter(Boolean).join(" · ")
}

function compare(current: Model, next: Model) {
  const summary: string[] = []
  if (current.name !== next.name) summary.push(`${current.name} → ${next.name}`)
  const changed: string[] = []
  for (const id of new Set([...current.metrics, ...next.metrics].map((m) => m.id))) {
    const before = current.metrics.find((m) => m.id === id)
    const after = next.metrics.find((m) => m.id === id)
    if (before && after && formula(before) === formula(after)) continue
    summary.push(`${id} · ${before ? formula(before) : "新增"} → ${after ? formula(after) : "移除"}`)
    changed.push(id)
  }
  for (const table of current.tables) {
    if (!next.tables.some((t) => t.id === table.id))
      summary.push(`移除维表 ${table.label} · ${table.rows.length} 行`)
  }
  for (const table of next.tables) {
    const old = current.tables.find((t) => t.id === table.id)
    if (!old) {
      summary.push(`新增维表 ${table.label} · ${table.rows.length} 行`)
      continue
    }
    if (old.label !== table.label) summary.push(`${old.label} → ${table.label}`)
    if (old.key !== table.key) summary.push(`${table.label} 主键 ${old.key ?? "无"} → ${table.key ?? "无"}`)
    if (old.rows.length !== table.rows.length)
      summary.push(`${table.label} 行数 ${old.rows.length} → ${table.rows.length}`)
    for (const f of table.fields) {
      const prev = old.fields.find((item) => item.id === f.id)
      const title = (field: typeof f) => [field.label, ...(field.aliases ?? [])].join("、")
      if (prev && title(prev) !== title(f)) summary.push(`${table.label}.${f.id} · ${title(prev)} → ${title(f)}`)
    }
  }
  const relation = (m: Model) =>
    m.relations.map((r) => `${r.from}.${r.field} → ${r.to}.${r.key}`).join("，") || "无"
  if (relation(current) !== relation(next)) summary.push(`关联由 ${relation(current)} 改为 ${relation(next)}`)
  if (!summary.length) summary.push("指标和关联未变更")
  function total(m: Model, id: string) {
    if (!m.metrics.some((item) => item.id === id)) return
    try {
      return execute(m, { metric: id, filters: [] }).total
    } catch {
      return
    }
  }
  const trials = (changed.length ? changed : next.metrics.map((m) => m.id)).slice(0, 6).map((id) => {
    const previous = current.metrics.find((m) => m.id === id)
    const item = next.metrics.find((m) => m.id === id) ?? previous
    return {
      label: item?.label ?? id,
      unit: item?.unit ?? "",
      previousUnit: previous?.unit,
      before: total(current, id),
      after: total(next, id),
    }
  })
  return { summary, trials }
}
