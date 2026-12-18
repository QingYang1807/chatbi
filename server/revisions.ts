import type { Database } from "bun:sqlite"
import { z } from "zod"
import type { Dataset } from "../shared/app"
import type { Actor, tenancy } from "./tenancy"
import { modelVersions } from "./model-versions"
import { commitSnapshot, previewUpdate, type Current } from "./snapshots"
import { fromSheet, metricSchema, sheetSchema } from "./import"
import { postgres } from "./connectors/postgres"
import { manifest, previewBundle } from "./ossie"

type Loaded = Current & { updated: number }
type Context = {
  path: string
  req: Request
  body: unknown
  actor: Actor
  auth: Pick<ReturnType<typeof tenancy>, "require" | "audit">
  load: (space: string, id: string, version?: number) => Loaded
  preview: (data: Loaded) => Dataset
  save: Parameters<ReturnType<typeof modelVersions>["publishRevision"]>[4]
}
const id = z.string().min(1).max(60)
const version = z.int().positive()
const target = z.object({ id, version })
const yaml = z.string().min(1).max(500000)
const bundle = z.object({ model: yaml, ontology: yaml.optional(), mapping: yaml.optional() }).strict()
const link = z.object({ from: id.optional(), field: id, key: id, source: id, version: version.optional() })
const update = z.object({ batch: sheetSchema, mode: z.enum(["append", "replace", "upsert"]) })
const change = z.union([z.object({ metric: metricSchema }), z.object({ files: bundle }), z.object({ link })])

