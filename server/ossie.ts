import { Ajv2020 } from "ajv/dist/2020.js"
import { parseDocument, stringify, visit } from "yaml"
import type { Cell, Field, Metric, Model, Table } from "../shared/model"
import type { Actor } from "./tenancy"
import { metricSchema } from "./import"
import core from "./vendor/ossie/ossie-schema.json"
import ontology from "./vendor/ossie/ontology.json"
import mapping from "./vendor/ossie/mapping.json"

// Register the upstream cross-document references against our pinned local copies.
const validator = new Ajv2020({ strict: false, validateFormats: false })
const upstream = "https://raw.githubusercontent.com/apache/ossie/main/"
validator.addSchema(core, `${upstream}core-spec/ossie-schema.json`)
validator.addSchema(ontology, `${upstream}ontology/ontology.json`)
const validCore = validator.compile<Document>(core)
const validOntology = validator.compile(ontology)
const validMapping = validator.compile(mapping)
const version = core.properties.version.const
const types = { number: "Float", date: "Date", text: "String" }
const aggregates = ["sum", "avg", "count", "max", "min"] as const

// This is the portion of the schema consumed after Ajv validation.
type Named = {
  name: string
  description?: string
  ai_context?: string | { synonyms?: string[] }
  nonportable_extensions?: { vendor_name: string; data: Record<string, unknown> }[]
}
type Expression = Named & {
  expression: { sql?: string; nonportable_dialects?: unknown[] }
  display_name?: string
  datatype?: string
  extended_metadata?: object
}
type Document = Named & {
  version: string
  datasets: (Named & {
    source: string | { identifier: string[] }
    fields?: (Expression & { dimension?: { is_time?: boolean } })[]
    metrics?: Expression[]
    primary_key?: string[]
    unique_keys?: string[][]
  })[]
  relationships?: (Named & {
    from: string
    to: string
    from_columns: string[]
    to_columns: string[]
    cardinality?: string
  })[]
  metrics?: Expression[]
}

