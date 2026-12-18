import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import type { Entry } from "../shared/app"
import type { Model, Mode, Plan } from "../shared/model"
import { respond } from "../server/assistant"
import { budgetUsage, configureBudgets, setBudget } from "../server/budget"
import { askOntology } from "../server/ontology-reasoning"
import { execute } from "../server/query"
import { seed } from "../server/seed"

const retail = seed()
const space = "ontology-routing"
const limits = { dailyCalls: 0, dailyCost: 0, context: 65536, allowRemote: false }
const offline = {
  CHATBI_MODEL_URL: "http://127.0.0.1:0",
  CHATBI_MODEL: "offline-routing-check",
  CHATBI_MODEL_LIMITS: JSON.stringify(limits),
}

// Keep the actual model routing branch enabled. A zero call budget blocks an
// unintended inference before credential access, CLI launch or network I/O.
function fixture(model: Model = retail) {
  const saved = Object.keys(offline).map((key) => [key, Bun.env[key]] as const)
  Object.assign(Bun.env, offline)
  const db = configureBudgets(new Database(":memory:", { strict: true }))
  setBudget(space, limits, db)
  return {
    async ask(question: string, mode: Mode = "auto", history: Entry[] = []) {
      return respond({
        question,
        model,
        space,
        db,
        mode,
        history,
        provider: "api",
        previous: history.at(-1)?.answer.plan,
        signal: new AbortController().signal,
      })
    },
    [Symbol.dispose]() {
      const usage = budgetUsage(space, db)
      db.close()
      for (const [key, value] of saved) {
        if (value === undefined) delete Bun.env[key]
        else Bun.env[key] = value
      }
      expect(usage).toMatchObject({ calls: 0, cost: 0, tokens: 0 })
    },
  }
}
const prior: Entry = {
  id: "p",
  question: "2026 年 1 月至 2 月分地区毛利润",
  created: 0,
  version: 1,
  answer: execute(retail, {
    metric: "profit_total",
    group: "customers.region",
    filters: [],
    start: "2026-01-01",
    end: "2026-02-28",
  }),
}
test("自动模式的本体、指标、字段和别名全部由当前目录回答", async () => {
  using f = fixture()
  for (const question of [
    "有哪些实体？",
    "按地区统计销售额的口径",
    "今年销售额的计算公式",
    "目前有哪些指标？",
    "有哪些字段？",
    "字段有哪些？",
    "哪些维度能用？",
    "大区是什么意思？",
    "大区和地市是什么关系？",
    "区域能唯一推断地市吗？",
    "为什么可以按大区看销售收入？",
  ]) {
    const answer = await f.ask(question)
    expect(answer.ontology?.kind, question).toBe("explanation")
    expect(answer.sql, question).toBe("")
    expect(answer.source).toBe("semantic")
    expect(answer.narrative).toBeUndefined()
  }
  const dimension = await f.ask("大区是什么意思？")
  expect(dimension.summary).toContain("地区")
  expect(dimension.summary).toContain("大区")
  const fields = await f.ask("大区和地市是什么关系？")
  expect(fields.summary).toContain("客户")
  expect(fields.ontology?.paths[0].links).toHaveLength(0)
  const aliases = await f.ask("GMV 和营收是一样的吗？")
  expect(aliases.ontology?.metrics.map((m) => m.id)).toEqual(["revenue"])
  expect(aliases.summary).toContain("同一")
  const comparison = await f.ask("订单量和客户数有什么区别？")
  expect(comparison.ontology?.metrics.map((m) => m.formula)).toEqual([
    "COUNT(orders.id)",
    "COUNT(DISTINCT orders.customer_id)",
  ])
})

test("深度分析模式对前文口径的追问不解读或发送上次事实表", async () => {
  using f = fixture()
  for (const question of [
    "这个指标怎么算的？",
    "刚才这个指标的口径是什么？",
    "上面这个指标是怎么计算的？",
    "当前口径是什么？",
    "解释一下这个结果的口径",
  ]) {
    const answer = await f.ask(question, "insight", [prior])
    expect(answer.ontology?.kind, question).toBe("explanation")
    expect(answer.ontology?.metrics[0].formula, question).toBe("SUM(orders.profit)")
    expect(answer.plan).toEqual(prior.answer.plan)
    expect(answer.rows).toEqual([])
  }
  const explicit = await f.ask("刚才销售额的口径是什么？", "insight", [prior])
  expect(explicit.ontology?.metrics[0].id).toBe("revenue")
})

test("真正的结果解读保留模型路由，由零预算在联网前拦截", async () => {
  using f = fixture()
  for (const question of ["解读这个结果", "解释一下这个结果", "深度分析刚才这组数据", "结合上面的结果给点建议"]) {
    expect(askOntology(retail, question, prior.answer.plan), question).toBeUndefined()
    await expect(f.ask(question, "insight", [prior])).rejects.toThrow("模型调用已达")
  }
})

test("关系歧义、反向连接与缺失维度拒绝猜测，不能回退到模型", async () => {
  const ambiguous = seed()
  ambiguous.relations.push({ from: "customers", field: "id", to: "products", key: "id" })
  using f = fixture(ambiguous)
  await expect(f.ask("订单与商品如何关联？")).rejects.toThrow("没有唯一")
  await expect(f.ask("为什么销售额能按品类分析？", "insight")).rejects.toThrow("没有唯一")
  using clean = fixture()
  const relation = await clean.ask("客户编号对应商品编号吗？")
  expect(relation.summary).toContain("共同关联")
  expect(relation.ontology?.paths).toHaveLength(2)
  await expect(clean.ask("从客户到订单如何关联？")).rejects.toThrow("没有唯一")
  await expect(clean.ask("销售额能按未授权字段分析吗？")).rejects.toThrow("字段")
})

test("自然问数用可执行计划返回数字，随问附口径也不能丢掉计算和时间范围", async () => {
  using f = fixture()
  const cases: [string, Plan][] = [
    ["按大区看流水", { metric: "revenue", filters: [], group: "customers.region" }],
    ["按地区看 GMV 并解释口径", { metric: "revenue", filters: [], group: "customers.region" }],
    [
      "今年销售额是多少，顺便说说怎么算的",
      { metric: "revenue", filters: [], start: "2026-01-01", end: "2026-11-30" },
    ],
    [
      "销售额怎么计算，2026年1月有多少",
      { metric: "revenue", filters: [], start: "2026-01-01", end: "2026-01-31" },
    ],
  ]
  for (const [question, plan] of cases) {
    const answer = await f.ask(question)
    const expected = execute(retail, plan)
    expect(answer.ontology?.kind, question).toBe("analysis")
    expect(answer.ontology?.metrics[0].formula).toBe("SUM(orders.amount)")
    expect(answer.total, question).toBe(expected.total)
    expect(answer.rows, question).toEqual(expected.rows)
    expect(answer.plan.start, question).toBe(expected.plan.start)
    expect(answer.plan.end, question).toBe(expected.plan.end)
    expect(answer.sql, question).toContain("SELECT")
  }
})
