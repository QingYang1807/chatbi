import { expect, test } from "bun:test"
import { seed } from "../server/seed"
import { ask, execute } from "../server/query"

test("fixed retail history matches cent totals computed directly from order dates", async () => {
  const model = seed()
  const orders = model.tables[0].rows
  const total = (start: string, end: string) =>
    orders
      .filter((r) => String(r.date) >= start && String(r.date) < end)
      .reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100
  const current = total("2025-12-01", "2026-12-01")
  const prior = total("2024-12-01", "2025-12-01")
  expect([current, prior]).toEqual([5739492.31, 4558569.52])
  const a = await ask(model, "近 12 个月的销售额趋势如何？与去年同期对比")
  expect(a.rows).toHaveLength(12)
  expect(a.total).toBeCloseTo(current, 2)
  expect(a.previous).toBeCloseTo(prior, 2)
  const east = await ask(model, "今年华东天猫销售额")
  expect(execute(model, east.plan).total).toBeCloseTo(512016.9, 2)
  const min = await ask(model, "今年哪个地区销售额最低")
  expect(min.plan).toMatchObject({ order: "asc", limit: 1 })
})
