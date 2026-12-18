import { Database } from "bun:sqlite"
import { z } from "zod"

const schema = z.strictObject({
  dailyCalls: z.int().nonnegative(),
  dailyCost: z.number().nonnegative(),
  allowRemote: z.boolean(),
  context: z.int().positive(),
})
type Limits = z.infer<typeof schema>
const defaults: Limits = { dailyCalls: 200, dailyCost: 0, context: 4096, allowRemote: false }
const local = configureBudgets(new Database(":memory:"))

export function configureBudgets(db: Database) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS model_limits (space TEXT PRIMARY KEY,limits TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS model_usage (
   id INTEGER PRIMARY KEY,space TEXT NOT NULL,day TEXT NOT NULL,model TEXT NOT NULL,
   tokens INTEGER NOT NULL,cost REAL NOT NULL,cost_source TEXT NOT NULL,status TEXT NOT NULL,
   elapsed_ms REAL NOT NULL DEFAULT 0,retries INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS usage_by_space_day ON model_usage(space,day);
  `)
  return db
}

export function setBudget(space: string, limits: Limits, db = local) {
  db.run("INSERT OR REPLACE INTO model_limits(space,limits) VALUES (?,?)", [
    space,
    JSON.stringify(schema.parse(limits)),
  ])
}

export function deploymentLimits() {
  const env = process.env.CHATBI_MODEL_LIMITS
  return env ? schema.parse(JSON.parse(env)) : defaults
}
export function budgetUsage(space: string, db = local) {
  const row = db.query<{ limits: string }, [string]>("SELECT limits FROM model_limits WHERE space=?").get(space)
  const limits = deploymentLimits()
  const cap = row ? schema.parse(JSON.parse(row.limits)) : limits
  const usage = db
    .query<{ calls: number; tokens: number; cost: number }, [string]>(
      `SELECT COUNT(*) calls,COALESCE(SUM(tokens),0) tokens,COALESCE(SUM(cost),0) cost FROM model_usage WHERE space=? AND day=date('now')`,
    )
    .get(space)
  return {
    limits: {
      allowRemote: limits.allowRemote && cap.allowRemote,
      dailyCalls: Math.min(limits.dailyCalls, cap.dailyCalls),
      dailyCost: Math.min(limits.dailyCost, cap.dailyCost),
      context: Math.min(limits.context, cap.context),
    },
    calls: usage?.calls ?? 0,
    tokens: usage?.tokens ?? 0,
    cost: usage?.cost ?? 0,
  }
}

type Estimate = { model: string; tokens: number; cost: number; remote: boolean }
export function authorizeBudget(space: string, estimate: Estimate, db = local) {
  const id = db
    .transaction(() => {
      const usage = budgetUsage(space, db)
      if (estimate.remote && !usage.limits.allowRemote) throw new Error("此空间禁止向远程模型发送问题。")
      if (
        !Number.isFinite(estimate.cost) ||
        estimate.cost < 0 ||
        usage.cost + estimate.cost > usage.limits.dailyCost
      )
        throw new Error("超出今日模型费用预算。")
      if (estimate.tokens > usage.limits.context || estimate.tokens <= 0)
        throw new Error("问题和目录超过模型上下文预算。")
      if (usage.calls >= usage.limits.dailyCalls)
        throw new Error("今日模型调用已达空间限额，请使用精确指标名提问。")
      return db.run(
        "INSERT INTO model_usage(space,day,model,tokens,cost,cost_source,status) VALUES (?,date('now'),?,?,?,'reserved','pending')",
        [space, estimate.model, estimate.tokens, estimate.cost],
      ).lastInsertRowid
    })
    .immediate()
  return {
    finish(result: { elapsedMs: number; tokens: number; cost: number; costSource: string; status: string }) {
      db.run(
        "UPDATE model_usage SET elapsed_ms=?,tokens=?,cost=?,cost_source=?,status=? WHERE id=? AND status='pending'",
        [result.elapsedMs, result.tokens, result.cost, result.costSource, result.status, id],
      )
    },
  }
}
