import { modelAvailable, proposeIntent, type Proposal } from "./model-router"
import { Database } from "bun:sqlite"
import { z } from "zod"
import type { Answer, Cell, Field, Metric, Model, Plan, Provider, Relation, Table } from "../shared/model"
import { QueryClarification, resolveIntent } from "../shared/intent"
import { analysisCatalog, planMeasures, ratioDefinition } from "./analysis"
import { executePivot } from "./pivot"
import { precision } from "./reconcile"
import { collectPaths } from "./ontology-reasoning"
export { QueryClarification }

export const planSchema = z.strictObject({
  metric: z.string().min(1),
  measures: z.array(z.string()).min(1).max(6).optional(),
  contribution: z.boolean().optional(),
  drivers: z.boolean().optional(),
  rankBy: z.enum(["growth", "delta"]).optional(),
  direction: z.enum(["up", "down"]).optional(),
  relative: z.string().min(1).max(40).optional(),
  ratio: z
    .strictObject({
      label: z.literal("毛利率"),
      scale: z.literal(100),
      numerator: z.string(),
      denominator: z.string(),
    })
    .optional(),
  group: z.string().optional(),
  pivot: z.string().min(1).optional(),
  grain: z.enum(["day", "week", "month", "year"]).optional(),
  start: z.iso.date().optional(),
  end: z.iso.date().optional(),
  filters: z
    .array(z.strictObject({ field: z.string(), value: z.union([z.string(), z.number(), z.null()]) }))
    .max(20),
  limit: z.int().min(1).max(366).optional(),
  order: z.enum(["desc", "asc"]).optional(),
  compare: z.enum(["previous", "year"]).optional(),
})

export async function ask(
  data: Model,
  question: string,
  previous?: Plan,
  options?: {
    space?: string
    db?: Database
    mode?: "rules" | "model" | "hybrid"
    provider?: Provider
    signal?: AbortSignal
  },
): Promise<Answer> {
  options?.signal?.throwIfAborted()
  const model = analysisCatalog(data)
  if (!question.trim() || question.length > 500) throw new Error("请用 1 至 500 个字符描述问题。")
  if (options?.mode !== "model") {
    try {
      return answer(model, question, parse(model, question, previous))
    } catch (error) {
      if (!(error instanceof Wording)) throw error
      if (/预测|未来|原因|为何|为什么|归因|预计|明年|下个月|下周|forecast|predict|why/i.test(question))
        throw new Error("目前可汇总和比较已有数据，暂不支持预测或因果归因。")
      if (options?.mode === "rules" || (!options?.provider && !modelAvailable())) throw error
      if (/不含|不要|除外|除去|剔除|排除|高于|低于|超过|大于|小于|不少于|增长率最高|中位|[<>]/i.test(question))
        throw error
    }
  }
  const result = await proposeIntent(
    question,
    model,
    previous,
    options?.space,
    options?.db,
    options?.provider,
    options?.signal,
  )
  options?.signal?.throwIfAborted()
  try {
    const plan = validateProposal(model, question, result.proposal, previous)
    return {
      ...answer(model, question, plan),
      source: "llm",
      rewrite: result.proposal.wording,
      usage: result.usage,
    }
  } catch (error) {
    if (error instanceof Wording && error.confirmable)
      throw new QueryClarification("模型提出以下口径，请核对时间、指标和筛选条件后选择。", [
        result.proposal.wording,
      ])
    throw error
  }
}

type Suggestion = { metric: string; clarify?: boolean }
export function validateProposal(model: Model, question: string, proposal: Proposal, previous?: Plan) {
  const plan = parse(model, proposal.wording, previous)
  const target = model.metrics.find((m) => m.label === proposal.metric)
  const suggestion: Suggestion = { metric: plan.metric }
  const original = parse(model, question, previous, suggestion)
  if (!target || target.id !== plan.metric || differs(original, plan)) {
    throw new Error("改写改变了查询条件，请明确指定时间、筛选条件和指标。")
  }
  if (suggestion.clarify) {
    // A clarification is replayed as a fresh message. It must carry all
    // inherited constraints even when the caller discards the prior plan.
    if (previous && differs(plan, parse(model, proposal.wording))) throw new Error("候选问句缺少前文条件。")
    throw new Wording("请确认模型建议的口径。", true)
  }
  return original
}

function differs(original: Plan, plan: Plan) {
  return (
    original.metric !== plan.metric ||
    original.start !== plan.start ||
    original.end !== plan.end ||
    original.compare !== plan.compare ||
    original.group !== plan.group ||
    original.pivot !== plan.pivot ||
    original.grain !== plan.grain ||
    original.limit !== plan.limit ||
    original.order !== plan.order ||
    original.rankBy !== plan.rankBy ||
    original.direction !== plan.direction ||
    original.drivers !== plan.drivers ||
    original.contribution !== plan.contribution ||
    JSON.stringify(original.measures) !== JSON.stringify(plan.measures) ||
    original.filters.length !== plan.filters.length ||
    original.filters.some((f) => !plan.filters.some((v) => v.field === f.field && v.value === f.value))
  )
}

class Wording extends Error {
  constructor(
    message: string,
    readonly confirmable = false,
  ) {
    super(message)
  }
}

function answer(model: Model, question: string, plan: Plan) {
  const result = execute(model, plan)
  const count = compact(question).match(/([\d一二两三四五六七八九十]+)个([^个]+?)(?:各|分别)/)
  if (count && plan.group && !plan.limit) {
    const field = model.tables.flatMap((t) => t.fields.filter((f) => `${t.id}.${f.id}` === plan.group))[0]
    if (field && names(field).includes(count[2]) && result.rows.length !== numeral(count[1]))
      throw new Error(`当前条件有 ${result.rows.length} 个${field.label}，请指定目标范围或去掉数量限制。`)
  }
  if (/占比|构成|份额|饼图/.test(question)) {
    if (plan.limit || result.total <= 0 || result.rows.some((r) => r.value < 0))
      throw new Error("占比要求完整分组、非负值及非零合计。")
    const first = result.rows[0]
    result.chart = "pie"
    result.summary += `${first.label}占 ${((100 * first.value) / result.total).toFixed(1)}%。`
  }
  if (/柱状图|条形图/.test(question) && result.chart !== "number") result.chart = "bar"
  return result
}

function compact(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s,，。?？！!、：:“”《》]/g, "")
}

function names(item: Field | Metric) {
  return [item.label, ...(item.aliases ?? []), item.id].map(compact).filter(Boolean)
}

