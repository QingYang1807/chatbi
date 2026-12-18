import { options } from "../shared/visual"
import type { Database } from "bun:sqlite"
import type { Card } from "../shared/app"
import type { Model } from "../shared/model"
import type { Actor } from "./tenancy"
import { execute, refreshPlan } from "./query"
import type { access } from "./access"

type Load = (space: string, key: string) => { id: string; version: number; model: Model }

export function savedQueries(db: Database, acl: ReturnType<typeof access>, load: Load) {
  function get(id: string, actor: Actor) {
    if (acl.restricted(actor)) throw Response.json({ error: "当前权限不允许查看共享卡片。" }, { status: 403 })
    const row = db
      .query<{ snapshot: string }, [string, string]>("SELECT snapshot FROM pins WHERE space=? AND id=?")
      .get(actor.spaceId, id)
    if (!row) throw Response.json({ error: "找不到该卡片。" }, { status: 404 })
    const card: Card = JSON.parse(row.snapshot)
    if (!card.live) throw new Error("固定快照不会重新计算。请保存为动态查询。")
    return card
  }
  function refreshCard(id: string, actor: Actor, asOf: number) {
    const card = get(id, actor)
    const source = acl.scope(actor, load(actor.spaceId, card.dataset))
    const plan = refreshPlan(source.model, card.answer.plan)
    const answer = execute(source.model, plan)
    if (
      card.answer.chart === "pie" &&
      (answer.total <= 0 ||
        answer.rows.some((row) => row.value < 0) ||
        !["sum", "count"].includes(answer.metric.agg))
    )
      throw new Error("更新后不适合绘制占比，请重新选择图表。")
    if (card.answer.visual && !options(answer).includes(card.answer.visual))
      throw new Error("刷新后的结果不适合原图表，请重新选择。")
    const next: Card = {
      ...card,
      answer: { ...answer, visual: card.answer.visual, chart: card.answer.chart },
      version: source.version,
      refreshed: asOf,
    }
    const encoded = JSON.stringify(next)
    if (Buffer.byteLength(encoded) > 256000) throw new Error("结果过大，请缩小范围。")
    db.run("UPDATE pins SET snapshot=? WHERE space=? AND id=?", [encoded, actor.spaceId, id])
    return next
  }
  return { get, refreshCard }
}