export function validateModel(model: Model): void {
  if (!model.name.trim() || model.name.length > 80) throw new Error("模型名称应为 1 到 80 个字符。")
  if (!model.tables.length || !model.metrics.length) throw new Error("请至少提供一个数据表和一个指标。")
  const tables = new Map(model.tables.map((table) => [table.id, table]))
  if (tables.size !== model.tables.length) throw new Error("数据表标识重复。")
  const keys = new Map<string, Set<Cell>>()
  const termsByField = new Map(
    model.tables.flatMap((t) => t.fields.map((f) => [f.label.trim().toLowerCase(), f] as const)),
  )
  for (const [tableIndex, table] of model.tables.entries()) {
    for (const [fieldIndex, field] of table.fields.entries()) {
      for (const alias of field.aliases ?? []) {
        const name = alias.trim().toLowerCase()
        if (termsByField.has(name) && termsByField.get(name) !== field)
          throw new Error(
            `/datasets/${tableIndex}/fields/${fieldIndex}/ai_context/synonyms 字段别名“${alias}”与其他字段冲突。`,
          )
        termsByField.set(name, field)
      }
    }
    if (!table.fields.length || new Set(table.fields.map((field) => field.id)).size !== table.fields.length)
      throw new Error(`${table.label} 缺少字段或字段标识重复。`)
    for (const item of [table, ...table.fields]) {
      if (!/^[a-z][a-z0-9_]{0,59}$/.test(item.id) || !item.label.trim() || item.label.length > 80)
        throw new Error("请使用小写字母开头的英文标识，表和字段名称应为 1 到 80 个字符。")
    }
    const key = table.key
    if (key === undefined) continue
    if (!table.fields.some((field) => field.id === key)) throw new Error(`${table.label} 缺少主键字段 ${key}。`)
    const values = new Set(table.rows.map((row) => row[key]))
    if (values.has(null) || values.has("") || values.size !== table.rows.length)
      throw new Error(`${table.label} 的主键 ${key} 存在空值或重复值。`)
    keys.set(table.id, values)
  }

  const pairs = new Set<string>()
  for (const [index, edge] of model.relations.entries()) {
    const pointer = `/relationships/${index}`
    const from = tables.get(edge.from)
    const to = tables.get(edge.to)
    const field = from?.fields.find((item) => item.id === edge.field)
    const key = to?.fields.find((item) => item.id === edge.key)
    const values = keys.get(edge.to)
    if (!from || !to || !field || !key || !values || to.key !== edge.key)
      throw new Error(`${pointer} 关联必须从已有字段指向目标表的主键。`)
    const pair = `${edge.from}.${edge.to}`
    if (edge.from === edge.to || pairs.has(pair)) throw new Error(`${pointer} 不支持自关联或同一方向的多条关联。`)
    pairs.add(pair)
    if (field.type !== key.type) throw new Error(`${pointer} ${from.label} 和 ${to.label} 的关联字段类型不一致。`)
    if (from.rows.some((row) => row[field.id] !== null && !values.has(row[field.id])))
      throw new Error(`${pointer} ${from.label} 的 ${field.label} 有外键无法匹配 ${to.label} 的主键。`)
  }

  // A metric must have one path to each reachable dimension. Cycles and diamonds are ambiguous.
  for (const table of model.tables) {
    const seen = new Set([table.id])
    const queue = [table.id]
    for (const id of queue) {
      for (const edge of model.relations.filter((edge) => edge.from === id)) {
        if (seen.has(edge.to)) throw new Error(`/relationships 从 ${table.id} 到 ${edge.to} 存在循环或多条路径。`)
        queue.push(edge.to)
        seen.add(edge.to)
      }
    }
  }
  const terms = new Map<string, string>()
  if (new Set(model.metrics.map((metric) => metric.id)).size !== model.metrics.length)
    throw new Error("指标标识重复。")
  for (const [index, metric] of model.metrics.entries()) {
    const pointer = `/metrics/${index}/expression/sql`
    const field = tables.get(metric.table)?.fields.find((field) => field.id === metric.field)
    if (!field) throw new Error(`${pointer} 指标 ${metric.label} 引用了不存在的表或字段。`)
    if (metric.agg !== "count" && metric.agg !== "distinct" && field.type !== "number")
      throw new Error(`${pointer} 指标 ${metric.label} 只能对数值列做此聚合。`)
    for (const term of [metric.id, metric.label, ...(metric.aliases ?? [])]) {
      const name = term.toLowerCase().trim()
      if (terms.has(name) && terms.get(name) !== metric.id)
        throw new Error(`/metrics/${index}/ai_context/synonyms 多个指标使用了同一个名称或别名“${term}”。`)
      terms.set(name, metric.id)
    }
  }
}

export function exportModel(model: Model): string {
  validateModel(model)
  const doc = {
    version,
    name: model.name,
    datasets: model.tables.map((table) => ({
      name: table.id,
      description: table.label,
      source: { kind: "table", identifier: [table.id] },
      primary_key: table.key ? [table.key] : undefined,
      fields: table.fields.map((field) => ({
        name: field.id,
        display_name: field.label,
        expression: { sql: field.id },
        datatype: types[field.type],
        dimension: field.type === "number" ? undefined : { is_time: field.type === "date" },
        ai_context: field.aliases ? { synonyms: field.aliases } : undefined,
      })),
    })),
    relationships: model.relations.map((edge) => ({
      name: `${edge.from}_to_${edge.to}`,
      from: edge.from,
      to: edge.to,
      from_columns: [edge.field],
      to_columns: [edge.key],
      cardinality: "ManyToOne",
    })),
    metrics: model.metrics.map((metric) => ({
      name: metric.id,
      display_name: metric.label,
      description: metric.description,
      expression: {
        sql:
          metric.agg === "distinct"
            ? `COUNT(DISTINCT ${metric.table}.${metric.field})`
            : `${metric.agg.toUpperCase()}(${metric.table}.${metric.field})`,
      },
      ai_context: metric.aliases ? { synonyms: metric.aliases } : undefined,
      nonportable_extensions: metric.unit ? [{ vendor_name: "CHATBI", data: { unit: metric.unit } }] : undefined,
    })),
  }
  if (!validCore(doc)) throw new Error("导出的模型未通过 Apache Ossie 规范校验。")
  return stringify(doc, { aliasDuplicateObjects: false })
}

function readYaml(yaml: string): unknown {
  const doc = parseDocument(yaml, { prettyErrors: false })
  if (doc.errors.length || doc.warnings.length)
    throw new Error("请提交单个有效的 YAML 或 JSON 文档，避免重复键或自定义标签。")
  visit(doc, {
    Alias() {
      throw new Error("请先展开 YAML 别名。")
    },
  })
  return doc.toJS()
}