// Bind both sides of an edit to the active plan. A mention of the old
// value is a precondition, not a second filter to silently discard.
function amend(model: Model, previous: Plan, phrase: string): Plan | undefined {
  const text = phrase.replace(/(?:其他|其它|其余)(?:条件|范围|口径)?(?:保持)?(?:不变|不动|照旧)$/, "")
  const replacement = text.match(
    /^(?:把|将)?(?:(?:上次|刚才|之前|前面|上面|当前|原来|上一个问题|上一问|这次)?(?:那张|这张)?(?:图表|图|结果|表格)?(?:里|中)?的)?(.+?)(?:替换为|替换成|改成|改为|换成|换为|切换成|切换为)(.+)$/,
  )
  const addition = text.match(
    /^(?:再|另外|还|同时)?(?:加上|增加|新增|添加|加一个)(?:一个|一条)?(?:筛选条件|筛选|条件)?(.+?)(?:(?:这个|这条)?(?:筛选条件|筛选|条件))?$/,
  )
  if (!replacement && !addition) return
  const from = replacement?.[1]
  const to = replacement?.[2] ?? addition?.[1]
  if (!to) return
  const metric = model.metrics.find((m) => m.id === previous.metric)
  const fields = model.tables.flatMap((table) =>
    table.fields.map((field) => ({ id: `${table.id}.${field.id}`, field })),
  )
  const active = fields.find((f) => f.id === previous.group)
  const column = fields.find((f) => f.id === previous.pivot)
  const selected = model.metrics.filter((m) => names(m).includes(to))
  if (from && (/^(?:时间|日期|时间范围)$/.test(from) || previous.relative === from)) {
    if (!previous.start) throw new Error("上次查询没有指定时间范围。")
    const table = model.tables.find((t) => t.id === metric?.table)
    const range = period(to, table && dates(table)?.end, previous.end)
    if (range.rest || !range.start || !range.end) throw new Error("请输入完整的新时间范围。")
    return { ...previous, start: range.start, end: range.end, relative: range.relative }
  }
  if (from && metric && (names(metric).includes(from) || /^(?:指标|度量|统计指标)$/.test(from))) {
    if (selected.length !== 1 || previous.measures) throw new Error("请指定唯一的替换指标。")
    const changed = resolveIntent(previous, { type: "setMetric", metric: selected[0].id }, model)
    if (changed.kind !== "ready") throw new Error(changed.message)
    return changed.plan
  }
  const replaceColumn =
    from && column && (names(column.field).includes(from) || /^(?:列|列维度|交叉维度)$/.test(from))
  if (
    replaceColumn ||
    (from && active && (names(active.field).includes(from) || /^(?:分组|维度|分组维度|行维度)$/.test(from)))
  ) {
    const targets = fields.filter((f) => f.field.type === "text" && names(f.field).includes(to))
    if (targets.length !== 1) throw new Error("请指定一个可用的新分组维度。")
    return replaceColumn ? { ...previous, pivot: targets[0].id } : { ...previous, group: targets[0].id }
  }
  if (addition && selected.length === 1) {
    return { ...previous, measures: [...(previous.measures ?? [previous.metric]), selected[0].id] }
  }
  if (addition && /^(?:同比|环比)$/.test(to)) return { ...previous, compare: to === "同比" ? "year" : "previous" }
  const matched = previous.filters.filter(
    (f) =>
      compact(String(f.value)) === from ||
      fields.some((item) => item.id === f.field && from && names(item.field).includes(from)),
  )
  if (from && matched.length !== 1) {
    if (/^按原条件|^再|^继续/.test(from)) return
    throw new Error("原条件与上一问不符，请确认需要替换的指标、维度或筛选值。")
  }
  const target = recognizeFields(model, to)
  if (target.filters.length !== 1 || target.group || target.date || target.rest.replace(/是|为|等于|[ =]/g, ""))
    throw new Error("请指定一个完整且可用的筛选值。")
  const filter = target.filters[0]
  if (from && matched[0].field !== filter.field) throw new Error("新旧筛选值属于不同维度，请分别修改。")
  if (addition && previous.filters.some((f) => f.field === filter.field && f.value !== filter.value))
    throw new Error("该维度已有筛选，请明确要替换哪个值。")
  const result = resolveIntent(previous, { type: "setFilter", ...filter }, model)
  if (result.kind !== "ready") throw new Error(result.message)
  if (previous.pivot === filter.field) return { ...result.plan, pivot: undefined }
  if (previous.group !== filter.field) return result.plan
  return {
    ...result.plan,
    group: previous.pivot,
    pivot: undefined,
    contribution: undefined,
    order: undefined,
    limit: undefined,
    rankBy: undefined,
    direction: undefined,
  }
}

// Preserve explicitly registered wording. The conversational forms below only
// apply when the corresponding measurement is actually available.
function spoken(text: string, model: Model, previous?: Plan) {
  const known = new Set(model.metrics.flatMap(names))
  const typo = text.match(/销售[饿恶]|销受额|消售额|毛利闰|订丹量/)
  if (typo && !known.has(typo[0])) {
    const label = typo[0].startsWith("毛") ? "毛利润" : typo[0].startsWith("订") ? "订单量" : "销售额"
    if (known.has(label)) throw new QueryClarification("是否使用这个指标？", [text.replace(typo[0], label)])
  }
  const terms: Record<string, string> = {
    成交多少钱: "销售额",
    赚了多少毛利: "毛利润",
    毛利: "毛利润",
    单子: "订单量",
    订单笔数: "订单量",
    最赚钱: "毛利润最高",
    最挣钱: "毛利润最高",
  }
  const profit = model.metrics.filter((m) => /利润|毛利|净利/.test(m.label) && !m.label.endsWith("率"))
  const concepts = [
    {
      forms: /成交单数|下单笔数|订单总笔数|成交订单数|成交订单量|订单总量|成交笔数/g,
      labels: ["订单量", "订单数"],
    },
    { forms: /销售总额|销售金额合计|成交金额合计/g, labels: ["销售额"] },
    {
      forms: /每笔订单平均多少钱|平均每单金额|每单平均多少钱|平均每单多少钱|平均一单多少钱|一单平均多少钱/g,
      labels: ["客单价"],
    },
    {
      forms: /(?:多少|几)(?:[个位名家]?(?:不同的?)?客户|个人|人)(?:下过?单|买过)/g,
      labels: ["去重客户数", "下单客户数", "客户数"],
    },
    {
      forms: /(?:成交|卖出?|下|接|出)了?(?:多少|几)(?:笔订单|个订单|单)|(?:多少|几)(?:笔|个)订单/g,
      labels: ["订单量", "订单数"],
    },
  ]
  const phrases = concepts.reduce((sentence, concept) => {
    const label = concept.labels.find((v) => known.has(v))
    if (!label) return sentence
    return sentence.replace(concept.forms, (word) =>
      [...known].some((t) => t.includes(word) && sentence.includes(t)) ? word : label,
    )
  }, text)
  const sales = phrases.replace(/[多少]?卖出?了?(?:多少|几)(元|块钱|钱|件|单)?/g, (word, unit?: string) => {
    if ([...known].some((t) => t.includes(word) && text.includes(t))) return word
    const amount = known.has("销售额") ? "销售额" : undefined
    const quantity = known.has("销量") ? "销量" : undefined
    if (!unit) {
      const candidates = model.metrics.filter((m) => names(m).some((name) => name === amount || name === quantity))
      if (candidates.some((m) => names(m).some((name) => phrases.includes(name)))) return ""
      if (
        previous &&
        !previous.measures &&
        candidates.some((m) => m.id === previous.metric) &&
        /同比|环比|去年同期|上年同期/.test(phrases)
      )
        return ""
      if (amount && quantity)
        throw new QueryClarification("你想查询销售金额还是件数？", [
          text.replace(word, amount),
          text.replace(word, quantity),
        ])
    }
    if (unit === "件") return quantity ?? word
    if (unit === "单") return known.has("订单量") ? "订单量" : word
    return amount ?? (!unit ? quantity : undefined) ?? word
  })
  const unambiguous = sales.replace(
    /赚了多少毛利|赚了?多少(?:钱|元)|成交多少钱|毛利(?!润|率)|单子|订单笔数|最赚钱|最挣钱/g,
    (word) => {
      if ([...known].some((t) => t.includes(word) && text.includes(t))) return word
      if (/^赚.*[钱元]$/.test(word)) {
        if (profit.length > 1)
          throw new QueryClarification(
            "请指定利润口径。",
            profit.map((m) => text.replace(word, m.label)),
          )
        return profit[0]?.agg === "sum" && /^(?:营业|销售|毛|净)?利润$|^(?:毛利|净利)$/.test(profit[0].label)
          ? profit[0].label
          : word
      }
      const label = terms[word]
      if (label === "毛利润最高" && profit.length > 1)
        throw new QueryClarification(
          "请指定利润口径。",
          profit.map((m) => text.replace(word, `${m.label}最高`)),
        )
      return known.has(label.replace("最高", "")) ? label : word
    },
  )
  return unambiguous
    .replace(/^(能不能|能否|能|可以)?(请你|帮我|给我)?(盘一盘|盘点一下|算一算|算算)/, "")
    .replace(/^(我们公司|我们|公司)(?=今年|本月|本季|去年|上月)/, (word) =>
      model.tables.some((t) => t.fields.some((f) => names(f).some((n) => word.includes(n)))) ? word : "",
    )
    .replace(/^(帮忙|麻烦你|麻烦|请你|请帮我|我想了解)(?:查查|帮我)?/, "")
    .replace(
      /^(?:能不能|能否|可以|能)?(?:麻烦)?(?:帮我|帮忙|给我|请)?(?:列|拉|调|查|看|算)(?:出来|一下|一份|个|下|出)/,
      "",
    )
    .replace(
      /^(?:在)?(?:同样|相同|一样|原来|刚才|上述|上面)(?:的)?(?:条件|口径|范围|筛选)(?:下|不变)?/,
      "按原条件",
    )
    .replace(
      /^(?:这|那|上面|刚才)(?:个|些|的)?(?:范围|条件|口径|筛选)(?:下)?(?=换成|改为|换为|改成|继续|也)/,
      "按原条件",
    )
    .replace(/^(?:只|仅)(?:保留|筛选|筛|统计|查|算|要)/, "只看")
    .replace(/(?:对比|比较|相比|跟|较|对照|比)(?=(?:去年|上年)同期)/g, "")
    .replace(/(?:今年以来|年初至今)/g, "今年")
    .replace(/([\d一二三四五六七八九十])月份/g, "$1月")
    .replace(/哪一个/g, "哪个")
    .replace(/(?:合在|放在|放到|摆在)?一起(?:看|列出|展示)|并排列出/g, "同时")
    .replace(/(?:附上|附带|还要|也要|顺带|另外给出|补上|加上|带上|也带上)(?=同比|环比|去年同期|上年同期)/g, "")
    .replace(/(同比|环比|去年同期|上年同期)(?:也要|也给我|也加上|一起要|也列出来)/g, "$1")
    .replace(/(?:拆开|拆成明细|分开统计)/g, "拆解")
    .replace(/(?:最近|过去|近)(?:半个?年)/g, "近6个月")
    .replace(/上(?:一个?|个)(月|季度|星期|周)/g, "上$1")
    .replace(/上星期/g, "上周")
    .replace(/(?:这|当)个?季度/g, "本季度")
    .replace(/(?:这个|这|当)月/g, "本月")
    .replace(/(?:这个|这|当)星期/g, "本周")
    .replace(/每个(?!月|周|季度|年|星期|自然日)|各个/g, "各")
    .replace(/列出来|列出|列一下|罗列|列举/g, "展示")
    .replace(/^(?:还是|保持|沿用|继续)(?:这些|这个|上面的|刚才的|原来的)(?:条件|口径|范围)/, "按原条件")
    .replace(/(?:也|继续)?按(?:这个|刚才的|相同的|原来这个)(?:口径|条件|范围)/, "按原条件")
    .replace(/^把(.+?)(?:给)?(?:去掉|取消|移除|清除)(?:吧)?$/, "去掉$1")
    .replace(/^不(?:再)?(?:看|做)(同比|环比|对比|排名|排序)了?$/, "取消$1")
    .replace(/(?:改按|换成按)/g, "按")
    .replace(/^(?:改看|换看)/, "改成")
    .replace(/由高到低/g, "从高到低")
    .replace(/由低到高/g, "从低到高")
    .replace(/各月(?!份)|每个月份|各月份/g, "每月")
    .replace(
      /((?:\d{1,2}|[一二三四五六七八九十]+|本|这个)月份?[^年月周日季]*?)(?:和|与|跟|同|较|相比|对比|比)上个?月(?:对比|比较|相比|比)?(?!同期)/,
      "$1环比",
    )
    .replace(
      /((?:第?[一二三四1-4]|本)季度[^年月周日季]*?)(?:和|与|跟|较|相比|对比|比)上季度(?:对比|比较|相比|比)?/,
      "$1环比",
    )
    .replace(/本月(?:对比|相比|比)上个?月/, "本月环比")
    .replace(/本季度(?:对比|相比|比)上季度/, "本季度环比")
    .replace(/本周(?:对比|相比|比)上周/, "本周环比")
    .replace(/今年(?:对比|相比|比)去年(?!同期)/, "今年同比")
    .replace(/一共/g, "")
    .replace(/到底/g, "")
}

