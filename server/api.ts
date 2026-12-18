import type { Database } from "bun:sqlite"
import { z } from "zod"
import type { Entry, Dataset, Thread, Card, Workspace } from "../shared/app"
import type { Answer, Model } from "../shared/model"
import { tenancy } from "./tenancy"
import { fromSheet, sheetSchema, metricSchema } from "./import"
import { exportModel, importModel, exportOntology, exportMapping } from "./ossie"
import { execute, ask, planSchema } from "./query"
import { seed } from "./seed"

const id = z.string().min(1).max(60)
const title = z.string().trim().min(1).max(240)
const target = z.object({ id, version: z.number().int().positive() })
const query = target.extend({
  question: title,
  thread: id.nullish(),
  previous: planSchema.optional(),
  plan: planSchema.optional(),
  preview: z.boolean().optional(),
})
const example = seed()
const json = (data: unknown, status = 200) => Response.json(data, { status })
const fail = (error: string, status = 400) => json({ error }, status)

type RecordModel = { id: string; version: number; updated: number; model: Model }
function preview(data: RecordModel): Dataset {
  return {
    ...data,
    counts: Object.fromEntries(data.model.tables.map((t) => [t.id, t.rows.length])),
    model: { ...data.model, tables: data.model.tables.map((t) => ({ ...t, rows: t.rows.slice(0, 20) })) },
  }
}

