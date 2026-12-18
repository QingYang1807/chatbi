import { QueryClarification } from "../shared/intent"
import type { Cell, Model, Table } from "../shared/model"
import type { DependencyProof, OntologyEvidence } from "../shared/ontology"

export function normalize(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s?？!！。，,、'“”「」]/g, "")
}

// Resolve every level, including intermediate fields. A partial match could
// incorrectly turn "A → hidden field → C" into a successful A → C check.
export function dependencyRequest(model: Model, q: string) {
  const operator =
    /(?:是否可以|是否能够|是否能|是否|能否|能不能|能够|能|可以|可|是不是)?(?:唯一(?:确定|决定|定位|推出|推断|对应)|上卷到|上卷至|归并到|归并至)|能否推断|可以推断/
  const arrows = /→|->/
  const reverse = /(?:是否)?函数依赖于|(?:是否可以|可以|是否|能否|能|可)下钻到/
  if (
    !operator.test(q) &&
    !reverse.test(q) &&
    !/函数依赖|(?:检查|验证|校验)层级/.test(q) &&
    !(arrows.test(q) && /层级/.test(q))
  )
    return
  const query = q.replace(/^(?:请帮我|请问|请|帮我)?(?:检查|验证|校验)?(?:一下)?/, "")
  const scope = query.match(/^以(.+?)为(?:事实表|粒度|起点):?/)
  const text = query
    .slice(scope?.[0].length ?? 0)
    .replace(/^(?:检查|验证|校验)?(?:字段依赖|函数依赖|层级):?/, "")
    .replace(/(?:的?层级(?:是否)?(?:关系)?(?:成立|有效)?|是否成立|吗|么|呢)+$/, "")
  const unordered = text.match(/^(.+?)(?:和|与)(.+?)(?:之间)?(?:是否)?(?:有|存在|满足|是)?函数依赖(?:关系)?$/)
  const names = unordered
    ? unordered.slice(1)
    : arrows.test(text)
      ? text.split(arrows)
      : reverse.test(text)
        ? text.split(reverse).reverse()
        : text.split(operator)
  if (names.length < 2 || names.length > 5 || names.some((n) => !n))
    throw new Error("请按从细到粗的顺序指定 2 至 5 个字段，例如「检查层级：城市 → 地区」。")
  const qualified = model.tables.flatMap((table) =>
    table.fields.map((field) => ({
      field,
      table,
      ref: `${table.id}.${field.id}`,
    })),
  )
  const condition = scope?.[0] ?? ""
  const fields = names.map((name, index) => {
    const exact = qualified.filter((f) => normalize(f.ref) === name)
    const matches = exact.length
      ? exact
      : qualified.filter((f) =>
          [f.field.label, `${f.table.label}.${f.field.label}`, ...(f.field.aliases ?? [])].some(
            (token) => normalize(token) === name,
          ),
        )
    if (!matches.length)
      throw new Error(
        `第 ${index + 1} 个字段无法匹配。请使用可见字段名或表名.字段名，依赖检查不接受临时筛选条件。`,
      )
    if (matches.length > 1)
      throw new QueryClarification(
        "存在同名字段，请指定所属实体。",
        matches.slice(0, 5).map((f) => `${condition}检查层级：${names.with(index, f.ref).join(" → ")}`),
      )
    return matches[0]
  })
  if (new Set(fields.map((f) => f.ref)).size !== fields.length)
    throw new Error("请选择不同的字段，不能重复使用同一层级。")
  if (unordered)
    throw new QueryClarification(
      "字段依赖具有方向，请选择从哪个字段开始检查。",
      [fields, fields.toReversed()].map((order) => `${condition}检查层级：${order.map((f) => f.ref).join(" → ")}`),
    )
  return {
    fields,
    scope: scope?.[1],
    question: `检查层级：${fields.map((f) => f.ref).join(" → ")}`,
  }
}

