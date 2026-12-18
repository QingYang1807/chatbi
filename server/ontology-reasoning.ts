import type { Answer, Cell, Field, Metric, Model, Plan, Relation, Table } from "../shared/model"
import {
  relationPaths,
  type DependencyProof,
  type OntologyEvidence,
  type ProofLink,
  type ProofMetric,
  type ProofPath,
} from "../shared/ontology"
import { QueryClarification } from "../shared/intent"
import { analysisCatalog, ratioDefinition } from "./analysis"

function graph(model: Model) {
  const tables = new Map(model.tables.map((t) => [t.id, t]))
  const routes = new Map<string, Map<string, Relation[]>>()
  const proofs = new Map<Relation, ProofLink>()
  function table(id: string) {
    const found = tables.get(id)
    if (!found) throw new Error("当前范围没有这个实体，请选择可见实体。")
    return found
  }
  function check(edge: Relation): ProofLink {
    const prior = proofs.get(edge)
    if (prior) return prior
    const from = table(edge.from)
    const to = table(edge.to)
    const field = from.fields.find((f) => f.id === edge.field)
    const key = to.fields.find((f) => f.id === edge.key)
    if (!field || !key || to.key !== edge.key) throw new Error("关联字段不可用或目标不是主键。")
    if (field.type !== key.type) throw new Error("关联字段类型不一致，无法可靠匹配。")
    const values = new Set(to.rows.map((r) => r[edge.key]))
    if (
      values.size !== to.rows.length ||
      values.has("") ||
      values.has(null) ||
      to.rows.some((r) => r[edge.key] === undefined)
    )
      throw new Error("关联目标的主键不唯一或为空，已停止计算以免重复计数。")
    let empty = 0
    for (const row of from.rows) {
      if (row[edge.field] === null) {
        empty++
        continue
      }
      if (!values.has(row[edge.field])) throw new Error("当前范围内存在无法匹配的外键，请检查关联字段与数据版本。")
    }
    const link = {
      from: from.label,
      field: field.label,
      to: to.label,
      key: key.label,
      source: `${edge.from}.${edge.field}`,
      target: `${edge.to}.${edge.key}`,
      matched: from.rows.length - empty,
      empty,
      unique: values.size,
    }
    proofs.set(edge, link)
    return link
  }
  function reachable(from: string) {
    table(from)
    const cached = routes.get(from)
    if (cached) return cached
    const found = relationPaths(model, from)
    routes.set(from, found)
    return found
  }
  function route(from: string, to: string) {
    const path = reachable(from).get(to)
    if (!path) throw new Error("所选实体之间没有唯一的多对一关联路径。反向连接可能导致重复计数。")
    path.forEach(check)
    return path
  }
  function proof(from: string, to: string, fields: ProofPath["fields"]): ProofPath {
    return { from: table(from).label, to: table(to).label, fields, links: route(from, to).map(check) }
  }
  return { route, check, proof, reachable, table }
}

export function collectPaths(model: Model, from: string) {
  const verified = graph(model)
  return (to: string) => verified.route(from, to)
}
export function resolvePath(model: Model, from: string, to: string): Relation[] {
  return collectPaths(model, from)(to)
}

function definition(model: Model, metric: Metric): ProofMetric {
  const table = model.tables.find((t) => t.id === metric.table)
  const field = table?.fields.find((f) => f.id === metric.field)
  if (!table || !field) throw new Error("当前范围没有该指标所需的字段。")
  const target = `${metric.table}.${metric.field}`
  const expression =
    metric.agg === "distinct" ? `COUNT(DISTINCT ${target})` : `${metric.agg.toUpperCase()}(${target})`
  const title = `「${table.label}」的「${field.label}」`
  const operation = {
    sum: `对${title}求和，跳过空值。`,
    count: `统计${title}有值的记录数，重复值分别计数。`,
    distinct: `对${title}去重计数，空值不计入。不同分组可能包含相同对象，不能直接加总。`,
    min: `取${title}的最小非空值。`,
    max: `取${title}的最大非空值。`,
    avg: `将${title}的合计除以非空记录数。跨组时按明细重算，不能直接平均各组均值。`,
  }
  const entry = {
    id: metric.id,
    label: metric.label,
    aliases: metric.aliases ?? [],
    origin: `${table.label} · ${field.label}`,
    unit: metric.unit,
    formula: expression,
    rule: operation[metric.agg],
    description: metric.description,
  }
  if (metric.id !== "_margin") return entry
  const ratio = ratioDefinition(model)
  const profit = model.metrics.find((m) => m.id === ratio?.numerator)
  const revenue = model.metrics.find((m) => m.id === ratio?.denominator)
  if (!profit || !revenue || !table.fields.some((f) => f.id === profit.field))
    throw new Error("当前可见字段不足以计算毛利率。")
  return {
    ...entry,
    origin: `${table.label} · ${profit.label} / ${revenue.label}`,
    formula: `SUM(${profit.table}.${profit.field}) / SUM(${revenue.table}.${revenue.field}) × 100%`,
    rule: "先在同一范围分别汇总毛利润、销售额，再相除并转为百分比。销售额为零时无法计算，不能对各组百分比求平均。",
    description: undefined,
  }
}

