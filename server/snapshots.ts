import type { Model } from "../shared/model"
import type { Mode, Sheet } from "../shared/revisions"
import { fingerprint, profileSheet, requireValid } from "./import"
import { validateModel } from "./ossie"

export type Current = { id: string; version: number; model: Model }
export function previewUpdate(current: Current, batch: Sheet, mode: Mode) {
  const source = current.model.source
  const root = current.model.tables[0]
  const headers = source?.headers ?? root.fields.map((field) => field.label)
  const hash = fingerprint(batch)
  if (source?.batches.includes(hash)) throw new Error("该批次已成功处理，无需重复提交。")
  if (batch.columns.length !== headers.length || batch.columns.some((col, index) => col !== headers[index]))
    throw new Error(`列名或顺序已变更，预期列为「${headers.join("、")}」。请修正表头或新建数据源。`)
  const expected = headers.map(
    (_, index) => root.fields.find((f) => f.id === `c${index + 1}`) ?? root.fields[index],
  )
  const profile = profileSheet(batch, expected)
  requireValid(profile)
  const rows = profile.rows.map((row) => Object.fromEntries(expected.map((f, i) => [f.id, row[i]])))
  const key = root.key
  if (mode === "upsert" && !key) throw new Error("按键更新需要唯一主键，请先在语义模型中配置。")
  const incoming = key ? new Set(rows.map((r) => r[key])) : new Set()
  if (key && (incoming.size !== rows.length || incoming.has(null))) throw new Error("批次内主键重复或为空。")
  const existing =
    mode === "replace" ? [] : mode === "upsert" && key ? root.rows.filter((r) => !incoming.has(r[key])) : root.rows
  const combined = [...existing, ...rows]
  if (combined.length > 50000) throw new Error("更新后超过 5 万行，请拆分数据源。")
  // Only the staged model carries the next watermark. The live row changes in the publication transaction.
  const quality = { input: profile.input, valid: profile.valid, rejected: 0, empty: profile.empty }
  const model: Model = {
    ...current.model,
    source: {
      ...source,
      headers,
      watermark: hash,
      batches: mode === "replace" ? [hash] : [...(source?.batches ?? []), hash],
      refreshed: Date.now(),
      quality,
    },
    tables: [{ ...root, rows: combined }, ...current.model.tables.slice(1)],
  }
  validateModel(model)
  return { model, version: current.version, fingerprint: hash, quality, mode }
}

export function commitSnapshot(preview: ReturnType<typeof previewUpdate>, expectedVersion: number): Model {
  if (preview.version !== expectedVersion) throw new Error("数据版本已变化，请重新预览。")
  return preview.model
}