function mentions<T>(text: string, terms: { token: string; item: T }[]) {
  // Consume longer aliases first, e.g. 销售量 before 销售, so overlapping
  // names cannot inadvertently select different registered metrics.
  const items = new Set<T>()
  let rest = text
  for (const term of terms.filter((t) => text.includes(t.token)).sort((a, b) => b.token.length - a.token.length)) {
    const index = rest.indexOf(term.token)
    if (index < 0) continue
    if (/^[a-z0-9]$/.test(term.token) && /[a-z0-9]/.test((rest[index - 1] ?? "") + (rest[index + 1] ?? "")))
      continue
    if (terms.some((t) => t.token === term.token && t.item !== term.item)) {
      throw new Error(`“${term.token}”对应多个定义，请使用更明确的名称。`)
    }
    items.add(term.item)
    rest = rest.replaceAll(term.token, " ")
  }
  return { items: [...items], rest }
}

function parse(model: Model, question: string, previous?: Plan, suggestion?: Suggestion): Plan {
  const phrase = compact(question)
  const cross = /交叉|透视|矩阵|二维|×/.test(phrase)
  if (previous?.pivot && /^(?:取消|去掉|移除)(?:透视表?|交叉分析|列维度)$/.test(phrase))
    return { ...previous, pivot: undefined }
  if (previous?.pivot && previous.group && /^(?:行列互换|交换行列|转置)$/.test(phrase))
    return { ...previous, group: previous.pivot, pivot: previous.group }
  const original = spoken(
    phrase.replace(/(?:数据)?透视表?|交叉(?:分析|统计|表格?)?|矩阵图?|二维|×/g, ""),
    model,
    previous,
  )
    .replace(/(\d{4}年\d{1,2})([至到])(\d{1,2}月)/, "$1月$2$3")
    .replace(/^那(?=.+呢$)/, "")
  if (previous) {
    const changed = amend(model, previous, original)
    if (changed) return changed
  }
  if (/^(生意|业务|经营|业绩)(怎么样|如何|情况)?$/.test(original))
    throw new QueryClarification(
      "你想了解哪个指标？",
      model.metrics.slice(0, 4).map((m) => m.label),
    )
  const clear = original.match(/^(?:取消|去掉|移除|清除)(.+?)(?:的?限制|的?筛选|条件)?$/)
  const noRank = { order: undefined, limit: undefined, rankBy: undefined, direction: undefined }
  const ordinal = original.match(
    /^(?:只看|看看|查看|看)(?:排名|排在)第([\d一二两三四五六七八九十]+)(?:名|位)?的?(.*)$/,
  )
  if (previous?.group && ordinal) {
    if (previous.pivot) throw new Error("请在交叉表中选择要分析的组合。")
    if (previous.contribution) throw new Error("贡献表按差额绝对值排序，请直接选择需要查看的分组。")
    const field = model.tables.flatMap((t) => t.fields.filter((f) => `${t.id}.${f.id}` === previous.group))[0]
    if (!field || (ordinal[2] && !names(field).includes(ordinal[2])))
      throw new Error("请使用上次查询中的分组维度。")
    const row = execute(model, previous).rows[numeral(ordinal[1]) - 1]
    if (!row || row.label === "（空值）") throw new Error("该名次没有可筛选的分组。")
    return {
      ...previous,
      ...noRank,
      group: undefined,
      contribution: undefined,
      filters: [
        ...previous.filters.filter((f) => f.field !== previous.group),
        { field: previous.group, value: field.type === "number" ? Number(row.label) : row.label },
      ],
    }
  }
  if (previous && /^(从头开始|重置|重新开始)$/.test(original)) return { metric: previous.metric, filters: [] }
  if (previous && clear && ["所有", "全部", "筛选"].includes(clear[1])) return { ...previous, filters: [] }
  if (previous && clear && !["所有", "全部", "筛选"].includes(clear[1])) {
    const target = clear[1]
    if (/^(量价分解|量价分析|量价拆解)$/.test(target)) return { ...previous, drivers: undefined }
    if (/^(时间|日期|时间范围)$/.test(target)) {
      if (previous.compare)
        throw new QueryClarification("对比需要时间范围。请先取消对比，再移除日期。", ["取消对比"])
      return { ...previous, start: undefined, end: undefined, relative: undefined }
    }
    if (
      (target === "同比" && previous.compare === "previous") ||
      (target === "环比" && previous.compare === "year")
    )
      throw new QueryClarification("当前使用的是另一个对比口径。", ["取消对比"])
    if (/^(同比|环比|对比)$/.test(target))
      return {
        ...previous,
        ...(previous.rankBy ? noRank : {}),
        compare: undefined,
        contribution: undefined,
        drivers: undefined,
      }
    if (/^(分组|拆分)$/.test(target))
      return {
        ...previous,
        group: undefined,
        pivot: undefined,
        grain: undefined,
        contribution: undefined,
        ...noRank,
      }
    if (/^(排名|排序)$/.test(target)) return { ...previous, ...noRank }
    const found = previous.filters.filter(
      (f) =>
        compact(String(f.value)) === target ||
        model.tables.some((t) =>
          t.fields.some((field) => `${t.id}.${field.id}` === f.field && names(field).includes(target)),
        ),
    )
    if (found.length !== 1)
      throw new QueryClarification(
        "请选择要取消的筛选条件。",
        previous.filters.map((f) => `去掉${String(f.value)}`),
      )
    const result = resolveIntent(previous, { type: "removeFilter", field: found[0].field }, model)
    if (result.kind !== "ready") throw new Error(result.message)
    return result.plan
  }
  const factors = mentions(
    original,
    model.metrics
      .filter((m) => /^(?:订单量|订单数|客单价)$/.test(m.label))
      .flatMap((item) => names(item).map((token) => ({ token, item }))),
  )
  const paired = factors.items.some((m) => m.agg === "avg") && factors.items.some((m) => m.agg === "count")
  const drivers =
    /(?:量价|价量)(?:分解|拆解|贡献|分析)/.test(original) ||
    (paired && /拉动|带动|驱动|贡献|影响|因素|拆成|分成|分解|拆解/.test(original))
  const subject = drivers
    ? factors.rest.replace(
        /量价|价量|变化|变动|贡献|增量|分解为?|拆解为?|拆成|分成|拉动|带动|驱动|影响|(?:两个|两项)?因素/g,
        "",
      )
    : original
  const contribution = !drivers && /贡献|增量|为什么|为何|归因/.test(original)
  const fresh = /从头|重置|重新查询|重新开始/.test(original)
  const text = subject.replace(
    /从头|重置|重新查询|重新开始|全量|同一范围|同期(?!比)|按原条件|贡献度?|增量|为什么|为何|归因|下降|降低|下滑|提高/g,
    (t) => (t === "同期" && /去年同期|上年同期/.test(original) ? "同期" : ""),
  )
  if (/下降|降低|下滑|提高/.test(original) && !contribution && !drivers)
    throw new Error("请先指定比较基准，例如同比或环比。")
  const found = mentions(
    text,
    model.metrics.flatMap((item) => names(item).map((token) => ({ token, item }))),
  )
  if (found.items.length > 1 && !/、|及|同时|分别|毛利率|和/.test(question))
    throw new QueryClarification(
      "请选择一个指标，或用顿号并列多个指标。",
      found.items.map((m) => m.label),
    )
  const ordered = found.items.sort(
    (a, b) =>
      Math.min(
        ...names(a)
          .filter((n) => text.includes(n))
          .map((n) => text.indexOf(n)),
      ) -
      Math.min(
        ...names(b)
          .filter((n) => text.includes(n))
          .map((n) => text.indexOf(n)),
      ),
  )
  const context =
    !fresh &&
    (!found.items.length ||
      /呢|再看|改成|改为|换成|换为|也看|同样|继续|同期|同一范围|按原条件/.test(
        original.replace(/去年同期|上年同期/g, ""),
      ))
      ? previous
      : undefined
  const metric =
    ordered[0] ??
    model.metrics.find((m) => m.id === (context?.metric ?? suggestion?.metric)) ??
    (drivers ? model.metrics.find((m) => m.label === "销售额") : undefined)
  if (contribution && metric && !["sum", "count"].includes(metric.agg)) {
    const choices = model.metrics.filter((m) => ["sum", "count"].includes(m.agg)).slice(0, 4)
    throw new QueryClarification(
      "该指标不能按组加总，请选择拆解口径。",
      choices.map((m) => `按原条件${m.label}同比贡献`),
    )
  }
  if (!metric)
    throw new Wording(
      `请指定已定义的指标，如${model.metrics
        .slice(0, 5)
        .map((m) => m.label)
        .join("、")}。`,
    )
  const table = model.tables.find((t) => t.id === metric.table)
  if (!table) throw new Error("指标来源不存在，请检查本体定义。")
  const calendar = dates(table)
  const year = /同比|去年同期|上年同期|yoy/.test(found.rest)
  const prior = /环比|上一?期|mom/.test(found.rest)
  if (year && prior) throw new Error("请分别查询同比和环比。")
  const compare = year ? "year" : prior ? "previous" : undefined
  const rest = found.rest.replace(/同比|(?:去年|上年)同期(?:比(?!较))?|yoy|环比|上一?期|mom/g, "")
  const detail = period(rest, calendar?.end, context?.end)
  const amount = /净增额|净增长额|变化额|增长额|增减额|增加额|增长金额|增加金额|净增加额|净减少|净下降/.test(
    detail.rest,
  )
  const growth = /增长率|增速|涨幅|增幅|跌幅|降幅|增长最[快慢]|涨得最[快慢]/.test(detail.rest)
  if (amount && growth) throw new Error("请分别按增长率和增减额排名。")
  const direction = /跌幅最大|降幅最大|净减少|净下降/.test(detail.rest)
    ? "down"
    : /(?:增速|增长|涨得)最快|涨幅最大/.test(detail.rest)
      ? "up"
      : undefined
  const sorted = detail.rest
    .replace(/净(?:减少|下降)(?:额|金额)?(?:最大|最多)/g, "最低")
    .replace(/跌幅最大|降幅最大|(?:增速|增长|涨得)最慢/g, "最低")
    .replace(/(?:增速|增长|涨得)最快|涨幅最大/g, "最高")
    .replace(/净增长额|净增加额|增长金额|增加金额|净增额|变化额|增长额|增减额|增加额|增长率|增速|涨幅|增幅/g, "")
  const range = { ...detail, rest: sorted }
  const top = range.rest.match(/(前|后|倒数|top|bottom|最[高低多少大小好差]的?)([\d零一二两三四五六七八九十]+)个?/)
  const least = /(最低|最少|最小|最差|升序|从低到高|从小到大|倒数|bottom)/.test(range.rest) || top?.[1] === "后"
  const best = /最[高低多少大小好差]|最赚钱|最畅销/.test(range.rest)
  const rank = top || best || /排名|排行|排序|降序|从高到低|从大到小/.test(range.rest) || least
  const rankBy = rank && (amount || growth) ? (amount ? "delta" : "growth") : undefined
  if (
    (rank && /增长/.test(range.rest) && !contribution) ||
    ((growth || amount) && !rankBy && !compare && !context?.compare)
  )
    throw new Error("请明确同比或环比，并指定比较增长率还是增减额。")
  if (amount && !rankBy) throw new Error("请明确指定按哪个维度比较增减额排名。")
  const limit = top ? numeral(top[2]) : best ? 1 : undefined
  const dimensions = recognizeFields(model, range.rest.replace(top?.[0] ?? "", "").trim(), question, cross)
  const stripped = dimensions.rest
  const reset = /全部|所有|不限|清除筛选|取消筛选/.test(stripped)
  const filters = [
    ...(reset ? [] : (context?.filters ?? [])).filter(
      (f) =>
        !dimensions.filters.some((v) => v.field === f.field) &&
        dimensions.group !== f.field &&
        dimensions.pivot !== f.field,
    ),
    ...dimensions.filters,
  ]
  const summary = !!drivers || /总计|合计|汇总|总共|整体|共计/.test(stripped)
  const grain = /按天|按日|每天|每日|逐日|日度|哪一天|哪天|daily/.test(stripped)
    ? "day"
    : /按周|每周|逐周|周度|哪周|weekly/.test(stripped)
      ? "week"
      : /按月|每个月|每月|逐月|月度|哪个月|哪月|monthly/.test(stripped)
        ? "month"
        : /按年|每年|逐年|年度|哪年|yearly/.test(stripped)
          ? "year"
          : undefined
  if (dimensions.date && dimensions.date !== `${table.id}.${calendar?.field.id}`)
    throw new Error("趋势只支持指标来源表中的首个日期列。")
  const trend = grain || /趋势|走势|变化|折线|trend/.test(stripped) || dimensions.date
  if (trend && dimensions.pivot) throw new Error("交叉分析只支持两个维度。请去掉一个分组或时间粒度。")
  const fixedRow = filters.some((f) => f.field === context?.group)
  const fixedColumn = filters.some((f) => f.field === context?.pivot)
  const inherit = !summary && !trend && !dimensions.group && !contribution
  const pivot =
    dimensions.pivot ??
    (trend ? dimensions.group : inherit && !fixedRow && !fixedColumn ? context?.pivot : undefined)
  if (cross && !pivot) throw new Error("交叉分析请指定两个维度，例如按地区和渠道交叉统计销售额。")
  if (pivot && /占比|构成|份额|饼图/.test(stripped))
    throw new Error("请先查交叉金额，再在表内选择行占比或列占比。")
  const group =
    (trend ? undefined : dimensions.group) ??
    (contribution && !context?.group
      ? model.tables
          .flatMap((t) => t.fields.map((f) => ({ id: `${t.id}.${f.id}`, label: f.label })))
          .find((f) => f.label === "品类" || f.label === "渠道")?.id
      : undefined) ??
    (trend || summary ? undefined : fixedRow ? (fixedColumn ? undefined : context?.pivot) : context?.group)
  const start = range.start ?? context?.start
  const end = range.end ?? context?.end
  const granularity = trend
    ? (grain ??
      (start && end && (days(start, end) <= 31 || /(?:近|过去)[\d零一二两三四五六七八九十]+[天日]/.test(rest))
        ? "day"
        : "month"))
    : group || summary
      ? undefined
      : context?.grain
  if (rank && !group && !granularity) throw new Error("排名需要分组，请指定一个维度，如按地区排名。")
  if (
    /占比|构成|份额|饼图/.test(stripped) &&
    (!group || !["sum", "count"].includes(metric.agg) || rankBy || contribution || drivers)
  ) {
    throw new Error("占比需要可加总的指标和一个分组维度。")
  }
  const unknown = stripped
    .replace(/做(?:成|一个|个)?|一张|表格|看下|用(?=\s)/g, pivot ? "" : "$&")
    .replace(/谁家/g, rank && group ? "" : "$&")
    .replace(/[\d一二两三四五六七八九十]+个(?=\s+(?:各|分别))/, group && !rank ? "" : "$&")
    .replace(/录得/g, "")
    .replace(/咱们|我们|这边儿?|那边儿?|这块|那块|这一部分|这一块/g, "")
    .replace(/把|将/g, /拆解|分组|统计|分析/.test(stripped) ? "" : "$&")
    .replace(/(?:增加|上升|增长|涨|跌|多|少)了?多少/g, compare || contribution ? "" : "$&")
    .replace(/(^|[月日天周年])分(?=\s)/, dimensions.group ? "$1" : "$&")
    .replace(/改成|及|同时|展开/g, "")
    .replace(/月份/g, granularity === "month" ? "" : "$&")
    .replace(
      /从高到低|从低到高|从大到小|从小到大|最好|最差|每个月|按月份|哪一天|哪天|哪个月|哪[周月年]|这个数据集|数据集|数据|统计图|total|sum|trends/g,
      "",
    )
    .replace(/增长率|增幅|涨幅|增长/g, compare ? "" : "$&")
    .replace(
      /请问|请|帮我|给我|我想知道|我想看|我想|展示|显示|生成|画个|绘制|一张|一份|一个|查一下|查看|分析|统计|计算|查询|对比|比较|相比|看看|看一下|看|一下|改为|换成|换为|再|继续|同样|也|在|从|到|与|和|按天|按日|每天|每日|逐日|日度|按周|每周|逐周|周度|按月|每月|逐月|月度|按年|每年|逐年|年度|按|分组|分别|拆分|拆解|细分|分布|维度|分类|情况|表现|统计图|柱状图|条形图|折线图|饼图|趋势图|趋势|走势|变化|构成|占比|份额|排名|排行|排序|升序|降序|从高到低|从低到高|从大到小|从小到大|最高|最低|最多|最少|最大|最小|名|哪个|哪些|各个|各|只有|仅|只|全部|所有|不限|清除筛选|取消筛选|整体|多少|总计|合计|汇总|总共|共计|总|有|为|是|等于|怎么样|怎样|如何|呢|吗|了|的|daily|weekly|monthly|yearly|trend|show|by|per|the|for|[ =]/g,
      "",
    )
    .replace(/^月$/, top && granularity === "month" ? "" : "$&")
  if (unknown && !suggestion)
    throw new Wording(`未识别“${unknown.slice(0, 24)}”，请使用本体中的指标、维度和实际取值。`)
  if (
    suggestion &&
    unknown.replace(
      /能不能|能否|可以|请教|想知道|想了解|知道|查查|盘一盘|盘点|复盘|梳理|打听|了解|盘盘|到底|底|通过|算下|算一算|帮忙|一共|做|生意|赚|卖|出去|东西|钱|最|单子|单|开单|合起来|下来|营收|业绩|成交|销售|表现|怎么样|好|得|最好|盈利|利润|件|能|来|咋样|呗|呀|吧/g,
      "",
    )
  ) {
    throw new Error(`不能确认“${unknown.slice(0, 24)}”的含义，请指定本体中的指标和筛选值。`)
  }
  if (suggestion) suggestion.clarify = !!unknown || (!ordered.length && !context?.metric && !drivers)
  if (
    !found.items.length &&
    !suggestion &&
    !trend &&
    !dimensions.group &&
    !dimensions.filters.length &&
    !range.start &&
    !rank &&
    !compare &&
    !contribution &&
    !reset &&
    !summary
  ) {
    throw new Wording("请说明要切换的指标、维度、筛选条件或时间。")
  }
  const sameGroup = (group && group === context?.group) || (granularity && granularity === context?.grain)
  const retained = !rank && sameGroup && !pivot ? context : undefined
  return {
    metric: metric.id,
    measures: ordered.length > 1 ? ordered.map((m) => m.id) : ordered.length ? undefined : context?.measures,
    ratio: metric.id === "_margin" ? ratioDefinition(model) : undefined,
    contribution: contribution || undefined,
    drivers:
      drivers || (context?.drivers && !ordered.length && !group && !granularity && !contribution)
        ? true
        : undefined,
    relative: range.start ? range.relative : context?.relative,
    filters,
    start,
    end,
    group,
    pivot,
    grain: granularity,
    compare: compare ?? context?.compare ?? (contribution ? "year" : undefined),
    limit: rank ? limit : retained?.limit,
    order: rank ? (least ? "asc" : "desc") : retained?.order,
    rankBy: rankBy ?? retained?.rankBy,
    direction: direction ?? retained?.direction,
  }
}