function fieldRef(table: Table, field: Field, usage: ProofPath["fields"][number]["usage"]) {
  return { label: field.label, ref: `${table.id}.${field.id}`, usage }
}

function pathNotes(paths: ProofPath[]) {
  const links = new Set(paths.flatMap((path) => path.links))
  if (!links.size) return []
  return [
    "沿多对一关系匹配，每条来源记录最多对应一条目标记录。校验使用当前可见快照，未应用本次问数的时间和筛选条件。",
    ...([...links].some((link) => link.empty)
      ? ["存在空外键。左连接保留来源记录，按目标字段筛选时，未匹配的行可能被排除。"]
      : []),
  ]
}

export function ontologyEvidence(visible: Model, plan: Plan): OntologyEvidence {
  const model = analysisCatalog(visible)
  const verified = graph(model)
  const metrics = (plan.measures ?? [plan.metric]).map((id) => {
    const metric = model.metrics.find((m) => m.id === id)
    if (!metric) throw new Error("当前范围内没有这个指标。")
    return metric
  })
  const evidence = metrics.map((m) => definition(model, m))
  const refs: ProofPath["fields"] = []
  const add = (ref: string, usage: ProofPath["fields"][number]["usage"]) => {
    const table = model.tables.find((t) => ref.startsWith(`${t.id}.`))
    const field = table?.fields.find((f) => ref === `${table.id}.${f.id}`)
    if (!table || !field) throw new Error("当前范围内没有这个字段。")
    if (!refs.some((f) => f.ref === ref && f.usage === usage)) refs.push(fieldRef(table, field, usage))
  }
  if (plan.group) add(plan.group, "分组")
  for (const filter of plan.filters) add(filter.field, "筛选")
  const paths = [...new Set(metrics.map((m) => m.table))].flatMap((id) => {
    const root = verified.table(id)
    const date = root.fields.find((f) => f.type === "date")
    const all = date && (plan.start || plan.grain) ? [...refs, fieldRef(root, date, "时间")] : refs
    const destinations = new Set(all.map((f) => f.ref.split(".")[0]))
    return [...destinations].map((destination) =>
      verified.proof(
        id,
        destination,
        all.filter((f) => f.ref.startsWith(`${destination}.`)),
      ),
    )
  })
  const names = evidence.map((m) => m.label).join("、")
  const edges = new Set(paths.flatMap((p) => p.links))
  return {
    kind: "analysis",
    title: "口径与关联依据",
    summary: edges.size
      ? `${names} 使用 ${edges.size} 条已验证的多对一关系。`
      : `${names} 可从各自的来源表直接计算。`,
    metrics: evidence,
    paths,
    notes: pathNotes(paths),
  }
}

// The language model receives names and verified rules, never data rows,
// cardinality counts, connection metadata or free-form user descriptions.
export function ontologyContext(visible: Model) {
  const model = analysisCatalog(visible)
  const verified = graph(model)
  return {
    entities: model.tables.map((t) => ({
      id: t.id,
      label: t.label,
      key: t.key,
      fields: t.fields.map((f) => ({ id: f.id, label: f.label, type: f.type, aliases: f.aliases })),
      reachable: [...verified.reachable(t.id).keys()].filter((id) => id !== t.id),
    })),
    relationships: model.relations.map((edge) => {
      const proof = verified.check(edge)
      return { from: proof.source, to: proof.target, cardinality: "ManyToOne" }
    }),
    metrics: model.metrics.map((m) => ({
      id: m.id,
      label: m.label,
      aliases: m.aliases,
      unit: m.unit,
      formula: definition(model, m).formula,
    })),
  }
}

