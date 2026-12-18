import { describe, expect, test } from "bun:test"
import { parse } from "yaml"
import { fromSheet } from "../server/import"
import { exportMapping, exportModel, exportOntology, importModel, validateModel } from "../server/ossie"
import { ask } from "../server/query"
import { seed } from "../server/seed"

const sample = seed()
const model = exportModel(sample)
const sheet = fromSheet({
  name: "门店流水",
  columns: ["订单号", "实收金额", "门店"],
  rows: [
    ["001", 38.9, "北店"],
    ["002", 22.1, "南店"],
  ],
})

describe("Apache Ossie 交换", () => {
  test("语义模型可从 YAML 或 JSON 重新载入，保留列、口径、单位及关联，不包含订单明细", () => {
    expect(model).not.toContain(String(sample.tables[0].rows[0].id))
    expect(model).toContain("COUNT(DISTINCT orders.customer_id)")
    const roundtrip = importModel(model, sample)
    expect(roundtrip.tables[0].rows).toBe(sample.tables[0].rows)
    expect(roundtrip.relations).toEqual(sample.relations)
    expect(roundtrip.metrics).toEqual(sample.metrics)
    expect(exportModel(roundtrip)).toBe(model)
    expect(exportModel(importModel(JSON.stringify(parse(model)), sample))).toBe(model)
  })

  test("导入的聚合和别名直接改变问数结果", async () => {
    const changed = exportModel(sheet)
      .replace("SUM(data.c2)", "AVG(data.c2)")
      .replace("name: sum_c2", "name: sum_c2\n    ai_context: { synonyms: [每单实收] }")
    const average = await ask(importModel(changed, sheet), "每单实收")
    expect(average.total).toBeCloseTo(30.5)
    expect(average.metric.agg).toBe("avg")
    expect((await ask(sheet, "实收金额")).total).toBeCloseTo(61)
  })

  test("按物理列绑定表级指标，规范化为模型级聚合", () => {
    const doc = `version: 0.3.0.dev0
name: 门店经营
datasets:
  - name: data
    source: data
    primary_key: [c1]
    fields:
      - { name: c1, expression: { sql: c1 } }
      - { name: c2, expression: { sql: c2 } }
      - { name: c3, expression: { sql: c3 } }
    metrics:
      - name: highest
        expression: {sql: max(C2)}
        display_name: 最大单笔实收
        ai_context: {synonyms: [最高实收]}
`
    const updated = importModel(doc, sheet)
    expect(updated.metrics).toMatchObject([
      { id: "highest", table: "data", field: "c2", label: "最大单笔实收", agg: "max", aliases: ["最高实收"] },
    ])
    expect(exportModel(updated)).toContain("MAX(data.c2)")
    expect(() => importModel(doc.replace("max(C2)", "max(data.c2)"), sheet)).toThrow("模型级引用")
    expect(() => importModel(doc.replace("highest", "c1"), sheet)).toThrow("指标名")
  })

  test("独立本体与映射描述实体、标识和实体间多对一关系", () => {
    expect(parse(exportOntology(sample))).toMatchObject({
      name: "全渠道零售_ontology",
      concepts: expect.arrayContaining([
        expect.objectContaining({
          name: "orders",
          type: "EntityType",
          identify_by: ["id"],
          relationships: expect.arrayContaining([
            expect.objectContaining({
              name: "to_customers",
              roles: [{ concept: "customers" }],
              multiplicity: "ManyToOne",
            }),
          ]),
        }),
      ]),
    })
    expect(parse(exportMapping(sample))).toMatchObject({
      semantic_model_ref: { name: sample.name, iri: "./model.yaml" },
      ontology_ref: { name: "全渠道零售_ontology", iri: "./ontology.yaml" },
    })
    expect(exportMapping(sample)).toContain("expression: orders.customer_id")
    const noKey = fromSheet({ name: "单列", columns: ["价格"], rows: [[10], [10]] })
    expect(exportModel(noKey)).toContain("SUM(data.c1)")
    expect(() => exportMapping(noKey)).toThrow("缺少主键")
  })

  test("拒绝重复键、别名锚点、额外属性与错误版本", () => {
    expect(() => importModel(`name: first\n${model}`, sample)).toThrow("重复键")
    expect(() => importModel("a: &val first\nb: *val", sample)).toThrow("别名")
    expect(() => importModel(`${model}unknown: true`, sample)).toThrow("Apache Ossie")
    expect(() => importModel(model.replace("0.3.0.dev0", "9.9"), sample)).toThrow("version")
  })

  test("拒绝非绑定来源、计算列、未支持扩展、错误类型及不可执行的表达式", () => {
    expect(() => importModel(model.replace("- orders\n", "- remote_table\n"), sample)).toThrow("物理表")
    expect(() => importModel(model.replace("sql: amount", "sql: amount * 2"), sample)).toThrow("同名物理列")
    expect(() => importModel(model.replace("vendor_name: CHATBI", "vendor_name: UNKNOWN"), sample)).toThrow(
      "单位扩展",
    )
    expect(() => importModel(model.replace("datatype: Date", "datatype: Float"), sample)).toThrow("数据类型")
    for (const expression of [
      "AVG(amount)",
      "SUM(orders.channel)",
      "SUM(orders.missing)",
      "MIN(DISTINCT orders.amount)",
      "SUM(orders.amount) + 1",
      "SUM(orders.amount) FILTER (WHERE 1=1)",
    ]) {
      expect(() => importModel(model.replace("SUM(orders.amount)", expression), sample)).toThrow()
    }
    expect(exportModel(sample)).toBe(model)
  })
})

describe("本体与实际数据约束", () => {
  test("空主键和重复主键无法发布", () => {
    const table = sheet.tables[0]
    for (const invalid of [null, "", "001"]) {
      const rows = [table.rows[0], { ...table.rows[1], c1: invalid }]
      expect(() => validateModel({ ...sheet, tables: [{ ...table, rows }] })).toThrow("主键")
    }
  })

  test("拒绝悬空外键、无唯一键保证的关联、错误基数和重复方向", () => {
    const orders = sample.tables[0]
    const one = { ...orders, rows: [{ ...orders.rows[0], customer_id: "missing" }] }
    expect(() => validateModel({ ...sample, tables: [one, ...sample.tables.slice(1)] })).toThrow("外键")
    expect(() => validateModel({ ...sample, relations: [{ ...sample.relations[0], key: "region" }] })).toThrow(
      "主键",
    )
    expect(() => importModel(model.replace("ManyToOne", "OneToMany"), sample)).toThrow("多对一")
    expect(() => validateModel({ ...sample, relations: [...sample.relations, sample.relations[0]] })).toThrow(
      "多条关联",
    )
  })

  test("拒绝指标标识和自然语言别名冲突", () => {
    const metric = sample.metrics[0]
    expect(() => validateModel({ ...sample, metrics: [...sample.metrics, metric] })).toThrow("标识重复")
    expect(() => importModel(model.replace("订单总数", "gmv"), sample)).toThrow("别名")
  })
})
