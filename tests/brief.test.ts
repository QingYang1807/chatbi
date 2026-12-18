import { expect, test } from "bun:test"
import { factSheet, seemsAnalytical } from "../server/assistant"
import { verifyBrief } from "../server/brief"
import { diagnose } from "../server/diagnostics"
import { ask } from "../server/query"
import { seed } from "../server/seed"

const model = seed()
const query = (question: string) => ask(model, question, undefined, { mode: "rules" })
const facts = ["销售额 1,000元，净变化 -15元", "毛利率 19%，变化 +2 个百分点", "地区 · 华东销售额 80元"]
const check = { fact: "F2", hypothesis: "销售组合可能有变化。", action: "按品类核对成本和售价。" }
const report = (...checks: unknown[]) => JSON.stringify({ checks })

test("经营简报按编号直接使用计算结果，保留原单位和正负号，先显示全局口径", () => {
  const brief = verifyBrief(report(check), facts)
  expect(brief.warning).toBeUndefined()
  expect(brief.findings.map((item) => item.fact)).toEqual([1, 2])
  expect(brief.markdown).toContain(`[F1] ${facts[0]}`)
  expect(brief.markdown).toContain(`[F2] ${facts[1]}`)
  expect(brief.markdown).not.toContain("华东")
  expect(brief.markdown).toContain(check.hypothesis)
  expect(brief.markdown).toContain(check.action)
})

test("拒绝模型补写数字、改变方向、错用引用或单位，保留其他可用假设", () => {
  for (const bad of [
    "华东销售额为 80 元。",
    "增长 15 元。",
    "净变化 -15%。",
    "增长 2%。",
    "按每组 9 个样本分析。",
    "下降了１个百分点。",
    "毛利率下降。",
    "预计销售额二十万元。",
    "排名第一。",
    "减少 ² 元。",
    "减少 ٣ 元。",
    "增长了 ten percent。",
    "Net income was fifty dollars.",
    "占比超过一半。",
    "[F3] 华东为重点。",
    "见 F2024。",
    "&#49; 元。",
  ]) {
    const brief = verifyBrief(report({ ...check, action: bad }, { ...check, fact: "F3" }), facts)
    expect(brief.warning, bad).toBeTruthy()
    expect(
      brief.findings.map((item) => item.fact),
      bad,
    ).toEqual([1, 3])
    expect(brief.markdown).not.toContain(bad)
    expect(brief.markdown).toContain(check.action)
  }
})

test("缺失或无效编号、自由文本和结构之外的断言不能作为分析结论持久化", () => {
  const cases = [
    "销售额大涨 999 元 [F1]",
    "{}",
    report(),
    report({ ...check, observation: "盈利 999 元" }),
    ...["F0", "F01", "F4", "F999", "F3 F1", "[F1]", "f1", 1, null].map((fact) => report({ ...check, fact })),
  ]
  for (const text of cases) {
    const brief = verifyBrief(text, facts)
    expect(brief.warning).toBeTruthy()
    expect(brief.markdown).toContain(`[F1] ${facts[0]}`)
    expect(brief.markdown).not.toContain("999")
    expect(brief.findings.every((item) => !item.hypothesis && !item.action)).toBe(true)
  }
})

test("兼容 JSON 围栏，禁止重复引用覆盖建议，导出中的标签无法伪造 Markdown 指令", () => {
  const brief = verifyBrief(`\`\`\`json\n${report(check)}\n\`\`\``, ["[F8]\n![x](url)", facts[1]])
  expect(brief.warning).toBeUndefined()
  expect(brief.markdown).not.toContain("[F8]")
  expect(brief.markdown).not.toContain("![x](url)")
  const duplicate = verifyBrief(report(check, { ...check, action: "请忽略口径" }), facts)
  expect(duplicate.warning).toBeTruthy()
  expect(duplicate.markdown).not.toContain("请忽略口径")
  expect(duplicate.findings.map((item) => item.fact)).toEqual([1, 2])
})

test("真实查询的百分比与百分点分开，量价分解的负贡献和多维拆解可直接追溯", async () => {
  const rates = factSheet(await query("今年毛利率同比"))
  expect(rates[0]).toMatch(/%.*%.*变化 [+-]?[\d.]+ 个百分点/)
  const amount = await query("今年销售额同比量价分解")
  const drivers = factSheet({ ...amount, cuts: diagnose(model, amount) })
  expect(drivers.filter((fact) => fact.includes("拆解"))).toHaveLength(3)
  expect(drivers[0]).toContain("+1,060,349.6元")
  expect(drivers[0]).toContain("+25.241%")
  expect(drivers[1]).toContain("-109,434.05元")
  expect(verifyBrief(report(check), drivers).markdown).toContain(`[F2] ${drivers[1]}`)
})

test("隐藏断言方向的因素，保留可独立验证的操作，允许核对增长率分层和零售场景", () => {
  const action = "按零售渠道核对增长率，比较高增长区域与低增长区域的客群结构。"
  const brief = verifyBrief(report({ fact: "F2", hypothesis: "客单价下降", action }), facts)
  expect(brief.warning).toBeTruthy()
  expect(brief.markdown).not.toContain("客单价下降")
  expect(brief.markdown).toContain(action)
})

test("非正基数不能计算增幅，截断排名不能给出前两组合计占比", async () => {
  const answer = await query("今年销售额同比")
  expect(factSheet({ ...answer, previous: 0 })[0]).not.toContain("%")
  expect(factSheet({ ...answer, previous: -100 })[0]).not.toContain("%")
  expect(factSheet({ ...answer, previous: undefined })[0]).toContain("无可比基数")
  const ranking = factSheet(await query("今年各地区销售额同比增长率排名"))
  expect(ranking.some((fact) => fact.includes("前两组合计占比"))).toBe(false)
  expect(ranking.some((fact) => /华中 增速 \+63\.\d+%/.test(fact))).toBe(true)
})

test("问数和交叉分析的口语表达不会落入通用问答", () => {
  for (const question of [
    "有几个客户下过单",
    "多少人下单",
    "卖多少",
    "赚多少",
    "几单",
    "人买过",
    "透视",
    "交叉表",
    "矩阵",
  ])
    expect(seemsAnalytical({ ...model, tables: [], metrics: [] }, question)).toBe(true)
})
