import { Database } from "bun:sqlite"
import assert from "node:assert/strict"
import { api } from "../server/api"
import { ask } from "../server/query"
import { seed } from "../server/seed"
import type { Result, Workspace } from "../shared/app"
import type { Session } from "../shared/session"

if (!Bun.argv.includes("--run-live")) throw Error("指定 --run-live 才会使用配置的模型额度。")
if (!process.env.CHATBI_MODEL_URL || !process.env.CHATBI_MODEL) throw Error("需要配置模型。")
// No network listener or production database. The only outbound requests use the operator's model settings.
process.env.CHATBI_AUTH_MODE = "local"
using db = new Database(":memory:")
const route = api(db)
let cookie = ""
let space = ""
async function run<T>(path: string, body?: object): Promise<T> {
  const r = await route(
    new Request(`http://localhost/api/${path}`, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", "X-ChatBI-Space": space, cookie },
      body: JSON.stringify(body),
    }),
  )
  if (!cookie) cookie = r.headers.get("set-cookie")?.split(";")[0] ?? ""
  if (!r.ok) throw new Error(`Synthetic check failed (HTTP ${r.status})`)
  return r.json()
}
space = (await run<Session>("auth/session")).space.id
const enabled = (await run<Workspace>("workspace")).providers ?? []
assert(enabled.length > 0)
for (const provider of enabled) {
  const input = { id: "retail", version: 1, provider }
  const strict = await ask(seed(), "今年各渠道销售额", undefined, { space, db, provider, mode: "model" })
  assert.equal(strict.rows.length, 5)
  assert(Math.abs(strict.total - 5261240.6) < 0.01)
  assert.equal(strict.source, "llm")
  const chat = await run<Result>("ask", { ...input, question: "如果今天是星期二，后天是星期几？请只回答星期几。" })
  const more = await run<Result>("ask", { ...input, thread: chat.thread, question: "再过一天呢？只说星期几。" })
  assert(chat.item.answer.summary.includes("四"))
  assert(more.item.answer.summary.includes("五"))
  const insight = await run<Result>("ask", { ...input, mode: "insight", question: "今年销售额同比量价分解" })
  const answer = insight.item.answer
  assert.equal(answer.cuts?.length, 3)
  assert(answer.cuts?.every((c) => Math.abs(c.items.reduce((s, r) => s + r.delta, 0) - 1060349.6) < 0.01))
  assert(answer.narrative?.markdown.includes("[F"))
  assert.equal(answer.narrative?.provider, provider)
  const checks = answer.narrative?.findings?.filter((item) => item.action)
  assert(checks?.length, "模型未生成可核查的分析建议")
  assert(checks.every((f) => answer.narrative?.evidence?.[f.fact - 1]))
  console.log(
    provider,
    "passed · query plan, conversation, deep analysis, evidence and 3 reconciled cuts",
    checks.length,
    "verified references",
  )
}
assert.equal((await run<{ calls: number }>("model-usage")).calls, enabled.length * 4)
