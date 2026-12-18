import { test, expect } from "bun:test"
import { Database } from "bun:sqlite"
import { ask, validateProposal } from "../server/query"
import { authorizeBudget, budgetUsage, configureBudgets, setBudget } from "../server/budget"
import { proposalSchema } from "../server/model-router"
import { seed } from "../server/seed"

test("逐项锁定地区、渠道、年份，禁止遗漏任意条件和擅自增加排名", () => {
  const model = seed()
  const original = "去年华东抖音销售额"
  for (const wording of [
    "去年华东销售额",
    "去年抖音销售额",
    "华东抖音销售额",
    "今年华东抖音销售额",
    "去年华东抖音订单量",
    "去年华东抖音销售额按品类前1",
  ]) {
    expect(() => validateProposal(model, original, { op: "setMetric", metric: "销售额", wording })).toThrow()
  }
  expect(
    validateProposal(model, original, { op: "setMetric", metric: "销售额", wording: "去年抖音华东销售额" })
      .filters,
  ).toHaveLength(2)
  expect(proposalSchema.safeParse({ op: "runSQL", sql: "SELECT 1" }).success).toBe(false)
  expect(
    proposalSchema.safeParse({
      op: "setMetric",
      metric: "销售额",
      wording: "今年销售额",
      url: "http://example.invalid",
    }).success,
  ).toBe(false)
  expect(() =>
    validateProposal({ ...model, metrics: model.metrics.slice(1) }, original, {
      op: "setMetric",
      metric: "销售额",
      wording: original,
    }),
  ).toThrow()
})
test("模型补写指标名不能覆盖原本沿用的父问题时间和地区", async () => {
  const model = seed()
  const previous = (await ask(model, "今年华东天猫销售额", undefined, { mode: "rules" })).plan
  expect(() =>
    validateProposal(model, "按月看", { op: "setMetric", metric: "销售额", wording: "按月看销售额" }, previous),
  ).toThrow()
  expect(() =>
    validateProposal(
      model,
      "只看京东",
      { op: "setMetric", metric: "销售额", wording: "只看京东销售额" },
      previous,
    ),
  ).toThrow()
})

test("按空间预算，不外发、无重试、用量可重载，规则可解不消耗预算", async () => {
  using db = new Database(":memory:")
  configureBudgets(db)
  setBudget("s", { dailyCalls: 1, context: 1024, dailyCost: 0, allowRemote: false }, db)
  const answer = await ask(seed(), "今年按渠道销售额", { metric: "revenue", filters: [] }, { space: "s", db })
  expect(answer.source).toBe("semantic")
  expect(budgetUsage("s", db).calls).toBe(0)
  const estimate = { model: "local", tokens: 512, cost: 0, remote: false }
  expect(() => authorizeBudget("s", { ...estimate, remote: true }, db)).toThrow()
  expect(() => authorizeBudget("s", { ...estimate, tokens: 1025 }, db)).toThrow()
  expect(() => authorizeBudget("s", { ...estimate, cost: 0.01 }, db)).toThrow()
  const reservation = authorizeBudget("s", estimate, db)
  reservation.finish({ elapsedMs: 8, tokens: 51, cost: 0, costSource: "local", status: "ok" })
  expect(() => authorizeBudget("s", estimate, db)).toThrow()
  expect(budgetUsage("another", db).calls).toBe(0)
  configureBudgets(db)
  expect(budgetUsage("s", db)).toMatchObject({ calls: 1, tokens: 51, cost: 0 })
  expect(db.query("SELECT status,retries FROM model_usage").get()).toEqual({ status: "ok", retries: 0 })
})
