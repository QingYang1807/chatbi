import assert from "node:assert/strict"
import { Database } from "bun:sqlite"
import { api } from "../server/api"
import type { Dataset, Result, Workspace } from "../shared/app"

if (!Bun.argv.includes("--run-live") || !Bun.env.CHATBI_DIRECTORY_SOCKET)
  throw new Error("需要显式启用 --run-live 和专用本机套接字。")
if (Bun.env.CHATBI_AUTH_MODE !== "local") throw new Error("此检查只运行于隔离内存库。")
using db = new Database(":memory:")
const route = api(db)
let cookie = ""
async function call<T>(path: string, body?: object): Promise<T> {
  const response = await route(
    new Request(`http://localhost/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", cookie },
      body: body ? JSON.stringify(body) : undefined,
    }),
  )
  cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? cookie
  const data = await response.json()
  if (!response.ok) throw new Error(`${path} HTTP ${response.status} · ${data.error}`)
  return data
}
await call("auth/session")
await call("auth/register", { email: "discovery@example.test", name: "验收", password: "isolated-test-pass-2026" })
const workspace = await call<Workspace>("workspace")
assert(workspace.directorySearch)
const result = await call<Result>("ask", {
  id: "retail",
  version: 1,
  mode: "web",
  question: Bun.argv.includes("--exhibitors")
    ? "找美国木工设备展会名录，例如 IWF 的公开展商名单"
    : "找美国木工设备行业协会的公开会员名录，例如 AWFS 会员目录",
})
const answer = result.item.answer
assert.equal(answer.publicData?.query.provider, "tradescope")
assert(answer.publicData.sources.length > 0)
const category = Bun.argv.includes("--exhibitors") ? "展会名录" : "行业协会"
assert(answer.publicData.sources.every((s) => s.category === category))
assert(answer.publicData.sources.every((s) => s.url.startsWith("https://") && !!s.note && !!s.category))
const data = await call<Dataset>("public-save", { thread: result.thread, entry: result.item.id })
assert.equal(Object.values(data.counts)[0], answer.publicData.sources.length)
const grouped = await call<Result>("ask", { id: data.id, version: 1, mode: "data", question: "按分类统计记录数" })
assert.equal(grouped.item.answer.total, answer.publicData.sources.length)
assert.equal(
  grouped.item.answer.rows.reduce((n, r) => n + r.value, 0),
  answer.publicData.sources.length,
)
console.log(
  JSON.stringify(
    {
      sources: answer.publicData.sources.map((s) => ({ name: s.name, url: s.url, category: s.category })),
      categorized: grouped.item.answer.rows,
      total: answer.publicData.sources.length,
    },
    null,
    2,
  ),
)
