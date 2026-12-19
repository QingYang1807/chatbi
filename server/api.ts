import { kinds, options } from "../shared/visual"
import type { Database } from "bun:sqlite"
import { z } from "zod"
import type { Entry, Dataset, Thread, Card, Workspace } from "../shared/app"
import type { Answer, Model } from "../shared/model"
import { tenancy } from "./tenancy"
import { fromSheet, sheetSchema, metricSchema } from "./import"
import { exportModel, importModel, exportOntology, exportMapping } from "./ossie"
import { revisions } from "./revisions"
import { usage } from "./usage"
import { configureBudgets, budgetUsage } from "./budget"
import { samples } from "../shared/examples"
import { analysisCatalog } from "./analysis"
import { access } from "./access"
import { modelPolicy } from "./model-policy"
import { respond } from "./assistant"
import { askOntology } from "./ontology-reasoning"
import { providers } from "./model-router"
import { execute, planSchema, QueryClarification } from "./query"
import { schedules } from "./schedule"
import { savedQueries } from "./saved-query"
import { conversations } from "./conversation"
import { publicSnapshot } from "./public/snapshot"
import { configureSearch, searchAccess } from "./public/policy"
import { seed } from "./seed"

const id = z.string().min(1).max(60)
const title = z.string().trim().min(1).max(240)
const target = z.object({ id, version: z.number().int().positive() })
const query = target.extend({
  question: z.string().trim().min(1).max(4000),
  mode: z.enum(["auto", "data", "chat", "insight", "web"]).optional(),
  provider: z.enum(["api", "codex"]).optional(),
  thread: id.nullish(),
  previous: planSchema.optional(),
  startQuestion: title.optional(),
  requestId: id.optional(),
  parent: id.nullish(),
  plan: planSchema.optional(),
  preview: z.boolean().optional(),
})
const example = seed()
const json = (data: unknown, status = 200) => Response.json(data, { status })
const fail = (error: string, status = 400) => json({ error }, status)