export function importModel(yaml: string, physical: Model): Model {
  const value = readYaml(yaml)
  if (!validCore(value)) {
    const error = validCore.errors?.[0]
    throw new Error(
      `未通过 Apache Ossie ${version} 校验，请检查 ${error?.instancePath || "模型根节点"} 的必填项与格式。`,
    )
  }
  if (value.nonportable_extensions?.length) throw new Error("/nonportable_extensions 当前不支持模型级非便携扩展。")
  if (value.ai_context !== undefined) throw new Error("/ai_context 仅字段和指标支持别名。")
  if (value.description !== undefined)
    throw new Error("/description 当前版本不保存模型级描述，请将说明写到对应指标。")
  if (value.datasets.length !== physical.tables.length) throw new Error("模型须与当前数据集的物理表一一对应。")
  // The first physical table is the source for new joins, regardless of YAML order.
  const tables = physical.tables.map((table): Table => {
    const dataset = value.datasets.find((item) => item.name === table.id)
    if (!dataset) throw new Error(`请声明当前数据集的物理表 ${table.id}。`)
    const location = `/datasets/${value.datasets.indexOf(dataset)}`
    if (dataset.ai_context !== undefined) throw new Error(`${location}/ai_context 仅字段和指标支持别名。`)
    const path = typeof dataset.source === "string" ? [dataset.source] : dataset.source.identifier
    if (path.length !== 1 || path[0] !== table.id)
      throw new Error(`数据源 ${dataset.name} 必须绑定当前数据集的同名物理表。`)
    if (dataset.unique_keys || (dataset.primary_key?.length ?? 0) > 1 || dataset.nonportable_extensions?.length)
      throw new Error(`${location} 暂只支持单列主键，不支持额外唯一键或表扩展。`)
    if (!dataset.fields || dataset.fields.length !== table.fields.length)
      throw new Error(`请完整声明 ${table.label} 的字段。`)
    const fields = dataset.fields.map((input, index): Field => {
      const pointer = `${location}/fields/${index}`
      if (input.description !== undefined || "label" in input)
        throw new Error(`${pointer} 仅支持 display_name 字段标签。`)
      const field = table.fields.find((item) => item.id === input.name)
      if (!field || input.expression.sql?.trim().toLowerCase() !== field.id)
        throw new Error(`${pointer}/expression/sql 字段 ${input.name} 只能直接引用同名物理列。`)
      if (
        input.datatype &&
        input.datatype !== types[field.type] &&
        !(
          input.datatype === "Integer" &&
          field.type === "number" &&
          table.rows.every((row) => row[field.id] === null || Number.isInteger(row[field.id]))
        )
      )
        throw new Error(`${pointer}/datatype 字段 ${field.label} 的数据类型与当前数据不符。`)
      if (input.dimension?.is_time !== undefined && input.dimension.is_time !== (field.type === "date"))
        throw new Error(`${pointer}/dimension 字段 ${field.label} 的时间维度与物理类型不符。`)
      if (input.nonportable_extensions?.length)
        throw new Error(`${pointer}/nonportable_extensions 不支持字段级非便携扩展。`)
      return {
        id: field.id,
        type: field.type,
        label: input.display_name ?? field.label,
        aliases: synonyms(input, pointer),
      }
    })
    return { ...table, label: dataset.description ?? table.label, key: dataset.primary_key?.[0], fields }
  })
  const edges = value.relationships ?? []
  if (new Set(edges.map((edge) => edge.name.toLowerCase())).size !== edges.length)
    throw new Error("关联名称重复。")
  const relations = edges.map((edge, index) => {
    if (edge.ai_context !== undefined) throw new Error(`/relationships/${index}/ai_context 仅字段和指标支持别名。`)
    if (
      (edge.cardinality ?? "ManyToOne") !== "ManyToOne" ||
      edge.from_columns.length !== 1 ||
      edge.to_columns.length !== 1 ||
      edge.nonportable_extensions?.length
    )
      throw new Error(`/relationships/${index} 只支持单列多对一关联，目标为唯一主键。`)
    return { from: edge.from, field: edge.from_columns[0], to: edge.to, key: edge.to_columns[0] }
  })
  const metrics = [
    ...(value.metrics ?? []).map((input, i) => parseMetric(input, `/metrics/${i}`)),
    ...value.datasets.flatMap((dataset, d) =>
      (dataset.metrics ?? []).map((input, i) => {
        if (dataset.fields?.some((field) => field.name === input.name))
          throw new Error("同表内的指标名与字段名不能重复。")
        return parseMetric(input, `/datasets/${d}/metrics/${i}`, dataset.name)
      }),
    ),
  ]
  const model = { ...physical, name: value.name, tables, relations, metrics }
  validateModel(model)
  return model
}

