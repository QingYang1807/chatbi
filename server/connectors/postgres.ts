import { SQL, type TransactionSQL } from "bun"
import type { ColumnInfo, Sheet } from "../../shared/revisions"
import type { Cell } from "../../shared/model"
import { previewUpdate, type Current } from "../snapshots"

type Config = { url: string; schema: string }
const identifier = /^[\p{L}_][\p{L}_\p{N}]{0,62}$/u
const types = new Set([
  "integer",
  "smallint",
  "bigint",
  "numeric",
  "double precision",
  "real",
  "text",
  "character",
  "character varying",
  "date",
  "uuid",
  "boolean",
])
function value(raw: unknown): Cell {
  if (raw === null || typeof raw === "number" || typeof raw === "string") return raw
  if (raw instanceof Date) return raw.toISOString().slice(0, 10)
  if (typeof raw === "boolean" || typeof raw === "bigint") return String(raw)
  throw new Error("表内包含暂不支持的类型。")
}

export function postgres(config: Config, signal?: AbortSignal) {
  if (
    !identifier.test(config.schema) ||
    /^(pg_|information_schema$)/i.test(config.schema) ||
    !/^postgres(ql)?:\/\//i.test(config.url)
  )
    throw new Error("请检查服务端 PostgreSQL 地址和业务 schema。")
  const sql = new SQL(config.url, { max: 1, connectionTimeout: 4 })
  const schema = config.schema
  let running: { cancel: () => unknown } | undefined
  let cancelled = false
  function cancel() {
    cancelled = true
    running?.cancel()
  }
  async function transaction<T>(task: (tx: TransactionSQL) => Promise<T>): Promise<T> {
    cancelled = signal?.aborted ?? false
    if (cancelled) throw new Error("查询已取消。")
    signal?.addEventListener("abort", cancel, { once: true })
    const result = await sql
      .begin("isolation level repeatable read, read only", async (tx) => {
        await tx`SET LOCAL statement_timeout = '6s'`
        await tx`SET LOCAL TIME ZONE 'UTC'`
        return task(tx)
      })
      .catch((error) => {
        if (cancelled) throw new Error("查询已取消。")
        if (error instanceof Error && error.message.startsWith("业务表")) throw error
        throw new Error("PostgreSQL 读取失败，请检查连接、权限、数据类型或查询超时。")
      })
      .finally(() => {
        signal?.removeEventListener("abort", cancel)
        running = undefined
      })
    if (cancelled) throw new Error("查询已取消。")
    return result as T
  }
  async function listTables() {
    return transaction(async (tx) => {
      const rows = await tx<{ table_name: string }[]>`SELECT table_name FROM information_schema.tables
        WHERE table_schema=${schema} AND table_type='BASE TABLE' ORDER BY table_name`
      return rows.map((r) => r.table_name).filter((t) => identifier.test(t))
    })
  }
  async function columns(tx: TransactionSQL, table: string) {
    if (!identifier.test(table)) throw new Error("业务表名称不受支持。")
    const fields = await tx<
      ColumnInfo[]
    >`SELECT c.column_name AS name,c.data_type AS type FROM information_schema.columns c
      JOIN information_schema.tables t USING(table_schema,table_name)
      WHERE table_schema=${schema} AND table_name=${table} AND t.table_type='BASE TABLE' ORDER BY c.ordinal_position`
    if (!fields.length) throw new Error("业务表不存在或不可读。")
    if (fields.length > 100 || fields.some((f) => !types.has(f.type) || f.name.trim() !== f.name))
      throw new Error("业务表需要最多 100 列，请只保留数值、文本、UUID、日期或布尔值列。")
    return fields
  }
  function describe(table: string) {
    return transaction((tx) => columns(tx, table))
  }
  function readOnlyQuery(table: string): Promise<Sheet> {
    return transaction(async (tx) => {
      const fields = await columns(tx, table)
      if (cancelled) throw new Error("查询已取消。")
      // Both names are approved identifiers, no SQL text comes from the client.
      const query = tx<unknown[][]>`SELECT * FROM ${tx(schema)}.${tx(table)} LIMIT 50001`.values()
      running = query
      const rows = await query
      if (rows.length > 50000 || !rows.length) throw new Error("业务表应为 1 至 50000 行。")
      return { name: table, columns: fields.map((f) => f.name), rows: rows.map((row) => row.map(value)) }
    })
  }
  async function refresh(current: Current) {
    const table = current.model.source?.postgres
    if (!table) throw new Error("该数据源未绑定 PostgreSQL 表。")
    return previewUpdate(current, await readOnlyQuery(table), "replace")
  }
  return { listTables, describe, readOnlyQuery, cancel, refresh, close: () => sql.close({ timeout: 1 }) }
}
