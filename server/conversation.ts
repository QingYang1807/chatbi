import type { Database } from "bun:sqlite"
import type { Conversation, ConversationNode, Entry, Result } from "../shared/app"
import type { Actor } from "./tenancy"

// A branch is a path of immutable answers. Only the user's active tip moves.
export function conversations(db: Database) {
  db.exec(`
   CREATE TABLE IF NOT EXISTS thread_heads (
     thread TEXT PRIMARY KEY REFERENCES threads ON DELETE CASCADE,
     entry TEXT NOT NULL REFERENCES entries ON DELETE CASCADE
   );
   CREATE TABLE IF NOT EXISTS query_receipts (
     space TEXT NOT NULL, user TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL,
     entry TEXT NOT NULL REFERENCES entries ON DELETE CASCADE, PRIMARY KEY(space,user,request)
   );
   CREATE INDEX IF NOT EXISTS receipt_entry ON query_receipts(entry);
 `)
  function find(thread: string, entry?: string | null) {
    if (entry === null) return
    const found = entry
      ? db
          .query<{ snapshot: string }, [string, string]>("SELECT snapshot FROM entries WHERE thread=? AND id=?")
          .get(thread, entry)
      : db
          .query<{ snapshot: string }, [string, string]>(`SELECT snapshot FROM entries WHERE thread=?
      ORDER BY (id=(SELECT entry FROM thread_heads WHERE thread=?)) DESC,rowid DESC LIMIT 1`)
          .get(thread, thread)
    if (!found && entry) throw Response.json({ error: "找不到这条问题，请刷新对话。" }, { status: 404 })
    if (found) return JSON.parse(found.snapshot) as Entry
  }
  function activate(thread: string, id: string) {
    find(thread, id)
    db.run("INSERT INTO thread_heads VALUES (?,?) ON CONFLICT(thread) DO UPDATE SET entry=excluded.entry", [
      thread,
      id,
    ])
    db.run("UPDATE threads SET updated=? WHERE id=?", [Date.now(), thread])
  }
  function read(thread: string): Conversation {
    // Older linear histories have no parent field. Derive it without rewriting their snapshots.
    const nodes = db
      .query<ConversationNode, [string]>(`
     SELECT id, json_extract(snapshot,'$.question') AS question, json_extract(snapshot,'$.version') AS version,
     CASE WHEN json_type(snapshot,'$.parent') IS NULL THEN lag(id) OVER (ORDER BY rowid)
     ELSE json_extract(snapshot,'$.parent') END AS parent FROM entries WHERE thread=? ORDER BY rowid`)
      .all(thread)
    const parents = new Map(nodes.map((n) => [n.id, n.parent]))
    const trail: Entry[] = []
    for (let e = find(thread); e && trail.length < 100; e = find(thread, parents.get(e.id) ?? null))
      trail.unshift(e)
    return { nodes, trail }
  }
  function replay(actor: Actor, request: string, fingerprint: string): Result | undefined {
    const row = db
      .query<{ thread: string; snapshot: string; fingerprint: string }, [string, string, string]>(`
     SELECT e.thread,e.snapshot,r.fingerprint FROM query_receipts r JOIN entries e ON r.entry=e.id
     WHERE r.space=? AND r.user=? AND r.request=?`)
      .get(actor.spaceId, actor.userId, request)
    if (!row) return
    if (row.fingerprint !== fingerprint)
      throw Response.json({ error: "请求编号已用于另一条问题。" }, { status: 409 })
    return { thread: row.thread, item: JSON.parse(row.snapshot) }
  }
  function add(thread: string, item: Entry) {
    db.run("INSERT INTO entries VALUES(?,?,?)", [item.id, thread, JSON.stringify(item)])
    activate(thread, item.id)
  }
  return { find, activate, read, replay, add }
}