type Column = { label: string; ref: string; values: Cell[] }
export function dependencyAudit(root: Table, columns: Column[]) {
  if (columns.length === 2) {
    const dependency = checkPair(root, columns[0], columns[1])
    const pair = `「${dependency.source}」唯一确定「${dependency.target}」`
    const summary =
      dependency.status === "conflict"
        ? `不能由${pair}。有 ${dependency.conflicts} 个不同的${dependency.source}值分别对应多个${dependency.target}值。`
        : dependency.status === "incomplete"
          ? `无法确认能否由${pair}。已配对的记录没有冲突，但仍有缺失值或样本不足。`
          : `在当前可见快照中，可以由${pair}。所有 ${dependency.distinct} 个不同的${dependency.source}值都只对应一个${dependency.target}值。`
    return { dependency, title: "字段依赖检查", summary }
  }
  // Check each pair on its own usable rows. Dropping a record because some
  // unrelated middle level is missing could erase a real counterexample.
  const steps = columns.slice(1).map((target, i) => checkPair(root, columns[i], target))
  const endpoints = checkPair(root, columns[0], columns[columns.length - 1])
  const checks = [...steps, endpoints]
  const conflict = checks.find((s) => s.status === "conflict")
  const hierarchy: NonNullable<OntologyEvidence["hierarchy"]> = {
    steps,
    endpoints,
    status: conflict ? "conflict" : checks.some((s) => s.status === "incomplete") ? "incomplete" : "supported",
  }
  const summary = conflict
    ? `层级不成立。「${conflict.source}」有 ${conflict.conflicts} 个值分别对应多个「${conflict.target}」值，不能沿这条层级唯一归并。`
    : hierarchy.status === "incomplete"
      ? "层级证据不足。可配对记录中未发现冲突，但有缺失值或没有可检查的记录。"
      : `当前可见快照中，${columns.map((c) => c.label).join(" → ")} 的 ${steps.length} 段映射均可逐级唯一归并。`
  return { hierarchy, title: "层级检查", summary }
}

function checkPair(root: Table, source: Column, target: Column): DependencyProof {
  const observed = new Map<Cell, { value: Cell; first: number; second?: number; rows: number }>()
  const reverse = new Map<Cell, Cell>()
  const reverseConflicts = new Set<Cell>()
  let missingSource = 0
  let missingTarget = 0
  let missingBoth = 0
  source.values.forEach((key, index) => {
    const value = target.values[index]
    if (key === null && value === null) {
      missingBoth++
      return
    }
    if (key === null) {
      missingSource++
      return
    }
    if (value === null) {
      missingTarget++
      return
    }
    const entry = observed.get(key) ?? { value, first: index + 1, rows: 0 }
    entry.rows++
    if (entry.value !== value) entry.second ??= index + 1
    observed.set(key, entry)
    if (reverse.has(value) && reverse.get(value) !== key) reverseConflicts.add(value)
    reverse.set(value, key)
  })
  const empty = missingSource + missingTarget + missingBoth
  // Ordinals are relative to the projected source, never raw data or keys.
  const conflicts = [...observed.values()].flatMap((entry) =>
    entry.second ? [{ first: entry.first, second: entry.second, rows: entry.rows }] : [],
  )
  return {
    source: source.label,
    target: target.label,
    scope: root.label,
    matched: root.rows.length - empty,
    empty,
    distinct: observed.size,
    conflicts: conflicts.length,
    status: conflicts.length ? "conflict" : empty || !observed.size ? "incomplete" : "supported",
    audit: {
      sourceRef: source.ref,
      targetRef: target.ref,
      reverseConflicts: reverseConflicts.size,
      reverseDistinct: reverse.size,
      missingSource,
      missingTarget,
      missingBoth,
      conflictRows: conflicts.reduce((sum, entry) => sum + entry.rows, 0),
      examples: conflicts.slice(0, 3),
    },
  }
}
