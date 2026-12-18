import type { Database } from "bun:sqlite"
import { z } from "zod"

export const changeSchema = z.object({
  id: z.string().trim().min(1).max(100),
  space: z.string().min(1),
  sequence: z.number().int().positive(),
  plan: z.enum(["free", "team", "cancelled"]),
})
type Change = z.infer<typeof changeSchema>
const limits = { free: 100, team: 2000, cancelled: 0 }

export function entitlements(db: Database) {
  db.run(`CREATE TABLE IF NOT EXISTS pilot_changes(
    space TEXT NOT NULL REFERENCES spaces(id),
    event_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    plan TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY(space,event_id),
    UNIQUE(space,sequence)
  )`)
  function entitlement(space: string, feature: "query") {
    const current = db
      .query<Pick<Change, "plan" | "sequence">, [string]>(
        "SELECT plan,sequence FROM pilot_changes WHERE space=? ORDER BY sequence DESC LIMIT 1",
      )
      .get(space)
    const plan = current?.plan ?? "free"
    return {
      plan,
      feature,
      limit: limits[plan],
      source: current ? "本地沙箱" : "试点默认额度",
      sequence: current?.sequence ?? 0,
    }
  }
  function apply(event: Change) {
    const data = changeSchema.parse(event)
    return db
      .transaction(() => {
        const exists = db
          .query<Pick<Change, "sequence" | "plan">, [string, string]>(
            "SELECT sequence,plan FROM pilot_changes WHERE space=? AND event_id=?",
          )
          .get(data.space, data.id)
        if (exists) {
          if (exists.plan !== data.plan || exists.sequence !== data.sequence)
            throw Response.json({ error: "本地事件编号已被使用。" }, { status: 409 })
          return false
        }
        if (data.sequence <= entitlement(data.space, "query").sequence)
          throw Response.json({ error: "套餐变更已过期，请刷新。" }, { status: 409 })
        db.run("INSERT INTO pilot_changes(space,event_id,sequence,plan,at) VALUES(?,?,?,?,?)", [
          data.space,
          data.id,
          data.sequence,
          data.plan,
          Date.now(),
        ])
        return true
      })
      .immediate()
  }
  return { entitlement, apply }
}