function normalize(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s?？!！。，,、'“”「」]/g, "")
}

type Subject =
  | { kind: "metric"; metric: Metric }
  | { kind: "entity"; table: Table }
  | { kind: "field"; table: Table; field: Field }

// Prefer the longest visible label, so “下单客户数” never becomes a loose
// reference to the customer entity, and “毛利率” wins over “毛利”.
function subjects(model: Model, q: string, fieldsOnly = false) {
  const matches: { token: string; subject: Subject; index: number }[] = []
  function match(subject: Subject, names: string[]) {
    for (const name of new Set(names)) {
      const token = normalize(name)
      const index = q.indexOf(token)
      if (index >= 0 && token) matches.push({ token, index, subject })
    }
  }
  if (!fieldsOnly) {
    for (const metric of model.metrics)
      match({ kind: "metric", metric }, [metric.label, metric.id, ...(metric.aliases ?? [])])
    for (const table of model.tables) match({ kind: "entity", table }, [table.label, table.id])
  }
  for (const table of model.tables) {
    for (const field of table.fields) {
      match({ kind: "field", table, field }, [
        field.label,
        `${table.label}.${field.label}`,
        `${table.id}.${field.id}`,
        ...(field.aliases ?? []),
      ])
    }
  }
  const picked: typeof matches = []
  for (const item of matches.sort((a, b) => b.token.length - a.token.length)) {
    if (picked.some((m) => item.index < m.index + m.token.length && m.index < item.index + item.token.length))
      continue
    const same = matches.filter((m) => m.token === item.token && m.subject.kind === item.subject.kind)
    if (new Set(same.map((m) => m.subject)).size > 1) {
      const labels = same.map((m) =>
        m.subject.kind === "field"
          ? `${m.subject.table.label}.${m.subject.field.label}`
          : m.subject.kind === "entity"
            ? m.subject.table.id
            : m.subject.metric.id,
      )
      throw new QueryClarification(
        "这里有多个同名对象，请指定实体或指标。",
        [...new Set(labels)].slice(0, 5).map((t) => `${t}的定义是什么`),
      )
    }
    picked.push(item)
  }
  return picked.sort((a, b) => a.index - b.index).map((m) => m.subject)
}

function commonSource(model: Model, verified: ReturnType<typeof graph>, targets: string[]) {
  const candidates = model.tables.filter((t) => targets.every((id) => verified.reachable(t.id).has(id)))
  const roots = candidates.filter(
    (t) => !candidates.some((other) => other !== t && verified.reachable(t.id).has(other.id)),
  )
  if (roots.length !== 1) throw new Error("这些实体没有唯一的多对一关联路径，请选择一个起始实体再问。")
  return roots[0].id
}

// A dependency observed on the visible rows never becomes a join or a
// constraint. Use only the same verified, directional paths as execution.
function dependencyProof(
  model: Model,
  verified: ReturnType<typeof graph>,
  fields: Extract<Subject, { kind: "field" }>[],
  paths: ProofPath[],
): DependencyProof {
  if (fields.length !== 2 || fields[0].field === fields[1].field) throw new Error("请指定两个不同的可见字段。")
  const ids = [...new Set(fields.map((s) => s.table.id))]
  const root = verified.table(commonSource(model, verified, ids))
  for (const id of ids) {
    const labels = fields.filter((s) => s.table.id === id).map((s) => fieldRef(s.table, s.field, "实体字段"))
    paths.push(verified.proof(root.id, id, labels))
  }
  const readers = fields.map((subject) => {
    const links = verified.route(root.id, subject.table.id).map((edge) => {
      const rows = verified.table(edge.to).rows
      return { edge, byKey: new Map(rows.map((row) => [row[edge.key], row])) }
    })
    return (row: Table["rows"][number]) => {
      let record: Table["rows"][number] | undefined = row
      for (const link of links) {
        if (!record) return null
        record = link.byKey.get(record[link.edge.field])
      }
      return record?.[subject.field.id] ?? null
    }
  })
  const observed = new Map<Cell, Cell>()
  const conflicts = new Set<Cell>()
  let empty = 0
  for (const row of root.rows) {
    const key = readers[0](row)
    const value = readers[1](row)
    if (key === null || value === null) {
      empty++
      continue
    }
    if (observed.has(key) && observed.get(key) !== value) conflicts.add(key)
    observed.set(key, value)
  }
  return {
    source: fields[0].field.label,
    target: fields[1].field.label,
    scope: root.label,
    matched: root.rows.length - empty,
    empty,
    distinct: observed.size,
    conflicts: conflicts.size,
    status: conflicts.size ? "conflict" : empty || !observed.size ? "incomplete" : "supported",
  }
}

