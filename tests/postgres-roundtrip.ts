// Invoked by postgres.test.ts in a clean child process with generated test-only configuration.
import assert from "node:assert/strict"
import { Database } from "bun:sqlite"
import { SQL } from "bun"
import { api } from "../server/api"
import type { Session } from "../shared/session"
import type { Dataset } from "../shared/app"
import type { ColumnInfo, RevisionPreview } from "../shared/revisions"
import { execute } from "../server/query"

const testUrl = process.env.CHATBI_TEST_PG_ADMIN ?? ""
assert(testUrl.startsWith("postgresql://chatbi:") && testUrl.includes("@127.0.0.1:"))
using db = new Database(":memory:", { strict: true })
const route = api(db)
let cookie = ""
async function call<T>(path: string, body?: unknown, status = 200): Promise<T> {
  const response = await route(
    new Request(`http://localhost/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  )
  const data = await response.json()
  assert.equal(response.status, status, path)
  assert(!JSON.stringify(data).includes("postgresql://"))
  const session = response.headers.get("Set-Cookie")
  if (session) cookie = session.split(";")[0]
  return data
}

const user = await call<Session>("auth/session")
const target = { id: "retail", version: 1 }
await call("revisions/tables", target, 403)
process.env.CHATBI_PG_SPACE = user.space.id
assert.deepEqual(await call<string[]>("revisions/tables", target), ["freight"])
const input = { ...target, table: "freight" }
assert.equal((await call<ColumnInfo[]>("revisions/describe", input)).length, 3)
await call("revisions/postgres", { ...target, table: "private_data" }, 400)
const data = await call<Dataset>("revisions/postgres", input)
assert.equal(data.model.source?.postgres, "freight")
const refresh = { id: data.id, version: data.version }
const admin = new SQL(testUrl)
try {
  await admin`INSERT INTO biz.freight VALUES ('004','2026-01-12',4.5)`
  const preview = await call<RevisionPreview>("revisions/refresh", refresh)
  assert.equal(preview.trials[0].before, 50.5)
  assert.equal(preview.trials[0].after, 55)
  const latest = await call<Dataset>("revisions/publish", { ...refresh, previewId: preview.id })
  assert.equal(latest.version, 2)
  assert.equal(execute(latest.model, { metric: "sum_c3", filters: [] }).total, 55)
} finally {
  await admin.close()
}
