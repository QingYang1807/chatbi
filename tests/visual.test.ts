import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { chartRequest, options, recommend } from "../shared/visual"
import { statistics } from "../shared/statistics"
import { respond, factSheet } from "../server/assistant"
import { configureBudgets, budgetUsage } from "../server/budget"
import { diagnose } from "../server/diagnostics"
import { ask } from "../server/query"
import { seed } from "../server/seed"
const data = seed()
const query = (question: string) => ask(data, question, undefined, { mode: "rules" })

test("chart selection follows analytical meaning and rejects invalid totals", async () => {
  const trend = await query("今年按月销售额")
  expect(options(trend)).toContain("cumulative")
  expect(options(trend)).not.toContain("pie")
  const leaders = await query("今年各地区销售额前3")
  expect(options(leaders)).not.toContain("pareto")
  const ranked = await query("今年各地区销售额同比增长率排名")
  expect(recommend(ranked)).toBe("rank")
  const amount = await query("今年各地区销售额同比")
  expect(options(amount)).toContain("paired")
  expect(options({ ...amount, total: -1 })).not.toContain("pie")
  expect(chartRequest("今年销售额用对比柱状图展示").kind).toBe("paired")
})
test("chart follow-ups preserve scope and do not call a model", async () => {
  using db = configureBudgets(new Database(":memory:"))
  const previous = (await query("今年华东按月销售额")).plan
  const options = {
    model: data,
    mode: "data" as const,
    space: "chart",
    db,
    previous,
    history: [],
    signal: AbortSignal.timeout(5000),
  }
  const a = await respond({ ...options, question: "换成面积图" })
  expect(a.plan).toEqual(previous)
  expect(a.visual).toBe("area")
  await expect(respond({ ...options, question: "改成饼图" })).rejects.toThrow("不适合")
  expect(budgetUsage("chart", db).calls).toBe(0)
})
test("all independent breakdowns reconcile to sales and exclude pinned dimensions", async () => {
  const a = await query("今年华东销售额同比量价分解")
  const cuts = diagnose(data, a)
  expect(cuts.length).toBe(3)
  expect(recommend(a)).toBe("bridge")
  for (const cut of cuts) {
    expect(cut.name).not.toBe("地区")
    expect(cut.items.reduce((t, r) => t + r.delta, 0)).toBeCloseTo(a.total - (a.previous ?? 0), 2)
    expect(cut.plan.filters).toEqual(a.plan.filters)
  }
  expect(JSON.stringify(factSheet(a))).not.toContain("顾客 ")
  expect(diagnose(data, await query("今年毛利率同比"))).toEqual([])
})
test("statistics use paired groups, linear quartiles, and skip constant and missing series", async () => {
  const a = await query("今年按月销售额、毛利润")
  const rows = [1, 2, 3, 4, 5, 6, 7, 100].map((value, i) => ({ value, label: String(i) }))
  const set = [1, -2].map((factor, i) => ({
    metric: a.metric,
    total: 0,
    values: rows.map((r, j) => ({ ...r, value: i && j === 7 ? null : factor * r.value })),
  }))
  const s = statistics({ ...a, rows, measures: set })
  expect(s.distribution).toMatchObject({ q1: 2.75, median: 4.5, q3: 6.25, outliers: [rows[7]] })
  expect(s.correlation?.n).toBe(7)
  expect(s.correlation?.coefficient).toBeCloseTo(-1, 9)
  expect(
    statistics({ ...a, rows, measures: [set[0], { ...set[1], values: rows.map((r) => ({ ...r, value: 1 })) }] })
      .correlation,
  ).toBeUndefined()
})
