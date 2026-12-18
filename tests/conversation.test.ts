import { Database } from "bun:sqlite"
import { test, expect } from "bun:test"
import { api } from "../server/api"
import type { Result, Conversation } from "../shared/app"

function open(db: Database) {
  const handle = api(db)
  let cookie = ""
  return async function request<T>(path: string, body?: unknown, status = 200): Promise<T> {
    const res = await handle(
      new Request(`http://localhost/api/${path}`, {
        method: body ? "POST" : "GET",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    )
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie
    const data = await res.json()
    expect(res.status, JSON.stringify(data).slice(0, 160)).toBe(status)
    return data
  }
}
test("explicit parents, undo and branch activation persist separately; retries replay one answer", async () => {
  using db = new Database(":memory:", { strict: true })
  const client = open(db)
  await client("auth/session")
  const q = { id: "retail", version: 1, question: "今年华东天猫销售额", requestId: crypto.randomUUID() }
  const first = await client<Result>("ask", q)
  expect(await client<Result>("ask", q)).toEqual(first)
  expect(first.item.parent).toBeNull()
  const next = { id: q.id, version: 1, thread: first.thread, parent: first.item.id }
  const second = await client<Result>("ask", { ...next, question: "按月看" })
  expect(second.item.answer.plan.filters).toHaveLength(2)
  const another = await client<Result>("ask", { ...next, question: "只看京东" })
  expect(another.item.parent).toBe(first.item.id)
  expect(another.item.answer.plan.filters.map((f) => f.value).sort()).toEqual(["京东", "华东"].sort())
  const active = await client<Conversation>(`conversation?id=${first.thread}`)
  expect(active.trail.map((e) => e.id)).toEqual([first.item.id, another.item.id])
  expect(active.nodes).toHaveLength(3)
  await client("thread/activate", { id: first.thread, entry: second.item.id })
  const restored = open(db)
  await restored("auth/session")
  await restored(`conversation?id=${first.thread}`, undefined, 404)
  const back = await client<Conversation>(`conversation?id=${first.thread}`)
  expect(back.trail.at(-1)?.id).toBe(second.item.id)
  await client("ask", { ...next, question: "按月看", parent: "bogus" }, 404)
  const other = await client<Result>("ask", { id: q.id, version: 1, question: "销售额" })
  await client("ask", { ...next, question: "按月看", parent: other.item.id }, 404)
  await client("ask", { ...q, question: "订单量" }, 409)
})

test("a continued preview replays the same parent and does not bill twice", async () => {
  using db = new Database(":memory:", { strict: true })
  const client = open(db)
  await client("auth/session")
  const first = await client<Result>("ask", {
    id: "retail",
    version: 1,
    question: "今年各渠道销售额占比",
    preview: true,
  })
  const q = {
    id: "retail",
    version: 1,
    requestId: crypto.randomUUID(),
    question: "只看京东",
    previous: first.item.answer.plan,
    startQuestion: first.item.question,
  }
  const saved = await client<Result>("ask", q)
  expect(saved.item.parent).toBeString()
  expect(await client<Result>("ask", q)).toEqual(saved)
  expect((await client<{ used: number }>("usage")).used).toBe(1)
})

test("linear snapshots without parent fields survive migration and branching", async () => {
  using db = new Database(":memory:", { strict: true })
  const client = open(db)
  await client("auth/session")
  const first = await client<Result>("ask", { id: "retail", version: 1, question: "今年华东销售额" })
  const second = await client<Result>("ask", {
    id: "retail",
    version: 1,
    thread: first.thread,
    question: "只看天猫",
  })
  db.run("UPDATE entries SET snapshot=json_remove(snapshot,'$.parent','$.status')")
  db.run("DELETE FROM thread_heads")
  const tree = await client<Conversation>(`conversation?id=${first.thread}`)
  expect(tree.nodes[1].parent).toBe(first.item.id)
  expect(tree.trail.at(-1)?.id).toBe(second.item.id)
  await client("thread/activate", { id: first.thread, entry: first.item.id })
  const branch = await client<Result>("ask", {
    id: "retail",
    version: 1,
    thread: first.thread,
    question: "只看京东",
  })
  expect(branch.item.parent).toBe(first.item.id)
  expect((await client<Conversation>(`conversation?id=${first.thread}`)).nodes.length).toBe(3)
})