export function revisions(db: Database) {
  const versions = modelVersions(db)
  async function route(c: Context) {
    if (c.req.method !== "POST") return Response.json({ error: "请用 POST 提交版本请求。" }, { status: 405 })
    const actor = c.auth.require(c.req, "write")
    const space = actor.spaceId
    if (c.path === "revisions/manifest") return Response.json(manifest)
    const input = target.parse(c.body)
    const data = c.load(space, input.id, input.version)
    const model = data.model
    const url = process.env.CHATBI_PG_URL
    const schema = process.env.CHATBI_PG_SCHEMA
    const configured = actor.role === "owner" && space === process.env.CHATBI_PG_SPACE && !!schema && !!url
    if (c.path === "revisions/history") return Response.json(versions.history(actor, data, configured))
    if (["revisions/tables", "revisions/describe", "revisions/postgres", "revisions/refresh"].includes(c.path)) {
      if (!configured || !url || !schema)
        throw Response.json({ error: "当前空间未启用 PostgreSQL，或缺少所有者权限。" }, { status: 403 })
      const connection = postgres({ url, schema }, c.req.signal)
      function check() {
        const latest = c.auth.require(c.req, "owner")
        if (
          latest.userId !== actor.userId ||
          latest.spaceId !== space ||
          latest.revision !== actor.revision ||
          c.req.signal.aborted
        )
          throw Response.json({ error: "会话已变化，请重新连接。" }, { status: 409 })
        c.load(space, input.id, input.version)
      }
      try {
        if (c.path === "revisions/tables") {
          const tables = await connection.listTables()
          check()
          return Response.json(tables)
        }
        if (c.path === "revisions/refresh") {
          const preview = await connection.refresh(data)
          check()
          return Response.json(
            versions.stage(
              actor,
              data,
              commitSnapshot(preview, input.version),
              "snapshot.postgres",
              `重新读取 PostgreSQL · 全量替换 ${preview.quality.input} 行`,
            ),
          )
        }
        const selection = z.object({ table: z.string().min(1).max(63) }).parse(c.body)
        if (c.path === "revisions/describe") {
          const columns = await connection.describe(selection.table)
          check()
          return Response.json(columns)
        }
        const batch = await connection.readOnlyQuery(selection.table)
        check()
        const next = fromSheet(sheetSchema.parse(batch))
        if (!next.source) throw new Error("读取 PostgreSQL 元数据失败。")
        next.source.postgres = selection.table
        return c.save(next, crypto.randomUUID(), 1, "snapshot.postgres")
      } catch (error) {
        if (c.path === "revisions/refresh" && !(error instanceof Response)) {
          check()
          failed(error)
        }
        throw error
      } finally {
        await connection.close()
      }
    }
    function failed(error: unknown) {
      const message =
        error instanceof Error && /[\u4e00-\u9fa5]/.test(error.message)
          ? error.message
          : "批次格式无效，请检查列、行数和数据类型。"
      db.run("INSERT OR REPLACE INTO refresh_failures VALUES(?,?,?,?)", [space, input.id, Date.now(), message])
    }
    if (c.path === "revisions/read" || c.path === "revisions/restore") {
      const selection = z.object({ from: version }).parse(c.body)
      const old = versions.read(actor, data, selection.from)
      if (c.path === "revisions/read") return Response.json(c.preview({ ...data, ...old }))
      return Response.json(
        versions.stage(actor, data, old.model, "model.restore", `恢复 v${selection.from} 的数据、口径和更新水位`),
      )
    }
    if (c.path === "revisions/preview") {
      const request = change.parse(c.body)
      if ("files" in request)
        return Response.json(
          versions.stage(actor, data, previewBundle(request.files, model, actor), "model.publish"),
        )
      if ("metric" in request) {
        const metric = request.metric
        const metrics = model.metrics.some((m) => m.id === metric.id)
          ? model.metrics.map((m) => (m.id === metric.id ? metric : m))
          : [...model.metrics, metric]
        return Response.json(versions.stage(actor, data, { ...model, metrics }, "metric.publish"))
      }
      const target = request.link
      if (target.source === data.id) throw new Error("请选择另一份数据源作为维度。")
      const dimension = c.load(space, target.source, target.version)
      const table = { ...dimension.model.tables[0], id: `dim_${model.tables.length + 1}`, key: target.key }
      const edge = { from: target.from ?? model.tables[0].id, field: target.field, to: table.id, key: target.key }
      const next = { ...model, tables: [...model.tables, table], relations: [...model.relations, edge] }
      return Response.json(
        versions.stage(
          actor,
          data,
          next,
          "model.link",
          `复制 ${dimension.model.name} v${dimension.version} 的数据快照`,
        ),
      )
    }
    if (c.path === "revisions/update") {
      try {
        if (model.source?.postgres || data.id === "retail") throw new Error("请选择已上传的文件数据源。")
        const request = update.parse(c.body)
        const preview = previewUpdate(data, request.batch, request.mode)
        const action = { append: "追加", replace: "替换", upsert: "按主键合并" }[request.mode]
        return Response.json(
          versions.stage(
            actor,
            data,
            commitSnapshot(preview, input.version),
            `snapshot.${request.mode}`,
            `${action} · 本批次 ${preview.quality.input} 行`,
          ),
        )
      } catch (error) {
        failed(error)
        throw error
      }
    }
    const preview = z.object({ previewId: id }).parse(c.body)
    return db.transaction(() => {
      const current = c.load(space, input.id, input.version)
      if (c.path === "revisions/publish")
        return versions.publishRevision(preview.previewId, input.version, actor, current, c.save)
      if (c.path === "revisions/propose") versions.propose(actor, current, preview.previewId)
      if (c.path === "revisions/reject") versions.reject(actor, current, preview.previewId)
      if (!["revisions/propose", "revisions/reject"].includes(c.path))
        return Response.json({ error: "接口不存在。" }, { status: 404 })
      c.auth.audit(
        actor,
        c.path === "revisions/reject" ? "驳回版本" : "提交审核",
        `${model.name} · 基于 v${data.version}`,
      )
      return Response.json({ ok: true })
    })()
  }
  return { record: versions.record, authorize: versions.authorize, route }
}