type RecordModel = { id: string; version: number; updated: number; model: Model }
function preview(data: RecordModel): Dataset {
  const fact = data.model.tables[0]
  const date = fact.fields.find((f) => f.type === "date")
  const through = date
    ? fact.rows.reduce(
        (latest, r) =>
          typeof r[date.id] === "string" && String(r[date.id]) > latest ? String(r[date.id]) : latest,
        "",
      )
    : undefined
  return {
    ...data,
    through,
    derived: analysisCatalog(data.model).metrics.slice(data.model.metrics.length),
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
  const rev = revisions(db)
  configureBudgets(db)
  configureSearch(db)
  const policyAdmin = modelPolicy(db, auth.audit)
  const meter = usage(db, auth.audit)
  const history = conversations(db)
  const acl = access(db, auth.audit)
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

  const reports = schedules(db, acl, savedQueries(db, acl, load), auth.audit)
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
    const policy = acl.handle(req, actor, body)
    if (policy) return policy
    const billing = meter.handle(req, actor, body)
    if (billing) return billing
    const budgetResponse = policyAdmin.handle(req, actor, body)
    if (budgetResponse) return budgetResponse
    const revision = acl.revision(actor)
    const restricted = acl.restricted(actor)
    const scoped = (key: string, version?: number) => acl.scope(actor, load(space, key, version))
    if (restricted && path.startsWith("revisions/")) throw fail("仅可访问已授权的数据。", 403)
    if (path.startsWith("revisions/")) return rev.route({ req, path, body, actor, auth, load, save, preview })
    if (path === "board/refresh" || path === "reports" || path.startsWith("reports/"))
      return reports.handle(path, req.method, actor, body)
    const key = url.searchParams.get("id") ?? ""
    const threadFor = (threadId: string) => {
      const found = db
        .query<Thread, [string, string, string]>(
          "SELECT id,dataset,title,updated FROM threads WHERE space=? AND user=? AND id=?",
        )
        .get(space, user, threadId)
      if (!found || !acl.history(actor, threadId)) throw fail("找不到此对话。", 404)
      return found
    }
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
        const board = restricted
          ? []
          : db
              .query<{ snapshot: string }, [string]>("SELECT snapshot FROM pins WHERE space=? ORDER BY rowid DESC")
              .all(space)
              .map((r): Card => JSON.parse(r.snapshot))
        const local = ["localhost", "127.0.0.1", "[::1]"].includes(
          new URL(process.env.CHATBI_MODEL_URL || "https://disabled.local").hostname,
        )
        const enabled = local || budgetUsage(space, db).limits.allowRemote ? providers() : []
        return json({
          providers: enabled,
          ...searchAccess(db, actor),
          sources: !restricted
            ? sources
            : sources
                .filter((s) => acl.allowed(actor, s.id))
                .map((s) => ({ ...s, size: scoped(s.id).model.tables[0].rows.length })),
          threads: threads.filter((t) => acl.history(actor, t.id)),
          board: restricted ? [] : board,
          engine: enabled.length ? process.env.CHATBI_MODEL || "" : "",
        } satisfies Workspace)
      }
      if (path === "dataset") return json(preview(scoped(key)))
      if (path === "conversation" || path === "thread") {
        const result = history.read(threadFor(key).id)
        return json(path === "conversation" ? result : result.trail)
      }
      if (path === "export") {
        const model = scoped(key).model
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
    if (path === "thread/activate") {
      const input = z.object({ id, entry: id }).parse(body)
      const thread = threadFor(input.id)
      history.activate(thread.id, input.entry)
      return json(history.read(thread.id))
    }
    if (path === "ontology/reason") {
      const input = target.extend({ question: title }).parse(body)
      const proof = askOntology(scoped(input.id, input.version).model, input.question)?.ontology
      if (!proof) throw fail("请询问指标口径或实体关系。")
      return json(proof)
    }
    if (path === "public-policy") {
      if (!searchAccess(db, actor).canEnableSearch) throw fail("仅可由空间所有者在部署许可内管理联网问数。", 403)
      const input = z.strictObject({ enabled: z.boolean() }).parse(body)
      db.transaction(() => {
        db.run("INSERT OR REPLACE INTO public_policy VALUES (?,?)", [space, Number(input.enabled)])
        auth.audit(actor, input.enabled ? "开启联网问数" : "关闭联网问数")
      })()
      return json(searchAccess(db, actor))
    }
    if (path === "ask") {
      const input = query.parse(body)
      if (input.mode === "web" && (input.preview || input.plan)) throw fail("联网问数请直接输入问题。")
      const data = scoped(input.id, input.version)
      const thread = input.thread ? threadFor(input.thread) : null
      if (thread && thread.dataset !== data.id) throw fail("请在当前数据源新建对话。")
      if (input.parent && !thread) throw fail("请选择问题所在的对话。")
      const fingerprint = Bun.SHA256.hash(JSON.stringify(input), "hex")
      const request = input.requestId ?? crypto.randomUUID()
      const cached = input.requestId && !input.preview ? history.replay(actor, request, fingerprint) : undefined
      if (cached?.thread) {
        threadFor(cached.thread)
        const carry =
          !thread && input.startQuestion && cached.item.parent
            ? history.find(cached.thread, cached.item.parent)
            : undefined
        return json({ ...cached, carry })
      }
      const parent = thread ? history.find(thread.id, input.parent) : undefined
      if (parent && parent.version !== data.version && input.parent)
        throw fail("旧版本的回答仅供回看。请使用当前口径开始新分析。", 409)
      const previous = thread
        ? parent?.version === data.version
          ? parent.answer.plan
          : undefined
        : input.previous
      const demo =
        input.preview &&
        !input.plan &&
        !previous &&
        !thread &&
        data.id === "retail" &&
        data.version === 1 &&
        samples.some((s) => s.question === input.question)
      const receipt = demo ? undefined : meter.reserve(actor, request)
      try {
        const previewCarry: Entry | undefined =
          !thread && input.startQuestion && previous && !input.preview
            ? {
                id: crypto.randomUUID(),
                parent: null,
                status: "complete",
                question: input.startQuestion,
                answer: execute(data.model, previous),
                created: Date.now(),
                version: data.version,
              }
            : undefined
        const ancestors: Entry[] = previewCarry ? [previewCarry] : []
        if (thread && parent) {
          for (
            let node: Entry | undefined = parent;
            node && node.version === data.version && ancestors.length < 4;
            node = node.parent ? history.find(thread.id, node.parent) : undefined
          )
            ancestors.unshift(node)
        }
        const answer = await respond({
          ...input,
          model: data.model,
          previous,
          history: ancestors,
          access: searchAccess(db, actor),
          sampleData: data.model === example,
          space,
          db,
          signal: req.signal,
        })
        const carry = answer.publicData ? undefined : previewCarry
        if (
          Buffer.byteLength(JSON.stringify(answer)) > 256000 ||
          (carry && Buffer.byteLength(JSON.stringify(carry)) > 256000)
        )
          throw fail("结果过大，请缩短分组名称或限定排名数量。")
        const item: Entry = {
          id: crypto.randomUUID(),
          parent: parent?.id ?? carry?.id ?? null,
          status: "complete",
          answer,
          version: data.version,
          created: Date.now(),
          question: input.question,
        }
        const current = auth.require(req)
        if (current.spaceId !== space || current.userId !== user || acl.revision(current) !== revision)
          throw fail("当前空间已变更，请刷新页面。", 409)
        if (answer.publicData) {
          const allowed = searchAccess(db, current)
          if (
            !allowed.publicSearch ||
            (answer.publicData.query.provider === "tradescope" && !allowed.directorySearch)
          )
            throw fail("此空间联网权限已变更。", 403)
        }
        if (req.signal.aborted) throw fail("查询已取消。", 499)
        if (thread) threadFor(thread.id)
        load(space, data.id, data.version)
        const charge = {
          costMicros: answer.source === "semantic" ? 0 : answer.usage ? answer.usage.cost * 1000000 : undefined,
          reuse: !!carry,
          correction: !!(thread && input.parent !== undefined && history.find(thread.id)?.id !== input.parent),
        }
        if (input.preview) {
          receipt?.finish(true, charge)
          return json({ thread: null, item })
        }
        const threadId = thread?.id ?? crypto.randomUUID()
        db.transaction(() => {
          if (!thread) {
            db.run("INSERT INTO threads VALUES(?,?,?,?,?,?)", [
              threadId,
              space,
              user,
              data.id,
              (carry?.question ?? input.question).slice(0, 120),
              item.created,
            ])
          }
          if (!thread) acl.bind(actor, threadId)
          if (carry) history.add(threadId, carry)
          history.add(threadId, item)
          if (input.requestId)
            db.run("INSERT INTO query_receipts VALUES (?,?,?,?,?)", [space, user, request, fingerprint, item.id])
          receipt?.finish(true, charge)
          if (answer.publicData)
            auth.audit(actor, "query.public", `${answer.publicData.query.provider} · ${answer.metric.label}`)
          else auth.audit(actor, "query.run", `${data.model.name} · ${answer.metric.label}`)
        })()
        return json({ thread: threadId, item, carry })
      } finally {
        receipt?.finish(false)
      }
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
      if (version > 1) rev.authorize(actor)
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
        if (dataset === "retail" && version === 2) rev.record(actor, "retail", 1, example, "seed")
        db.run(
          `INSERT INTO sources(space,id,name,version,updated,size,model) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(space,id) DO UPDATE SET name=excluded.name,version=excluded.version,updated=excluded.updated,size=excluded.size,model=excluded.model`,
          [space, dataset, model.name, version, now, size, encoded],
        )
        rev.record(actor, dataset, version, model, action)
        auth.audit(actor, action, `${model.name} · v${version}`)
      })()
      return json(preview({ id: dataset, model, version, updated: now }))
    }
    if (path === "public-save") {
      if (restricted) throw fail("当前角色不可向工作区保存数据源。", 403)
      const ref = z.strictObject({ thread: id, entry: id }).parse(body)
      const record = history.find(threadFor(ref.thread).id, ref.entry)
      const data = record?.answer.publicData
      if (!data || !record) throw fail("请选择本人的联网问数结果。")
      const key = `public-${record.id}`
      if (db.query("SELECT 1 FROM sources WHERE space=? AND id=?").get(space, key))
        return json(preview(load(space, key)))
      return save(publicSnapshot(data), key, 1, "dataset.public")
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
          live: z.boolean().optional(),
          chart: z.enum(kinds).optional(),
        })
        .parse(body)
      const count = db.query<{ n: number }, [string]>("SELECT count(*) n FROM pins WHERE space=?").get(space)
      if (count && count.n >= 30) throw fail("单个看板最多可保存 30 张卡片。")
      const answer: Answer = execute(model, pin.plan)
      if (Buffer.byteLength(JSON.stringify(answer)) > 256000) throw fail("结果过大，请缩小查询范围。")
      if (
        pin.chart === "pie" &&
        (!pin.plan.group ||
          pin.plan.limit ||
          answer.total <= 0 ||
          answer.rows.some((r) => r.value < 0) ||
          !["sum", "count"].includes(answer.metric.agg))
      )
        throw fail("该查询不能保存为占比图。")
      if (pin.chart && !options(answer).includes(pin.chart)) throw fail("该结果不适合此图表。")
      const card: Card = {
        id: crypto.randomUUID(),
        dataset: data.id,
        name: pin.name,
        live: pin.live,
        answer: {
          ...answer,
          visual: pin.chart,
          chart:
            pin.chart === "bar" || pin.chart === "line" || pin.chart === "pie" || pin.chart === "number"
              ? pin.chart
              : answer.chart,
        },
        question: pin.question,
        created: Date.now(),
        version: data.version,
      }
      db.run("INSERT INTO pins VALUES(?,?,?,?,?)", [card.id, space, data.id, card.name, JSON.stringify(card)])
      meter.note(actor, "reuse")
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

  const handle = async (req: Request) => {
    const res = await route(req).catch((e: unknown) => {
      if (e instanceof Response) return e
      if (e instanceof QueryClarification) return json({ error: e.message, choices: e.choices }, 422)
      if (e instanceof z.ZodError)
        return fail(`输入格式有误，请检查 ${e.issues[0].path.join(" / ")} 的内容或长度。`)
      if (e instanceof Error && /[\u4e00-\u9fa5]/.test(e.message)) return fail(e.message)
      console.error("Request failed", new URL(req.url).pathname, e instanceof Error ? e.name : "unknown")
      return fail("服务处理失败，请检查数据或稍后再试。", 500)
    })
    res.headers.set("Cache-Control", "no-store")
    return res
  }
  return Object.assign(handle, { tick: reports.tick, gate: auth.gate })
}
