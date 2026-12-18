import type { Answer, Model, Plan } from "../shared/model"
import { execute } from "./query"

// Each cut must reconcile independently. Never add the effects of different cuts together.
export function diagnose(model: Model, a: Answer) {
  if (
    !a.plan.compare ||
    a.previous === undefined ||
    a.warning ||
    !["sum", "count"].includes(a.metric.agg) ||
    a.metric.unit === "%"
  )
    return []
  const cuts: NonNullable<Answer["cuts"]> = []
  const dimensions = model.tables.flatMap((t) =>
    t.fields
      .filter(
        (f) =>
          f.type === "text" &&
          f.id !== t.key &&
          /^(销售渠道|渠道|地区|大区|区域|品类|类目|商品类别|客户类型|会员等级|城市|部门|产品线|业务线|门店|省份|市场|行业)$/.test(
            f.label,
          ),
      )
      .map((f) => ({ group: `${t.id}.${f.id}`, name: f.label })),
  )
  for (const item of dimensions) {
    if (cuts.length === 3) break
    if (item.group === a.plan.group || a.plan.filters.some((f) => f.field === item.group)) continue
    const plan: Plan = {
      metric: a.metric.id,
      start: a.plan.start,
      end: a.plan.end,
      relative: a.plan.relative,
      compare: a.plan.compare,
      filters: a.plan.filters,
      group: item.group,
      limit: 4,
      contribution: true,
    }
    // A disconnected entity or a dimension without usable comparison data is not a valid cut.
    try {
      const part = execute(model, plan)
      if (
        part.contribution?.difference !== 0 ||
        Math.abs(part.total - a.total) > 0.005 ||
        part.previous === undefined ||
        Math.abs(part.previous - a.previous) > 0.005 ||
        part.contribution.rows.length < 2
      )
        continue
      cuts.push({ name: item.name, plan: part.plan, items: part.contribution.rows })
    } catch {}
  }
  return cuts
}
