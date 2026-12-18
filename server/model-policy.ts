import type { Database } from "bun:sqlite"
import { z } from "zod"
import { budgetUsage, deploymentLimits, setBudget } from "./budget"
import type { Actor } from "./tenancy"

const toggle = z.strictObject({ allowRemote: z.boolean() })

export function modelPolicy(db: Database, audit: (actor: Actor, action: string, detail?: string) => void) {
  function current(space: string) {
    const usage = budgetUsage(space, db)
    const price = Number(Bun.env.CHATBI_MODEL_MAX_PER_MILLION)
    const url = Bun.env.CHATBI_MODEL_URL
    const endpoint = url && URL.canParse(url) ? new URL(url) : undefined
    const canEnableRemote = Boolean(
      deploymentLimits().allowRemote &&
        usage.limits.dailyCost > 0 &&
        usage.limits.dailyCalls > 0 &&
        Number.isFinite(price) &&
        price > 0 &&
        Bun.env.CHATBI_MODEL &&
        endpoint?.protocol === "https:" &&
        !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname),
    )
    return { ...usage, canEnableRemote }
  }
  function handle(req: Request, actor: Actor, body: unknown) {
    if (new URL(req.url).pathname !== "/api/model-usage") return
    if (actor.role !== "owner") throw Response.json({ error: "仅空间所有者可管理模型预算。" }, { status: 403 })
    if (req.method === "GET") return Response.json(current(actor.spaceId))
    if (req.method !== "POST") throw Response.json({ error: "不支持的操作。" }, { status: 405 })
    const { allowRemote } = toggle.parse(body)
    return db
      .transaction(() => {
        const data = current(actor.spaceId)
        if (allowRemote && !data.canEnableRemote)
          throw Response.json({ error: "部署未开放远端模型或额度不足，请联系管理员。" }, { status: 403 })
        setBudget(actor.spaceId, { ...data.limits, allowRemote }, db)
        if (data.limits.allowRemote !== allowRemote)
          audit(actor, allowRemote ? "开启空间远端模型" : "关闭空间远端模型")
        return Response.json(current(actor.spaceId))
      })
      .immediate()
  }
  return { handle }
}