function synonyms(item: Expression, pointer: string) {
  if (
    item.expression.nonportable_dialects ||
    item.extended_metadata ||
    typeof item.ai_context === "string" ||
    Object.keys(item.ai_context ?? {}).some((key) => key !== "synonyms")
  )
    throw new Error(`${pointer} ${item.name} 仅支持标准表达式与 synonyms 别名，不支持额外元数据或非便携方言。`)
  const terms = item.ai_context?.synonyms
  if (terms && (terms.length > 20 || terms.some((term) => !term.trim() || term.length > 80)))
    throw new Error(`${pointer}/ai_context/synonyms 别名最多 20 个，每个别名应为 1 到 80 个字符。`)
  return terms?.map((term) => term.trim())
}

// Only identifiers and a fixed aggregate cross this boundary. Never run imported SQL.
function parseMetric(input: Expression, pointer: string, scope?: string): Metric {
  const match =
    /^(sum|avg|count|max|min)\s*\(\s*(distinct\s+)?(?:([a-z][a-z0-9_]*)\.)?([a-z][a-z0-9_]*)\s*\)$/i.exec(
      input.expression.sql?.trim() ?? "",
    )
  const fn = aggregates.find((name) => name === match?.[1].toLowerCase())
  if (!match || !fn || (match[2] && fn !== "count") || (scope ? match[3] : !match[3]))
    throw new Error(
      `${pointer}/expression/sql 指标 ${input.name} 请使用 SUM、AVG、COUNT、COUNT(DISTINCT …)、MIN 或 MAX，模型级引用须包含表名。`,
    )
  if (input.datatype && input.datatype !== "Float" && !(fn === "count" && input.datatype === "Integer"))
    throw new Error(`${pointer}/datatype 指标 ${input.name} 仅支持 Float 数值与 Integer 计数结果。`)
  const extensions = input.nonportable_extensions ?? []
  if (
    extensions.length > 1 ||
    extensions.some(
      (item) => item.vendor_name !== "CHATBI" || Object.keys(item.data).some((key) => key !== "unit"),
    )
  )
    throw new Error(`${pointer}/nonportable_extensions 当前只支持 CHATBI 单位扩展。`)
  const parsed = metricSchema.safeParse({
    id: input.name,
    label: input.display_name ?? input.name,
    description: input.description,
    table: scope ?? match[3].toLowerCase(),
    field: match[4].toLowerCase(),
    agg: match[2] ? "distinct" : fn,
    aliases: synonyms(input, pointer),
    unit: extensions[0]?.data.unit ?? "",
  })
  if (!parsed.success) throw new Error(`${pointer} 请检查指标 ${input.name} 的标识、名称、单位和描述。`)
  return parsed.data
}

export function exportOntology(model: Model): string {
  validateModel(model)
  const doc = {
    version,
    name: `${model.name}_ontology`,
    concepts: model.tables.map((table) => ({
      name: table.id,
      type: "EntityType",
      description: table.label,
      identify_by: table.key ? [table.key] : undefined,
      relationships: [
        ...table.fields.map((field) => ({
          name: field.id,
          description: field.label,
          roles: [{ concept: types[field.type] }],
          multiplicity: table.key === field.id ? "OneToOne" : "ManyToOne",
          verbalizes: [`{${table.id}} 的${field.label}是 {${types[field.type]}}`],
        })),
        ...model.relations
          .filter((edge) => edge.from === table.id)
          .map((edge) => ({
            name: `to_${edge.to}`,
            roles: [{ concept: edge.to }],
            multiplicity: "ManyToOne",
            verbalizes: [`{${table.id}} 关联到 {${edge.to}}`],
          })),
      ],
    })),
  }
  if (!validOntology(doc)) throw new Error("导出的本体未通过 Apache Ossie 规范校验。")
  return stringify(doc)
}