export function askOntology(visible: Model, question: string, previous?: Plan): Answer | undefined {
  const q = normalize(question)
  const dependency = /唯一(确定|决定|定位|推出|推断|对应)|函数依赖|能否推断|可以推断/.test(q)
  const listMetrics =
    /(有哪些|有什么|哪些|列出|全部|所有|支持的)(业务|可用|分析|核心|可查的|的)?指标|指标(清单|列表|目录|有哪些|字典)/.test(
      q,
    )
  const listTables =
    /(有哪些|哪些|列出|全部|所有)(实体|数据表|表|对象)|实体(清单|列表|有哪些)|本体(结构|概览)|^(业务)?本体$/.test(
      q,
    )
  const listDimensions =
    /(哪些|什么|可用|支持的|所有|可选|全部)(分析|分组|的)?维度|维度有哪些|怎么拆分|哪些字段|字段有哪些/.test(q)
  const relationship =
    dependency ||
    /对应.+吗|怎么对应|如何对应/.test(q) ||
    /关联|关系路径|之间的关系|是什么关系|什么关系|有何关系|的关系|关系$|怎么连接|如何连接|主键|外键|多对一|一对多|重复计|重复统计|重复汇总|数据血缘|血缘路径|为什么.*(能|可以)按|如何按|可以按.+吗|能否按|能按.+吗/.test(
      q,
    )
  const compareNames =
    /有什么区别|有何不同|有什么不同|有何区别|什么差别|区别是什么|是一样的?吗|是同一(个)?指标|是同义词/.test(q)
  const meaning =
    compareNames ||
    /口径|如何计算|怎么计算|怎么算|怎样计算|统计规则|计算方法|计算公式|来自哪|怎么来的|来源表|哪个字段|什么字段|定义|别名|同义词|代表什么|什么含义|什么意思|是什么|^什么是|解释一下|解释下|^解释|^介绍|包含退款|扣除.{0,3}退款|支持哪些/.test(
      q,
    )
  if (!listMetrics && !listTables && !listDimensions && !relationship && !meaning) return
  // A request to interpret a prior result concerns its numbers unless the
  // user explicitly asks for the underlying definition or relationship.
  if (
    !relationship &&
    !listMetrics &&
    !listTables &&
    !listDimensions &&
    !/口径|计算|公式|怎么算|定义|同义词|字段|别名/.test(q) &&
    /(?:解读|解释|分析|总结|诊断).*(?:结果|这组|上一个|上一条|变化|原因|趋势|涨跌|图表|上面|刚才|数据|现象|表现|为什么|上升|下降|增长|减少)/.test(
      q,
    )
  )
    return
  if (
    !listMetrics &&
    !listTables &&
    !listDimensions &&
    !relationship &&
    !/口径|定义|怎么算|怎么计算|计算公式/.test(q) &&
    /最高|最低|多少|第一名|最多|最少|同比|环比|排名/.test(q)
  )
    return
  const model = analysisCatalog(visible)
  const found = subjects(model, q, dependency)
  const verified = graph(model)
  const selected = [...new Set(found.flatMap((s) => (s.kind === "metric" ? [s.metric] : [])))]
  const entityIds = [...new Set(found.flatMap((s) => (s.kind === "metric" ? [] : [s.table.id])))]
  const usePrevious =
    !!previous &&
    /(这个|这项|这次|刚才|刚刚|它的|上个|上次|上述|上面|该指标|当前|^怎么算|^口径|^怎么计算|^如何计算)/.test(q)
  const prior = usePrevious ? model.metrics.find((m) => m.id === previous?.metric) : undefined
  const measures = listMetrics
    ? model.metrics.filter((m) => !entityIds.length || entityIds.includes(m.table))
    : selected.length
      ? selected
      : prior
        ? [prior]
        : []
  if (
    !found.length &&
    !prior &&
    !listMetrics &&
    !listDimensions &&
    !listTables &&
    !relationship &&
    !/口径|别名|可见指标|业务本体|字段|哪一列|这一列|这个指标|该指标|怎么计算|怎么算/.test(q)
  )
    return
  const anchor = measures[0] ?? model.metrics.find((m) => m.id === previous?.metric) ?? model.metrics[0]
  if (!anchor) throw new Error("当前可见数据中没有可用指标。")
  const metricProofs = measures.slice(0, 20).map((m) => definition(model, m))
  const paths: ProofPath[] = []
  const notes: string[] = []
  const titles: string[] = []
  const proof = dependency
    ? dependencyProof(
        model,
        verified,
        found.flatMap((s) => (s.kind === "field" ? [s] : [])),
        paths,
      )
    : undefined
  if (proof) {
    const pair = `「${proof.source}」唯一确定「${proof.target}」`
    if (proof.conflicts)
      titles.push(`不能由${pair}。有 ${proof.conflicts} 个不同的${proof.source}值分别对应多个${proof.target}值。`)
    if (proof.status === "supported")
      titles.push(
        `在当前可见快照中，可以由${pair}。所有 ${proof.distinct} 个不同的${proof.source}值都只对应一个${proof.target}值。`,
      )
    if (proof.status === "incomplete")
      titles.push(`无法确认能否由${pair}。已配对的记录没有冲突，但仍有缺失值或样本不足。`)
    notes.push("结论仅适用于当前可见数据，不作为永久业务规则，也不会新增关联。")
  } else if (listMetrics) {
    titles.push(`当前范围有 ${measures.length} 个可用指标。`)
    if (measures.length > metricProofs.length) notes.push("先展示前 20 项，请输入具体名称查看更多口径。")
  } else if (listTables) {
    titles.push(
      `可见实体有${model.tables.map((t) => t.label).join("、")}，共有 ${model.relations.length} 条关联。`,
    )
    for (const edge of model.relations) paths.push(verified.proof(edge.from, edge.to, []))
  } else if (listDimensions) {
    const source = measures[0]?.table ?? entityIds[0] ?? model.tables[0].id
    const columns = /哪些字段|字段有哪些/.test(q)
    const reachable = columns ? [source] : [...verified.reachable(source).keys()]
    for (const id of reachable) {
      const table = verified.table(id)
      const fields = table.fields.filter(
        (f) =>
          columns ||
          (f.type !== "number" &&
            f.id !== table.key &&
            !model.relations.some((r) => r.from === id && r.field === f.id)),
      )
      if (fields.length)
        paths.push(
          verified.proof(
            source,
            id,
            fields.map((f) => fieldRef(table, f, columns ? "实体字段" : "可选维度")),
          ),
        )
    }
    const labels = paths.flatMap((p) => p.fields.map((f) => f.label))
    titles.push(
      `${measures[0]?.label ?? verified.table(source).label}有 ${labels.length} 个${columns ? "可见字段" : "可选维度"}${labels.length ? `，包括${labels.slice(0, 8).join("、")}` : ""}。`,
    )
  } else if (entityIds.length || relationship) {
    if (!entityIds.length && usePrevious && previous?.group) {
      const evidence = ontologyEvidence(visible, previous)
      paths.push(...evidence.paths)
    } else {
      if (!entityIds.length) throw new Error("当前范围内没有匹配的实体或字段，请使用可见的维度名称。")
      const specific = found.flatMap((s) => (s.kind === "field" ? [s] : []))
      const fieldOnly =
        !measures.length &&
        specific.length > 0 &&
        entityIds.length === 1 &&
        !found.some((s) => s.kind === "entity") &&
        !/按.+(分析|分组|拆分|汇总|统计|看)/.test(q)
      if (fieldOnly) {
        const types = { text: "文本", number: "数值", date: "日期" }
        for (const s of new Set(specific)) {
          const aliases = s.field.aliases?.join("、")
          const key = s.table.key === s.field.id ? "，也是该实体的主键" : ""
          titles.push(
            `「${s.field.label}」是「${s.table.label}」的${types[s.field.type]}字段${key}${aliases ? `，别名包括${aliases}` : ""}。`,
          )
        }
        if (specific.length > 1 && relationship)
          titles.push("这些字段属于同一实体。是否存在唯一对应关系，需要检查当前快照。")
      }
      const root =
        measures[0]?.table ??
        (fieldOnly || /^从/.test(q)
          ? entityIds[0]
          : entityIds.length > 1
            ? commonSource(model, verified, entityIds)
            : specific.length && verified.reachable(model.tables[0].id).has(entityIds[0])
              ? model.tables[0].id
              : entityIds[0])
      if (
        /按.+(分析|分组|拆分|汇总|统计|看)/.test(q) &&
        !specific.length &&
        !found.some((s) => s.kind === "entity" && s.table.id !== root)
      )
        throw new Error("当前范围没有匹配的维度字段，请重新指定。")
      for (const id of entityIds) {
        const fields = specific
          .filter((s) => s.table.id === id)
          .map((s) =>
            fieldRef(s.table, s.field, fieldOnly || (!measures.length && relationship) ? "实体字段" : "分组"),
          )
        if (id !== root || fields.length) paths.push(verified.proof(root, id, fields))
      }
      if (!paths.length) {
        const table = verified.table(root)
        if (relationship && !/主键/.test(q)) {
          for (const edge of model.relations.filter((r) => r.from === root || r.to === root))
            paths.push(verified.proof(edge.from, edge.to, []))
        }
        if (!paths.length)
          paths.push(
            verified.proof(
              root,
              root,
              table.fields.map((f) => fieldRef(table, f, "实体字段")),
            ),
          )
        const key = table.fields.find((f) => f.id === table.key)
        titles.push(key ? `${table.label}以「${key.label}」为主键。` : `${table.label}没有声明主键。`)
      }
      if (paths.length > 1 && entityIds.length > 1 && !entityIds.includes(root))
        titles.push(
          `两者通过「${verified.table(root).label}」共同关联，不能由此推出它们之间存在直接的一对一关系。`,
        )
    }
    const steps = paths
      .filter((path) => path.links.length)
      .map((path) => [path.from, ...path.links.map((edge) => edge.to)].join(" → "))
    const levels = paths.flatMap((path) =>
      path.fields.filter((f) => f.usage === "分组").map((f) => `「${path.to}」的「${f.label}」`),
    )
    if (steps.length) {
      if (levels.length) titles.push(`可以按${levels.join("、")}分组。`)
      titles.push(`关联路径为${steps.join("、")}，每一步都是多对一，来源记录不会因连接而重复。`)
    }
    if (!steps.length && !titles.length) titles.push(`所选字段直接来自「${paths[0]?.from}」，不需要跨表连接。`)
  } else if (!measures.length) {
    throw new QueryClarification(
      "请指定当前可见的业务指标或实体。",
      model.metrics.slice(0, 4).map((m) => `${m.label}怎么计算`),
    )
  }
  if (compareNames && selected.length === 1 && found.filter((s) => s.kind === "metric").length > 1)
    titles.push(`这些名称指向同一指标「${selected[0].label}」。`)
  if (compareNames && selected.length > 1)
    titles.push(`「${selected.map((m) => m.label).join("」与「")}」是分别定义的指标。`)
  if (!listMetrics && !listTables)
    for (const item of metricProofs.slice(0, 3)) titles.push(`${item.label}的口径是${item.rule}`)
  const summary = titles.join("")
  const evidence: OntologyEvidence = {
    kind: "explanation",
    dependency: proof,
    title: proof
      ? "字段依赖检查"
      : listMetrics
        ? "可用指标"
        : listTables
          ? "实体关系"
          : listDimensions
            ? "字段与维度"
            : paths.length
              ? "关联依据"
              : "指标口径",
    summary,
    metrics: metricProofs,
    paths,
    notes: [...notes, ...pathNotes(paths)],
  }
  // Metadata answers are rendered as explanations, without a numeric chart.
  // Keep the scoped analytical plan for a subsequent follow-up turn.
  const group = paths.flatMap((path) => path.fields).filter((f) => f.usage === "分组")
  const plan =
    previous?.metric === anchor.id
      ? previous
      : {
          metric: anchor.id,
          filters: [],
          ...(measures.length === 1 && group.length === 1 ? { group: group[0].ref } : {}),
        }
  return {
    ontology: evidence,
    source: "semantic",
    title: evidence.title,
    summary,
    metric: anchor,
    plan,
    total: measures.length,
    rows: [],
    sql: "",
    params: [],
    chart: "number",
  }
}
