import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { fromSheet, profileSheet } from "../server/import"
import { commitSnapshot, previewUpdate } from "../server/snapshots"
import { api } from "../server/api"
import type { Dataset } from "../shared/app"
import type { RevisionPreview, History } from "../shared/revisions"

const columns = ["订单编号", "日期", "销售额"]
const first = {
  name: "账单",
  columns,
  rows: [
    ["001", "2025-01-02", "¥1,250.50"],
    ["002", "2025-01-03", null],
  ],
}
const batch = { ...first, rows: [["003", "2026-03-01", 22]] }
test("文件剖析保留前导零、空值并识别人民币千分位，异常日期和坏行阻止提交", () => {
  const clean = fromSheet(first)
  expect(clean.tables[0].rows).toEqual([
    { c1: "001", c2: "2025-01-02", c3: 1250.5 },
    { c1: "002", c2: "2025-01-03", c3: null },
  ])
  const dirty = {
    ...first,
    rows: [...first.rows, ["003", "04/05/26", "¥12,44"], ["004", "2026-02-31", "10"], ["005"]],
  }
  const profile = profileSheet(dirty)
  expect(profile.valid).toBe(2)
  expect(profile.rejected).toBe(3)
  expect(profile.valid + profile.rejected).toBe(dirty.rows.length)
  expect(() => fromSheet(dirty)).toThrow()
  expect(() => fromSheet({ ...first, columns: ["编号", "编号", "金额"] })).toThrow("同名")
})

test("增量更新只在提交时变更水位，追加重复键失败，按键合并和全量替换保留口径", () => {
  const initial = { id: "a", version: 1, model: fromSheet(first) }
  const change = previewUpdate(initial, batch, "append")
  expect(initial.model.tables[0].rows.length).toBe(2)
  expect(() => commitSnapshot(change, 2)).toThrow("版本")
  const next = commitSnapshot(change, 1)
  expect(next.tables[0].rows.length).toBe(3)
  expect(next.source?.watermark).toBe(change.fingerprint)
  expect(() => previewUpdate({ ...initial, model: next }, batch, "append")).toThrow("批次")
  const correction = { ...batch, rows: [["003", "2026-03-01", 55]] }
  expect(() => previewUpdate({ ...initial, model: next }, correction, "append")).toThrow("主键")
  expect(
    commitSnapshot(previewUpdate({ ...initial, model: next }, correction, "upsert"), 1).tables[0].rows[2].c3,
  ).toBe(55)
  expect(() => previewUpdate(initial, { ...batch, columns: ["订单编号", "日期", "收入"] }, "replace")).toThrow(
    "列",
  )
})

test("中断、重复批次、回退旧快照和恢复刷新在 SQLite 中保持一致", async () => {
  using db = new Database(":memory:", { strict: true })
  const route = api(db)
  let cookie = ""
  async function call<T>(path: string, body?: unknown, status = 200): Promise<T> {
    const res = await route(
      new Request(`${process.env.CHATBI_ORIGIN || "http://localhost"}/api/${path}`, {
        method: body ? "POST" : "GET",
        headers: { cookie, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    )
    const data = await res.json()
    expect(res.status, data.error).toBe(status)
    cookie = res.headers.get("Set-Cookie")?.split(";")[0] ?? cookie
    return data
  }
  await call("auth/session")
  const data = await call<Dataset>("import", first)
  const update = { id: data.id, version: 1, batch, mode: "append" }
  await call("revisions/update", update)
  expect((await call<Dataset>(`dataset?id=${data.id}`)).counts.data).toBe(2)
  const staged = await call<RevisionPreview>("revisions/update", update)
  const published = await call<Dataset>("revisions/publish", { ...update, previewId: staged.id })
  expect(published.counts.data).toBe(3)
  await call("revisions/update", { ...update, version: 2 }, 400)
  const fail = await call<History>("revisions/history", { ...update, version: 2 })
  expect(fail.failure?.message).toContain("批次")
  const restore = await call<RevisionPreview>("revisions/restore", { ...update, version: 2, from: 1 })
  const reverted = await call<Dataset>("revisions/publish", { ...update, version: 2, previewId: restore.id })
  expect(reverted.counts.data).toBe(2)
  const retry = await call<RevisionPreview>("revisions/update", { ...update, version: 3 })
  expect(
    (await call<Dataset>("revisions/publish", { ...update, version: 3, previewId: retry.id })).counts.data,
  ).toBe(3)
})