export function exportMapping(model: Model): string {
  validateModel(model)
  const doc = {
    version,
    name: `${model.name}_mapping`,
    ontology_ref: { name: `${model.name}_ontology`, iri: "./ontology.yaml" },
    semantic_model_ref: { name: model.name, iri: "./model.yaml" },
    concept_mappings: model.tables.map((table) => {
      if (!table.key) throw new Error(`${table.label} 缺少主键，无法确定实体身份。请先在语义模型中声明主键。`)
      const object = { referent_mappings: [{ relationship: table.key, expression: `${table.id}.${table.key}` }] }
      const children = [
        ...table.fields
          .filter((field) => field.id !== table.key)
          .map((field) => ({
            relationship: field.id,
            object_mapping: { concept: types[field.type], expression: `${table.id}.${field.id}` },
          })),
        ...model.relations
          .filter((edge) => edge.from === table.id)
          .map((edge) => ({
            relationship: `to_${edge.to}`,
            object_mapping: {
              concept: edge.to,
              referent_mappings: [{ relationship: edge.key, expression: `${edge.from}.${edge.field}` }],
            },
          })),
      ]
      return {
        concept: table.id,
        object_mappings: [object],
        link_mappings: children.length ? [{ object_mapping: object, children }] : undefined,
      }
    }),
  }
  if (!validMapping(doc)) throw new Error("导出的映射未通过 Apache Ossie 规范校验。")
  return stringify(doc, { aliasDuplicateObjects: false })
}

export const manifest = {
  spec: version,
  model: "原物理表和字段、单列主键、多对一关系、别名、基础聚合、CHATBI 显示单位。表级指标归一为模型级。",
  ontology: "仅接受与该模型生成的实体、属性、关系及其顺序一致的本体。",
  mapping: "仅接受与当前实体标识和字段映射一致的独立文档。三份 YAML 请保留文件名并放在同一目录。",
  excluded: "不保留注释或格式，不支持外部引用、任意计算列、规则推理与其他厂商扩展。",
}

type Files = { model: string; ontology?: string; mapping?: string }
export function previewBundle(files: Files, physical: Model, actor: Actor): Model {
  if (actor.role === "viewer") throw new Error("仅编辑者和所有者可以预览新版本。")
  if ((files.ontology === undefined) !== (files.mapping === undefined))
    throw new Error("导入三份文件时请同时提供 model.yaml、ontology.yaml 和 mapping.yaml。")
  const model = named("model.yaml", () => importModel(files.model, physical))
  if (files.ontology === undefined || files.mapping === undefined) return model
  const inputs = [
    { file: "ontology.yaml", text: files.ontology, validate: validOntology, expected: exportOntology },
    { file: "mapping.yaml", text: files.mapping, validate: validMapping, expected: exportMapping },
  ]
  for (const item of inputs) {
    const value = named(item.file, () => readYaml(item.text))
    if (!item.validate(value))
      throw new Error(
        `${item.file} ${item.validate.errors?.[0]?.instancePath || "/"} 未通过 Apache Ossie ${version} 校验。`,
      )
    const path = difference(readYaml(item.expected(model)), value, "")
    if (path)
      throw new Error(`${item.file} ${path} 与 model.yaml 的实体、主键或字段映射不一致，请核对名称、引用和顺序。`)
  }
  return model
}

function named<T>(file: string, run: () => T) {
  try {
    return run()
  } catch (error) {
    throw new Error(`${file} ${error instanceof Error ? error.message : "无法读取文档。"}`)
  }
}

function difference(expected: unknown, actual: unknown, path: string): string | undefined {
  if (expected === actual) return
  if (
    expected === null ||
    actual === null ||
    typeof expected !== "object" ||
    typeof actual !== "object" ||
    Array.isArray(expected) !== Array.isArray(actual)
  )
    return path || "/"
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const pointer = `${path}/${key}`
    if (!Object.hasOwn(expected, key) || !Object.hasOwn(actual, key)) return pointer
    const mismatch = difference(Reflect.get(expected, key), Reflect.get(actual, key), pointer)
    if (mismatch) return mismatch
  }
}