function recognizeFields(model: Model, text: string, question?: string, cross = false) {
  const fields = model.tables.flatMap((table) =>
    table.fields.map((field) => ({
      table,
      field,
      id: `${table.id}.${field.id}`,
    })),
  )
  const possible = fields.filter((item) => item.field.type !== "number")
  const labels = possible.flatMap((item) => names(item.field).map((token) => ({ token, item })))
  const explicit = new Set(labels.filter((l) => text.includes(l.token)).map((l) => l.item.id))
  const values = fields
    .filter((item) => item.field.type === "text")
    .flatMap((item) => {
      const candidates = new Set(item.table.rows.map((row) => row[item.field.id]))
      return [...candidates].flatMap((value) => {
        if (typeof value !== "string" || !value || value.length > 128) return []
        const token = compact(value)
        if (!token || !text.includes(token)) return []
        if (/^\d+$/.test(token) && !explicit.has(item.id)) return []
        if (labels.some((l) => l.token.includes(token) && text.includes(l.token))) return []
        return [{ token, item: { field: item.id, value } }]
      })
    })
  const preferred = new Set(values.filter((v) => explicit.has(v.item.field)).map((v) => v.token))
  const filters = mentions(
    text,
    values.filter((v) => !preferred.has(v.token) || explicit.has(v.item.field)),
  )
  const groups = mentions(filters.rest, labels)
  if (new Set(filters.items.map((f) => f.field)).size !== filters.items.length)
    throw new Error("同一维度暂时只能筛选一个值。")
  const active = groups.items.filter((item) => !filters.items.some((f) => f.field === item.id))
  if (active.length > 2 || (active.length > 1 && !question)) throw new Error("请最多选择两个分组维度。")
  const date = active.find((item) => item.field.type === "date")?.id
  if (date && active.every((item) => item.field.type === "date") && active.length > 1)
    throw new Error("请只选一个时间轴。")
  const order = (field: Field) =>
    Math.min(
      ...names(field)
        .filter((n) => filters.rest.includes(n))
        .map((n) => filters.rest.indexOf(n)),
    )
  const categories = active
    .filter((item) => item.field.type === "text")
    .sort((a, b) => order(a.field) - order(b.field))
  const role = /(?:作为|设为|用作|做|为)(行|列)(?:维度)?/g
  const axes = Array.from(groups.rest.matchAll(role), (match) => match[1])
  if (axes.length) {
    const bindings = categories.map(
      (item) =>
        names(item.field).flatMap((token) => {
          const offset = filters.rest.indexOf(token)
          if (offset < 0) return []
          const axis = filters.rest.slice(offset + token.length).match(/^(?:作为|设为|用作|做|为)(行|列)/)
          return axis ? [axis[1]] : []
        })[0],
    )
    if (axes.length !== 2 || bindings.length !== 2 || !bindings.includes("行") || !bindings.includes("列"))
      throw new Error("请明确指定一个行维度和一个列维度。")
    return {
      filters: filters.items,
      rest: groups.rest.replace(role, ""),
      group: categories[bindings.indexOf("行")].id,
      pivot: categories[bindings.indexOf("列")].id,
      date,
    }
  }
  if (categories.length === 2 && question && !cross && !/各.+各|每个|按.+按|分组|拆分|细分/.test(text))
    throw new QueryClarification("两个维度可以交叉分析。要同时查看每个组合吗？", [`${question}，交叉统计`])
  return { filters: filters.items, rest: groups.rest, group: categories[0]?.id, pivot: categories[1]?.id, date }
}