export function api(db: Database) {
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")
  const auth = tenancy(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS sources(
      space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, id TEXT NOT NULL,
      name TEXT NOT NULL, version INTEGER NOT NULL, updated INTEGER NOT NULL, size INTEGER NOT NULL, model TEXT NOT NULL,
      PRIMARY KEY(space,id)
    );
    CREATE TABLE IF NOT EXISTS threads(
      id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, user TEXT NOT NULL,
      dataset TEXT NOT NULL,title TEXT NOT NULL, updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS owned ON threads(space,user,updated DESC);
    CREATE TABLE IF NOT EXISTS entries(
      id TEXT PRIMARY KEY, thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE, snapshot TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_thread ON entries(thread);
    CREATE TABLE IF NOT EXISTS pins(
      id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      dataset TEXT NOT NULL, name TEXT NOT NULL, snapshot TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS gallery ON pins(space);
  `)
  function load(space: string, key: string, version?: number): RecordModel {
    const row = db
      .query<{ model: string; version: number; updated: number }, [string, string]>(
        "SELECT model,version,updated FROM sources WHERE space=? AND id=?",
      )
      .get(space, key)
    if (!row && key !== "retail") throw fail("数据源不存在或已移除。", 404)
    if (version && version !== (row?.version ?? 1)) throw fail("数据源已变更。请刷新页面后再提交。", 409)
    return {
      id: key,
      version: row?.version ?? 1,
      updated: row?.updated ?? 0,
      model: row ? JSON.parse(row.model) : example,
    }
  }

  async function route(req: Request) {
    const url = new URL(req.url)
    const path = url.pathname.slice(5)
    if (req.headers.get("origin") && req.headers.get("origin") !== (process.env.CHATBI_ORIGIN || url.origin))
      throw fail("来源与站点地址不一致。", 403)
    if (req.method === "POST" && !req.headers.get("content-type")?.startsWith("application/json"))
      throw fail("请发送 JSON。", 415)
    const handled = await auth.handle(req)
    if (handled) return handled
    const body: unknown = req.method === "POST" ? await req.json().catch(() => null) : null
    const actor = auth.require(req)
    const space = actor.spaceId
    const user = actor.userId
    const key = url.searchParams.get("id") ?? ""
    const threadFor = (threadId: string) => {
      const found = db
        .query<Thread, [string, string, string]>(
          "SELECT id,dataset,title,updated FROM threads WHERE space=? AND user=? AND id=?",
        )
        .get(space, user, threadId)
      if (!found) throw fail("找不到此对话。", 404)
      return found
    }
    const snapshot = (threadId: string) =>
      db
        .query<{ snapshot: string }, [string]>(
          "SELECT snapshot FROM entries WHERE thread=? ORDER BY rowid DESC LIMIT 100",
        )
        .all(threadId)
        .reverse()
        .map((e): Entry => JSON.parse(e.snapshot))
    if (req.method === "GET") {
      if (path === "workspace") {
        const sources = db
          .query<Workspace["sources"][number], [string]>(
            "SELECT id,name,version,updated,size FROM sources WHERE space=? ORDER BY updated DESC",
          )
          .all(space)
        if (!sources.some((s) => s.id === "retail"))
          sources.push({
            id: "retail",
            name: example.name,
            version: 1,
            updated: 0,
            size: example.tables[0].rows.length,
          })
        const threads = db
          .query<Thread, [string, string]>(
            "SELECT id,dataset,title,updated FROM threads WHERE space=? AND user=? ORDER BY updated DESC LIMIT 80",
          )
          .all(space, user)
        const board = db
          .query<{ snapshot: string }, [string]>("SELECT snapshot FROM pins WHERE space=? ORDER BY rowid DESC")
          .all(space)
          .map((r): Card => JSON.parse(r.snapshot))
        return json({
          sources,
          threads,
          board,
          engine: (process.env.CHATBI_MODEL_URL && process.env.CHATBI_MODEL) || "",
        } satisfies Workspace)
      }
      if (path === "dataset") return json(preview(load(space, key)))
      if (path === "thread") return json(snapshot(threadFor(key).id))
      if (path === "export") {
        const model = load(space, key).model
        const kind = url.searchParams.get("kind")
        const yaml =
          kind === "ontology"
            ? exportOntology(model)
            : kind === "mapping"
              ? exportMapping(model)
              : exportModel(model)
        return json({ yaml })
      }
    }
    if (req.method !== "POST") return fail("接口不存在。", 404)
    if (path === "ask") {
      const input = query.parse(body)
      const data = load(space, input.id, input.version)
      const thread = input.thread ? threadFor(input.thread) : null
      if (thread && thread.dataset !== data.id) throw fail("请在当前数据源新建对话。")
      const last = thread ? snapshot(thread.id).at(-1) : null
      const previous = last?.version === data.version ? last.answer.plan : input.previous
      const answer = input.plan ? execute(data.model, input.plan) : await ask(data.model, input.question, previous)
      if (Buffer.byteLength(JSON.stringify(answer)) > 256000)
        throw fail("结果过大，请缩短分组名称或限定排名数量。")
      const item: Entry = {
        id: crypto.randomUUID(),
        answer,
        version: data.version,
        created: Date.now(),
        question: input.question,
      }
      if (auth.require(req).spaceId !== space) throw fail("当前空间已变更，请刷新页面。", 409)
      if (input.preview) return json({ thread: null, item })
      const threadId = thread?.id ?? crypto.randomUUID()
      db.transaction(() => {
        if (!thread)
          db.run("INSERT INTO threads VALUES(?,?,?,?,?,?)", [
            threadId,
            space,
            user,
            data.id,
            input.question,
            item.created,
          ])
        db.run("INSERT INTO entries VALUES(?,?,?)", [item.id, threadId, JSON.stringify(item)])
        db.run("UPDATE threads SET updated=? WHERE id=?", [item.created, threadId])
        auth.audit(actor, "query.run", `${data.model.name} · ${answer.metric.label}`)
      })()
      return json({ thread: threadId, item })
    }
    if (path === "thread/delete") {
      const thread = threadFor(z.object({ id }).parse(body).id)
      db.run("DELETE FROM threads WHERE id=?", [thread.id])
      return json({ ok: true })
    }
    auth.require(req, "write")
    if (path === "board/remove") {
      const card = z.object({ id }).parse(body)
      if (!db.run("DELETE FROM pins WHERE space=? AND id=?", [space, card.id]).changes)
        throw fail("卡片不存在。", 404)
      auth.audit(actor, "board.remove")
      return json({ ok: true })
    }
    function save(model: Model, dataset: string, version: number, action: string) {
      if (model.tables.length > 8 || model.metrics.length > 128 || model.relations.length > 12)
        throw fail("单个模型最多 8 张表、128 个指标和 12 条关联。")
      exportModel(model)
      const now = Date.now()
      const encoded = JSON.stringify(model)
      if (encoded.length > 16_000_000) throw fail("数据源超过单个模型大小限制，请拆分文件。")
      const usage = db
        .query<{ allocated: number }, [string, string]>(
          "SELECT coalesce(sum(length(CAST(model AS BLOB))),0) allocated FROM sources WHERE space=? AND id<>?",
        )
        .get(space, dataset)
      if ((usage?.allocated ?? 0) + Buffer.byteLength(encoded) > 64 * 1024 * 1024)
        throw fail("空间数据源已达 64 MiB，请先清理不再使用的数据源。")
      const size = model.tables[0].rows.length
      db.transaction(() => {
        db.run(
          `INSERT INTO sources(space,id,name,version,updated,size,model) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(space,id) DO UPDATE SET name=excluded.name,version=excluded.version,updated=excluded.updated,size=excluded.size,model=excluded.model`,
          [space, dataset, model.name, version, now, size, encoded],
        )
        auth.audit(actor, action, `${model.name} · v${version}`)
      })()
      return json(preview({ id: dataset, model, version, updated: now }))
    }
    if (path === "import") {
      const model = fromSheet(sheetSchema.parse(body))
      return save(model, crypto.randomUUID(), 1, "dataset.import")
    }
    const input = target.parse(body)
    const data = load(space, input.id, input.version)
    const model = data.model
    if (path === "dataset/delete") {
      auth.require(req, "owner")
      if (data.id === "retail") throw fail("无法删除内置示例。")
      db.transaction(() => {
        db.run("DELETE FROM threads WHERE space=? AND dataset=?", [space, data.id])
        db.run("DELETE FROM pins WHERE space=? AND dataset=?", [space, data.id])
        db.run("DELETE FROM sources WHERE space=? AND id=?", [space, data.id])
        auth.audit(actor, "dataset.delete", model.name)
      })()
      return json({ ok: true })
    }
    if (path === "board/pin") {
      const pin = z
        .object({
          name: title,
          question: title,
          plan: planSchema,
          chart: z.enum(["line", "bar", "pie", "number"]).optional(),
        })
        .parse(body)
      const count = db.query<{ n: number }, [string]>("SELECT count(*) n FROM pins WHERE space=?").get(space)
      if (count && count.n >= 30) throw fail("单个看板最多可保存 30 张卡片。")
      const answer: Answer = execute(model, pin.plan)
      if (Buffer.byteLength(JSON.stringify(answer)) > 256000) throw fail("结果过大，请缩小查询范围。")
      const card: Card = {
        id: crypto.randomUUID(),
        dataset: data.id,
        name: pin.name,
        answer: { ...answer, chart: pin.chart ?? answer.chart },
        question: pin.question,
        created: Date.now(),
        version: data.version,
      }
      db.run("INSERT INTO pins VALUES(?,?,?,?,?)", [card.id, space, data.id, card.name, JSON.stringify(card)])
      auth.audit(actor, "board.pin", model.name)
      return json(card)
    }
    if (path === "model") {
      const config = z.object({ yaml: z.string().min(1).max(300000), dryRun: z.boolean().optional() }).parse(body)
      const next = importModel(config.yaml, model)
      if (config.dryRun) return json(preview({ ...data, model: next }))
      return save(next, data.id, data.version + 1, "model.publish")
    }
    if (path === "metric") {
      const metric = z.object({ metric: metricSchema }).parse(body).metric
      const metrics = model.metrics.some((m) => m.id === metric.id)
        ? model.metrics.map((m) => (m.id === metric.id ? metric : m))
        : [...model.metrics, metric]
      return save({ ...model, metrics }, data.id, data.version + 1, "metric.publish")
    }
    if (path === "link") {
      const link = z.object({ field: id, source: id, key: id }).parse(body)
      if (link.source === data.id) throw fail("请选择另一份数据源作为维度。")
      const dimension = load(space, link.source).model.tables[0]
      const index = `dim_${model.tables.length + 1}`
      const table = { ...dimension, id: index, key: link.key }
      const relation = { from: model.tables[0].id, field: link.field, to: index, key: link.key }
      return save(
        { ...model, tables: [...model.tables, table], relations: [...model.relations, relation] },
        data.id,
        data.version + 1,
        "model.link",
      )
    }
    return fail("接口不存在。", 404)
  }

  return async (req: Request) => {
    const res = await route(req).catch((e: unknown) => {
      if (e instanceof Response) return e
      if (e instanceof z.ZodError)
        return fail(`输入格式有误，请检查 ${e.issues[0].path.join(" / ")} 的内容或长度。`)
      if (e instanceof Error && /[\u4e00-\u9fa5]/.test(e.message)) return fail(e.message)
      console.error("Request failed", new URL(req.url).pathname, e instanceof Error ? e.name : "unknown")
      return fail("服务处理失败，请检查数据或稍后再试。", 500)
    })
    res.headers.set("Cache-Control", "no-store")
    return res
  }
}