function numeral(value: string) {
  if (/^\d+$/.test(value)) return Number(value)
  const parts = value
    .replaceAll("两", "二")
    .split("十")
    .map((v) => "零一二三四五六七八九".indexOf(v))
  if (parts.length > 2 || parts.some((n) => n < 0)) throw new Error("请用阿拉伯数字指定数量。")
  return parts.length === 1 ? parts[0] : (parts[0] || 1) * 10 + parts[1]
}

function iso(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10)
}

function days(start: string, end: string) {
  return (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1
}

function shift(value: string, months: number, offset = 0) {
  const [year, month, day] = value.split("-").map(Number)
  const last = Number(iso(year, month + months + 1, 0).slice(-2))
  return iso(year, month + months, Math.min(day, last) + offset)
}

function dates(table: Table) {
  const field = table.fields.find((f) => f.type === "date")
  if (!field) return
  let start = ""
  let end = ""
  for (const row of table.rows) {
    const value = row[field.id]
    if (typeof value !== "string") continue
    if (!start || value < start) start = value
    if (value > end) end = value
  }
  if (end) return { field, start, end }
}

function period(
  text: string,
  anchor?: string,
  priorDate?: string,
): { rest: string; start?: string; end?: string; relative?: string } {
  // 省略年份的追问继承上次的年份。固定日期保存为绝对范围，不随看板刷新漂移。
  function calendarYear(match: RegExpMatchArray) {
    if (!anchor) throw new Error("此指标的来源表没有可用的日期列。")
    const fixed = /^\d/.test(match[1])
    const source = match[1] ? anchor : (priorDate ?? anchor)
    const year = fixed ? Number(match[1].slice(0, 4)) : Number(source.slice(0, 4)) - Number(match[1] === "去年")
    if (year < 1000) throw new Error("指定的日期不存在。")
    return {
      year,
      relative: fixed || (!match[1] && priorDate) ? undefined : match[0],
    }
  }
  const half = text.match(/(\d{4}年|今年|本年|去年)?的?([上下])半年/)
  const opening = text.match(/(\d{4}年|今年|本年|去年)的?(?:头|前)([\d一二两三四五六七八九十]+)个?月/)
  const months = half ?? opening
  if (months) {
    const scope = calendarYear(months)
    const month = half?.[2] === "下" ? 7 : 1
    const count = half ? 6 : numeral(months[2])
    if (count < 1 || count > 12) throw new Error("年度月份应在 1 至 12 之间。")
    const start = iso(scope.year, month, 1)
    const end = iso(scope.year, month + count, 0)
    return {
      rest: text.replace(months[0], ""),
      start,
      end: anchor && start <= anchor && anchor < end ? anchor : end,
      relative: scope.relative,
    }
  }
  const interval = text.match(
    /(\d{4}年\d{1,2}月(?:\d{1,2}[日号])?|\d{4}-\d{2})[至到~]((?:\d{4}年)?\d{1,2}月(?:\d{1,2}[日号])?|\d{4}-\d{2})/,
  )
  if (interval) {
    const end = /^\d{1,2}月/.test(interval[2]) ? `${interval[1].slice(0, 4)}年${interval[2]}` : interval[2]
    return {
      rest: text.replace(interval[0], ""),
      start: period(interval[1], anchor).start,
      end: period(end, anchor).end,
    }
  }
  const dayRange = text.match(
    /(\d{4}年|今年|本年|去年)?(\d{1,2})月(\d{1,2})[日号](?:[至到~](?:(\d{1,2})月)?(\d{1,2})[日号])?/,
  )
  if (dayRange) {
    const scope = calendarYear(dayRange)
    const date = (month: string, day: string) =>
      [scope.year, month.padStart(2, "0"), day.padStart(2, "0")].join("-")
    const start = date(dayRange[2], dayRange[3])
    const end = dayRange[5] ? date(dayRange[4] ?? dayRange[2], dayRange[5]) : start
    if (!z.iso.date().safeParse(start).success || !z.iso.date().safeParse(end).success)
      throw new Error("指定的日期不存在。")
    if (start > end) throw new Error("开始日期不能晚于结束日期。")
    return { rest: text.replace(dayRange[0], ""), start, end, relative: scope.relative }
  }
  const date = text.match(/(\d{4}-\d{2}-\d{2})(?:[至到~](\d{4}-\d{2}-\d{2}))?/)
  if (date) return { rest: text.replace(date[0], ""), start: date[1], end: date[2] ?? date[1] }
  const quarter = text.match(/(\d{4})年(?:第?([一二三四1-4])季度|q([1-4]))/)
  if (quarter) {
    const month = numeral(quarter[2] ?? quarter[3]) * 3
    return {
      rest: text.replace(quarter[0], ""),
      start: iso(Number(quarter[1]), month - 2, 1),
      end: iso(Number(quarter[1]), month + 1, 0),
    }
  }
  const span = text.match(/(?:最近|过去|近)([\d零一二两三四五六七八九十]+)个?(天|日|周|月|年)/)
  const fixed = text.match(/(\d{4})年(?!度)(?:(\d{1,2})月)?|(\d{4})-(\d{2})/)
  const slice =
    !fixed && !span
      ? text.match(
          /(今年|本年|去年)?(?:第?([一二三四1-4])季度|q([1-4])|([\d一二三四五六七八九十]+)月(?:[至到~]([\d一二三四五六七八九十]+)月)?)/,
        )
      : null
  const day = text.match(
    /([今昨前][天日]|[本这上]周[一二三四五六日天])(?:[至到~]([今昨前][天日]|[本这上]?周[一二三四五六日天]))?/,
  )
  if (day) {
    if (!anchor) throw new Error("此指标的来源表没有可用的日期列。")
    const weekday = (new Date(anchor).getUTCDay() + 6) % 7
    function offset(part: string) {
      if (!part.includes("周")) return -"今昨前".indexOf(part[0])
      const index = "一二三四五六日".indexOf(part.at(-1) ?? "")
      const lastWeek = part.startsWith("上") || (part.startsWith("周") && day?.[1].startsWith("上周"))
      return (index < 0 ? 6 : index) - weekday - (lastWeek ? 7 : 0)
    }
    const start = shift(anchor, 0, offset(day[1]))
    const end = day[2] ? shift(anchor, 0, offset(day[2])) : start
    if (start > end) throw new Error("开始日期不能晚于结束日期。")
    if (end > anchor) throw new Error(`数据截至 ${anchor}，请缩短查询日期范围。`)
    return { rest: text.replace(day[0], ""), start, end, relative: day[0] }
  }
  const relative = text.match(/上个月|上月|本月|这个月|本年|今年|去年|本季度|上季度|本季|上季|本周|上周|这周/)
  if (!span && !fixed && !relative && !slice) return { rest: text }
  if (!anchor) throw new Error("此指标的来源表没有可用的日期列。")
  const [year, month] = anchor.split("-").map(Number)
  if (slice) {
    const scope = calendarYear(slice)
    const quarter = slice[2] ?? slice[3]
    const first = quarter ? numeral(quarter) * 3 - 2 : numeral(slice[4])
    const last = quarter ? first + 2 : slice[5] ? numeral(slice[5]) : first
    if (first < 1 || last > 12 || last < first) throw new Error("请指定有效的月份区间。")
    const start = iso(scope.year, first, 1)
    const end = iso(scope.year, last + 1, 0)
    return {
      rest: text.replace(slice[0], ""),
      start,
      end: start <= anchor && anchor < end ? anchor : end,
      relative: scope.relative,
    }
  }
  if (span) {
    const count = numeral(span[1])
    if (!count || count > 3660) throw new Error("时间跨度应在 1 至 3660 之间。")
    const start =
      span[2] === "月"
        ? iso(year, month - count + 1, 1)
        : span[2] === "年"
          ? iso(year, month - count * 12 + 1, 1)
          : shift(anchor, 0, 1 - count * (span[2] === "周" ? 7 : 1))
    return { rest: text.replace(span[0], ""), start, end: anchor, relative: span[0] }
  }
  if (fixed) {
    const y = Number(fixed[1] ?? fixed[3])
    const m = Number(fixed[2] ?? fixed[4] ?? 1)
    if (m < 1 || m > 12 || y < 1000) throw new Error("指定的日期不存在。")
    const start = iso(y, m, 1)
    const end = fixed[2] || fixed[4] ? iso(y, m + 1, 0) : iso(y, 12, 31)
    return { rest: text.replace(fixed[0], ""), start, end: start <= anchor && anchor < end ? anchor : end }
  }
  const key = relative?.[0] ?? ""
  const rest = text.replace(key, "")
  const prior = /上|去/.test(key)
  if (key.endsWith("周")) {
    const start = shift(anchor, 0, -((new Date(anchor).getUTCDay() + 6) % 7) - (prior ? 7 : 0))
    return { rest, start, end: prior ? shift(start, 0, 6) : anchor, relative: key }
  }
  const width = key.endsWith("年") ? 12 : key.includes("季") ? 3 : 1
  const first = month - ((month - 1) % width)
  return {
    rest,
    start: iso(year, first - (prior ? width : 0), 1),
    end: prior ? iso(year, first, 0) : anchor,
    relative: key,
  }
}

type Window = { start: string; end: string }
function comparison(range: Window, compare: NonNullable<Plan["compare"]>) {
  const first = new Date(range.start)
  const last = new Date(range.end)
  const wholeMonths = first.getUTCDate() === 1 && shift(range.end, 0, 1).endsWith("-01")
  const months =
    compare === "year"
      ? 12
      : wholeMonths
        ? (last.getUTCFullYear() - first.getUTCFullYear()) * 12 + last.getUTCMonth() - first.getUTCMonth() + 1
        : 0
  const offset = months ? 0 : -days(range.start, range.end)
  const start = shift(range.start, -months, offset)
  const end = wholeMonths ? shift(shift(range.end, 0, 1), -months, -1) : shift(range.end, -months, offset)
  return { start, end, months, offset }
}

function quote(value: string) {
  return `"${value.replaceAll('"', '""')}"`
}

function column(table: string, field: string) {
  return `${quote(table)}.${quote(field)}`
}

function load(db: Database, table: Table) {
  const columns = table.fields.map((f) => `${quote(f.id)} ${f.type === "number" ? "REAL" : "TEXT"}`)
  db.run(`CREATE TABLE ${quote(table.id)} (${columns.join(", ")})`)
  const insert = db.prepare(`INSERT INTO ${quote(table.id)} VALUES (${columns.map(() => "?").join(",")})`)
  db.transaction(() => {
    for (const row of table.rows) insert.run(...table.fields.map((f) => row[f.id]))
  })()
}

const groupName = { day: "日", week: "周", month: "月", year: "年" }

export function refreshPlan(model: Model, plan: Plan): Plan {
  if (!plan.relative) return plan
  const metric = analysisCatalog(model).metrics.find((m) => m.id === plan.metric)
  const table = model.tables.find((t) => t.id === metric?.table)
  if (!table) throw new Error("指标不可用。")
  const range = period(plan.relative, dates(table)?.end)
  if (range.rest || !range.start || !range.end) throw new Error("相对日期无效。")
  return { ...plan, start: range.start, end: range.end }
}

export function execute(data: Model, input: Plan): Answer {
  const model = analysisCatalog(data)
  if (input.pivot) {
    if (!input.group && !input.grain) throw new Error("交叉分析需要行维度和列维度。")
    if (input.pivot === input.group) throw new Error("行和列需要选择不同的维度。")
    if (
      input.limit ||
      input.order ||
      input.rankBy ||
      input.direction ||
      input.drivers ||
      input.contribution ||
      input.measures
    )
      throw new Error("交叉分析请只选一个指标，取消排名、贡献或量价分解。")
    return executeScalar(model, input)
  }
  if (input.direction && !input.rankBy) throw new Error("请明确指定增减额或增长率排名。")
  if (
    input.drivers ||
    input.rankBy ||
    input.measures ||
    input.contribution ||
    input.ratio ||
    input.metric === "_margin"
  )
    return planMeasures(input, model, { metrics: model.metrics.map((m) => m.id) })
  return executeScalar(model, input)
}

export function executeScalar(model: Model, input: Plan, capture = false): Answer {
  const metric = model.metrics.find((m) => m.id === input.metric)
  const table = model.tables.find((t) => t.id === metric?.table)
  if (!metric || !table?.fields.some((f) => f.id === metric.field)) throw new Error("查询指标已失效，请重新选择。")
  const currency = table.fields.find((f) => /^(币种|货币|currency|currency_code)$/i.test(f.label))
  if (
    currency &&
    !["count", "distinct"].includes(metric.agg) &&
    new Set(table.rows.map((r) => r[currency.id])).size > 1 &&
    !input.filters.some((f) => f.field === `${table.id}.${currency.id}`)
  )
    throw new Error("存在多币种，请先限定一个币种。")
  const calendar = dates(table)
  const plan = { ...input }
  if (plan.grain && plan.group) throw new Error("请只选择一个分组或时间粒度。")
  if (plan.limit !== undefined && (!Number.isInteger(plan.limit) || plan.limit < 1 || plan.limit > 366))
    throw new Error("排名数量应在 1 至 366 之间。")
  if ((plan.grain || plan.start || plan.end || plan.compare) && !calendar)
    throw new Error("此指标的来源表没有可用的日期列。")
  if (plan.compare && !plan.start && !plan.end && calendar) {
    plan.start = `${calendar.end.slice(0, 7)}-01`
    plan.end = calendar.end
    plan.relative = "本月"
  }
  if (
    (plan.start || plan.end) &&
    (!plan.start ||
      !plan.end ||
      !z.iso.date().safeParse(plan.start).success ||
      !z.iso.date().safeParse(plan.end).success ||
      plan.start > plan.end)
  )
    throw new Error("请指定有效的开始和结束日期。")
  const range = plan.start && plan.end ? { start: plan.start, end: plan.end } : undefined
  const requested = plan.compare && range ? comparison(range, plan.compare) : undefined
  const warning =
    requested &&
    range &&
    calendar &&
    requested.end >= calendar.start &&
    (requested.start < calendar.start || range.end > calendar.end)
      ? `数据日期为 ${calendar.start} 至 ${calendar.end}，没有覆盖完整对比范围，已跳过对比。`
      : undefined
  const prior = warning ? undefined : requested
  const dependencies = new Set<Relation>()
  const pathTo = collectPaths(model, table.id)
  const resolve = (id: string) => {
    const source = model.tables.find((t) => id.startsWith(`${t.id}.`))
    const field = source?.fields.find((f) => `${source.id}.${f.id}` === id)
    if (!source || !field) throw new Error("查询字段已失效，请重新选择。")
    for (const relation of pathTo(source.id)) dependencies.add(relation)
    return { column: column(source.id, field.id), field }
  }
  const group = plan.group ? resolve(plan.group) : undefined
  const pivot = plan.pivot ? resolve(plan.pivot) : undefined
  if (pivot && (pivot.field.type !== "text" || (group && group.field.type !== "text")))
    throw new Error("请选择分类字段作为交叉维度。")
  const filters = plan.filters.map((f) => ({ ...resolve(f.field), value: f.value }))
  const date = calendar && column(table.id, calendar.field.id)
  const bucket =
    plan.grain && date
      ? {
          day: date,
          week: `date(${date}, '-6 days', 'weekday 1')`,
          month: `substr(${date}, 1, 7)`,
          year: `substr(${date}, 1, 4)`,
        }[plan.grain]
      : group?.column
  const target = column(table.id, metric.field)
  const agg = { sum: "SUM", count: "COUNT", avg: "AVG", max: "MAX", min: "MIN", distinct: "COUNT" }[metric.agg]
  const scale =
    (metric.agg === "sum" || metric.agg === "avg") && metric.unit === "元"
      ? precision(table.rows.map((row) => Number(row[metric.field])))
      : 1
  const aggregate =
    scale > 1
      ? `${agg}(CAST(ROUND(measure * ${scale}) AS INTEGER)) / ${scale}.0`
      : `${agg}(${metric.agg === "distinct" ? "DISTINCT " : ""}measure)`
  const margin = pivot && metric.id === "_margin" ? ratioDefinition(model) : undefined
  if (
    pivot &&
    plan.ratio &&
    (!margin || plan.ratio.numerator !== margin.numerator || plan.ratio.denominator !== margin.denominator)
  )
    throw new Error("毛利率定义已更改，请重新选择指标。")
  const profit = margin && model.metrics.find((m) => m.id === margin.numerator)
  if (pivot && metric.id === "_margin" && (!profit || profit.table !== table.id))
    throw new Error("毛利率缺少可用的分子或分母。")
  const joins = [...dependencies].map(
    (r) => `LEFT JOIN ${quote(r.to)} ON ${column(r.from, r.field)} = ${column(r.to, r.key)}`,
  )
  const params: Cell[] = filters.map((f) => f.value)
  const conditions = filters.map((f) => `${f.column} IS ?`)
  if (plan.grain) conditions.push(`${date} IS NOT NULL`)
  const base = [
    `WITH records AS (SELECT ${target} AS measure, ${bucket ?? "NULL"} AS category, ${date ?? "NULL"} AS day`,
    ...(pivot ? [`, ${pivot.column} AS series`] : []),
    ...(profit ? [`, ${column(table.id, profit.field)} AS profit`] : []),
    `FROM ${quote(table.id)}`,
    ...joins,
    ...(conditions.length ? [`WHERE ${conditions.join(" AND ")}`] : []),
    ")",
  ].join("\n")
  // Re-aggregate totals directly; summing per-category values distorts averages,
  // distinct counts and top-N comparisons.
  function select(which: string, window?: Window) {
    const where = window ? " WHERE day BETWEEN ? AND ?" : ""
    if (window) params.push(window.start, window.end)
    const total = `SELECT '${which}' AS period, 1 AS overall, NULL AS label, ${aggregate} AS value, COUNT(*) AS n FROM records${where}`
    if (!bucket) return [total]
    if (window) params.push(window.start, window.end)
    const sort =
      plan.grain && !plan.order ? "label ASC" : `value ${plan.order === "asc" ? "ASC" : "DESC"}, label ASC`
    const limit = which === "current" ? ` ORDER BY ${sort} LIMIT ${plan.limit ?? 367}` : ""
    return [
      total,
      `SELECT * FROM (SELECT '${which}' AS period, 0 AS overall, category AS label, ${aggregate} AS value, COUNT(*) AS n FROM records${where} GROUP BY category HAVING value IS NOT NULL${limit})`,
    ]
  }
  const db = new Database(":memory:", { strict: true })
  try {
    load(db, table)
    const joined = new Set([...dependencies].map((r) => r.to))
    for (const t of model.tables.filter((t) => joined.has(t.id))) load(db, t)
    if (pivot) {
      const ratioScale =
        profit && precision(table.rows.flatMap((row) => [Number(row[profit.field]), Number(row[metric.field])]))
      return executePivot({
        db,
        base,
        plan,
        metric,
        params,
        warning,
        range,
        prior,
        row: plan.grain ? groupName[plan.grain] : (group?.field.label ?? ""),
        column: pivot.field.label,
        aggregate: ratioScale
          ? `100.0 * SUM(CAST(ROUND(profit * ${ratioScale}) AS INTEGER)) / NULLIF(SUM(CAST(ROUND(measure * ${ratioScale}) AS INTEGER)), 0)`
          : aggregate,
        priorKey: (key) => (prior && plan.grain ? priorLabel(String(key), plan.grain, prior) : key),
      })
    }
    const sql = `${base}\n${[...select("current", range), ...(prior ? select("previous", prior) : [])].join("\nUNION ALL\n")}`
    const results = db
      .query<{ period: string; overall: number; label: Cell; value: number | null; n: number }, Cell[]>(sql)
      .all(...params)
    const overall = results.find((row) => row.overall && row.period === "current")
    if (!overall?.n || overall.value === null)
      throw new Error(
        `当前筛选范围没有可计算的数据。${calendar ? `数据截至 ${calendar.end}。` : ""}请调整时间或筛选条件。`,
      )
    const baseline = results.find((row) => row.overall && row.period === "previous")
    const previous = baseline?.n ? (baseline.value ?? undefined) : undefined
    const total = overall.value
    const before = new Map(
      results.filter((row) => !row.overall && row.period === "previous").map((row) => [row.label, row.value]),
    )
    const rows = results
      .filter((row) => !row.overall && row.period === "current")
      .map((row) => {
        const key = prior && plan.grain ? priorLabel(String(row.label), plan.grain, prior) : row.label
        return {
          label: String(row.label ?? "（空值）"),
          value: row.value ?? 0,
          previous: before.get(key) ?? undefined,
        }
      })
    if (rows.length > 366) throw new Error("分组超过 366 项，请缩小范围、指定前 N 名或更换时间粒度。")
    if (!bucket) rows.push({ label: metric.label, value: total, previous })
    if (!Number.isFinite(total) || rows.some((row) => !Number.isFinite(row.value)))
      throw new Error("汇总值超过可计算范围。")
    const dimension = plan.grain ? groupName[plan.grain] : group?.field.label
    const title = plan.grain
      ? `${metric.label}趋势 · 按${dimension}`
      : group
        ? `各${dimension}${metric.label}`
        : metric.label
    const chart = plan.grain && !plan.order ? "line" : bucket ? "bar" : "number"
    const summary = describe(metric, warning ? { ...plan, compare: undefined } : plan, total, rows, previous)
    return {
      plan,
      metric,
      dimension,
      chart,
      priorRows: capture
        ? [...before].map(([label, value]) => ({ label: String(label ?? "（空值）"), value: value ?? 0 }))
        : undefined,
      rows,
      total,
      previous,
      sql,
      params,
      title,
      summary,
      warning,
      source: "semantic",
    }
  } finally {
    db.close()
  }
}

function priorLabel(label: string, grain: NonNullable<Plan["grain"]>, prior: ReturnType<typeof comparison>) {
  const date = grain === "month" ? `${label}-01` : grain === "year" ? `${label}-01-01` : label
  const earlier = shift(date, -prior.months, prior.offset)
  if (grain === "day" && prior.months && earlier.slice(-2) !== date.slice(-2)) return null
  if (grain === "week") return shift(earlier, 0, -((new Date(earlier).getUTCDay() + 6) % 7))
  return earlier.slice(0, label.length)
}

function describe(metric: Metric, plan: Plan, total: number, rows: Answer["rows"], previous?: number) {
  const amount = (n: number) => `${n.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}${metric.unit}`
  const best = plan.order === "asc" ? rows[0] : rows.reduce((a, b) => (a.value >= b.value ? a : b))
  const comparison = plan.compare === "year" ? "同比" : "环比"
  const detail =
    plan.group || plan.grain
      ? `${best.label}${plan.order === "asc" ? "最低" : "最高"}，为 ${amount(best.value)}。`
      : ""
  const change = !plan.compare
    ? ""
    : previous === undefined
      ? "，对比期暂无数据"
      : previous <= 0
        ? `，对比期为 ${amount(previous)}`
        : total === previous
          ? `，${comparison}持平`
          : `，${comparison}${total > previous ? "增长" : "下降"} ${Math.abs(((total - previous) / previous) * 100).toFixed(1)}%`
  const delta =
    plan.compare && previous !== undefined && total !== previous
      ? `，净变化 ${total > previous ? "+" : ""}${amount(total - previous)}`
      : ""
  return `${metric.label}为 ${amount(total)}${change}${delta}。${detail}`
}
