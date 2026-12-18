import { proposeIntent, type Proposal } from "./model-router"
import { Database } from "bun:sqlite"
import { z } from "zod"
import type { Answer, Cell, Field, Metric, Model, Plan, Relation, Table } from "../shared/model"
import { QueryClarification, resolveIntent } from "../shared/intent"
import { analysisCatalog, planMeasures, ratioDefinition } from "./analysis"
import { precision } from "./reconcile"
export { QueryClarification }

export const planSchema = z.strictObject({
  metric: z.string().min(1),
  measures: z.array(z.string()).min(1).max(6).optional(),
  contribution: z.boolean().optional(),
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
  options?: { space?: string; db?: Database; mode?: "rules" | "model" | "hybrid" },
): Promise<Answer> {
  const model = analysisCatalog(data)
  if (!question.trim() || question.length > 500) throw new Error("请用 1 至 500 个字符描述问题。")
  if (options?.mode !== "model") {
    try {
      return answer(model, question, parse(model, question, previous))
    } catch (error) {
      if (!(error instanceof Wording)) throw error
      if (/预测|未来|原因|为何|为什么|归因|预计|明年|下个月|下周|forecast|predict|why/i.test(question))
        throw new Error("目前可汇总和比较已有数据，暂不支持预测或因果归因。")
      if (options?.mode === "rules" || !process.env.CHATBI_MODEL_URL || !process.env.CHATBI_MODEL) throw error
      if (/不含|不要|除外|除去|剔除|排除|高于|低于|超过|大于|小于|不少于|增长率最高|中位|[<>]/i.test(question))
        throw error
    }
  }
  const result = await proposeIntent(question, model, previous, options?.space, options?.db)
  const plan = validateProposal(model, question, result.proposal, previous)
  return { ...answer(model, question, plan), source: "llm", rewrite: result.proposal.wording, usage: result.usage }
}

export function validateProposal(model: Model, question: string, proposal: Proposal, previous?: Plan) {
  const plan = parse(model, proposal.wording, previous)
  const target = model.metrics.find((m) => m.label === proposal.metric)
  const original = parse(model, question, previous, plan.metric)
  if (
    !target ||
    target.id !== plan.metric ||
    original.metric !== plan.metric ||
    original.start !== plan.start ||
    original.end !== plan.end ||
    original.compare !== plan.compare ||
    original.group !== plan.group ||
    original.grain !== plan.grain ||
    original.limit !== plan.limit ||
    original.order !== plan.order ||
    original.contribution !== plan.contribution ||
    JSON.stringify(original.measures) !== JSON.stringify(plan.measures) ||
    original.filters.length !== plan.filters.length ||
    original.filters.some((f) => !plan.filters.some((v) => v.field === f.field && v.value === f.value))
  ) {
    throw new Error("改写改变了查询条件，请明确指定时间、筛选条件和指标。")
  }
  return original
}

class Wording extends Error {}

function answer(model: Model, question: string, plan: Plan) {
  const result = execute(model, plan)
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

// Preserve explicitly registered wording. The conversational forms below only
// apply when the corresponding measurement is actually available.
function spoken(text: string, model: Model) {
  const known = new Set(model.metrics.flatMap(names))
  const typo = text.match(/销售[饿恶]|销受额|消售额|毛利闰|订丹量/)
  if (typo && !known.has(typo[0])) {
    const label = typo[0].startsWith("毛") ? "毛利润" : typo[0].startsWith("订") ? "订单量" : "销售额"
    if (known.has(label)) throw new QueryClarification("是否使用这个指标？", [text.replace(typo[0], label)])
  }
  const terms: Record<string, string> = {
    卖了多少钱: "销售额",
    卖了多少元: "销售额",
    卖出多少钱: "销售额",
    成交多少钱: "销售额",
    赚了多少毛利: "毛利润",
    毛利: "毛利润",
    单子: "订单量",
    订单笔数: "订单量",
    最赚钱: "毛利润最高",
    最挣钱: "毛利润最高",
  }
  const profit = model.metrics.filter((m) => /利润|毛利|净利/.test(m.label) && !m.label.endsWith("率"))
  const unambiguous = text.replace(
    /赚了多少毛利|卖了多少钱|卖了多少元|卖出多少钱|成交多少钱|毛利(?!润|率)|单子|订单笔数|最赚钱|最挣钱/g,
    (word) => {
      if ([...known].some((t) => t.includes(word) && text.includes(t))) return word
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

function parse(model: Model, question: string, previous?: Plan, suggestion?: string): Plan {
  const original = spoken(compact(question), model).replace(/(\d{4}年\d{1,2})([至到])(\d{1,2}月)/, "$1月$2$3")
  if (/^(生意|业务|经营|业绩)(怎么样|如何|情况)?$/.test(original))
    throw new QueryClarification(
      "你想了解哪个指标？",
      model.metrics.slice(0, 4).map((m) => m.label),
    )
  const clear = original.match(/^(?:取消|去掉|移除|清除)(.+?)(?:的?限制|的?筛选|条件)?$/)
  if (previous && /^(从头开始|重置|重新开始)$/.test(original)) return { metric: previous.metric, filters: [] }
  if (previous && clear && ["所有", "全部", "筛选"].includes(clear[1])) return { ...previous, filters: [] }
  if (previous && clear && !["所有", "全部", "筛选"].includes(clear[1])) {
    const target = clear[1]
    if (/^(时间|日期|时间范围)$/.test(target))
      return { ...previous, start: undefined, end: undefined, relative: undefined }
    if (/^(同比|环比|对比)$/.test(target)) return { ...previous, compare: undefined, contribution: undefined }
    if (/^(分组|拆分)$/.test(target))
      return {
        ...previous,
        group: undefined,
        grain: undefined,
        contribution: undefined,
        order: undefined,
        limit: undefined,
      }
    if (/^(排名|排序)$/.test(target)) return { ...previous, order: undefined, limit: undefined }
    const found = previous.filters.filter(
      (f) =>
        String(f.value) === target ||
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
  const contribution = /贡献|增量|为什么|为何|归因/.test(original)
  const fresh = /从头|重置|重新查询|重新开始/.test(original)
  const text = original.replace(
    /从头|重置|重新查询|重新开始|全量|同一范围|同期(?!比)|按原条件|贡献度?|增量|为什么|为何|归因|下降|降低|下滑|提高/g,
    (t) => (t === "同期" && /去年同期|上年同期/.test(original) ? "同期" : ""),
  )
  if (/下降|降低|下滑|提高/.test(original) && !contribution) throw new Error("请先指定比较基准，例如同比或环比。")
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
    (!found.items.length || /呢|再看|改成|改为|换成|换为|也看|同样|继续|同期|同一范围|按原条件/.test(original))
      ? previous
      : undefined
  const metric = ordered[0] ?? model.metrics.find((m) => m.id === (suggestion ?? context?.metric))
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
  const rest = found.rest.replace(/同比|去年同期比?|上年同期比?|yoy|环比|上一?期|mom/g, "")
  const range = period(rest, calendar?.end)
  const top = range.rest.match(/(前|后|倒数|top|bottom|最[高低多少大小好差]的?)([\d零一二两三四五六七八九十]+)个?/)
  const least = /(最低|最少|最小|最差|升序|从低到高|从小到大|倒数|bottom)/.test(range.rest) || top?.[1] === "后"
  const best = /最[高低多少大小好差]|最赚钱|最畅销/.test(range.rest)
  const rank = top || best || /排名|排行|排序|降序|从高到低|从大到小/.test(range.rest) || least
  if (rank && compare && /增长|涨幅|增幅/.test(range.rest))
    throw new Error("目前只支持按指标原值排名，不能对增长率排名。")
  const limit = top ? numeral(top[2]) : best ? 1 : undefined
  const dimensions = recognizeFields(model, range.rest.replace(top?.[0] ?? "", "").trim())
  const stripped = dimensions.rest
  const reset = /全部|所有|不限|清除筛选|取消筛选/.test(stripped)
  const filters = [
    ...(reset ? [] : (context?.filters ?? [])).filter(
      (f) => !dimensions.filters.some((v) => v.field === f.field) && dimensions.group !== f.field,
    ),
    ...dimensions.filters,
  ]
  const summary = /总计|合计|汇总|总共|整体|共计/.test(stripped)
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
  if (dimensions.group && trend) throw new Error("请分别查询时间趋势和分类明细，每次使用一个分组。")
  const group =
    dimensions.group ??
    (contribution && !context?.group
      ? model.tables
          .flatMap((t) => t.fields.map((f) => ({ id: `${t.id}.${f.id}`, label: f.label })))
          .find((f) => f.label === "品类" || f.label === "渠道")?.id
      : undefined) ??
    (trend || summary || filters.some((f) => f.field === context?.group) ? undefined : context?.group)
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
  if (/占比|构成|份额|饼图/.test(stripped) && (!group || !["sum", "count"].includes(metric.agg))) {
    throw new Error("占比需要可加总的指标和一个分组维度。")
  }
  const unknown = stripped
    .replace(/^分(?=\s)/, dimensions.group ? "" : "分")
    .replace(/改成|及|同时/g, "")
    .replace(
      /从高到低|从低到高|从大到小|从小到大|最好|最差|每个月|按月份|哪一天|哪天|哪个月|哪[周月年]|这个数据集|数据集|数据|统计图|total|sum|trends/g,
      "",
    )
    .replace(/增长率|增幅|涨幅|增长/g, compare ? "" : "$&")
    .replace(
      /请问|请|帮我|给我|我想知道|我想看|我想|展示|显示|生成|画个|绘制|一张|一份|一个|查一下|查看|分析|统计|计算|查询|对比|比较|相比|看看|看一下|看|一下|改为|换成|换为|再|继续|同样|也|在|从|到|与|和|按天|按日|每天|每日|逐日|日度|按周|每周|逐周|周度|按月|每月|逐月|月度|按年|每年|逐年|年度|按|分组|分别|拆分|拆解|细分|分布|维度|分类|情况|表现|统计图|柱状图|条形图|折线图|饼图|趋势图|趋势|走势|变化|构成|占比|份额|排名|排行|排序|升序|降序|从高到低|从低到高|从大到小|从小到大|最高|最低|最多|最少|最大|最小|名|哪个|哪些|各个|各|只有|仅|只|全部|所有|不限|清除筛选|取消筛选|整体|多少|总计|合计|汇总|总共|共计|总|有|为|是|等于|怎么样|怎样|如何|呢|吗|了|的|daily|weekly|monthly|yearly|trend|show|by|per|the|for|[ =]/g,
      "",
    )
  if (unknown && !suggestion)
    throw new Wording(`未识别“${unknown.slice(0, 24)}”，请使用本体中的指标、维度和实际取值。`)
  if (
    suggestion &&
    unknown.replace(
      /能不能|能否|可以|请教|想知道|想了解|知道|查查|盘一盘|盘点|到底|底|通过|算下|算一算|帮忙|一共|做|生意|赚|卖|出去|东西|钱|最|单子|单|开单|合起来|下来|营收|业绩|成交|销售|表现|怎么样|好|得|最好|盈利|利润|件|能|来/g,
      "",
    )
  ) {
    throw new Error(`不能确认“${unknown.slice(0, 24)}”的含义，请指定本体中的指标和筛选值。`)
  }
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
  return {
    metric: metric.id,
    measures: ordered.length > 1 ? ordered.map((m) => m.id) : ordered.length ? undefined : context?.measures,
    ratio: metric.id === "_margin" ? ratioDefinition(model) : undefined,
    contribution: contribution || undefined,
    relative: range.start
      ? rest.match(
          /(?:最近|过去|近)[\d零一二两三四五六七八九十]+个?(?:天|日|周|月|年)|今天|今日|昨天|昨日|上个月|上月|本月|这个月|本年|今年|去年|本季度|上季度|本季|上季|本周|上周|这周/,
        )?.[0]
      : context?.relative,
    filters,
    start,
    end,
    group,
    grain: granularity,
    compare: compare ?? context?.compare ?? (contribution ? "year" : undefined),
    limit: rank ? limit : group && group === context?.group ? context.limit : undefined,
    order: rank ? (least ? "asc" : "desc") : group && group === context?.group ? context.order : undefined,
  }
}

function recognizeFields(model: Model, text: string) {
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
  if (active.length > 1) throw new Error("请一次选择一个维度分组。")
  const date = active[0]?.field.type === "date" ? active[0].id : undefined
  return { filters: filters.items, rest: groups.rest, group: date ? undefined : active[0]?.id, date }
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

function period(text: string, anchor?: string): { rest: string; start?: string; end?: string } {
  const interval = text.match(
    /(\d{4}年\d{1,2}月(?:\d{1,2}日)?|\d{4}-\d{2})[至到~](\d{4}年\d{1,2}月(?:\d{1,2}日)?|\d{4}-\d{2}|\d{1,2}月)/,
  )
  if (interval) {
    const end = interval[2].length < 4 ? `${interval[1].slice(0, 4)}年${interval[2]}` : interval[2]
    return {
      rest: text.replace(interval[0], ""),
      start: period(interval[1], anchor).start,
      end: period(end, anchor).end,
    }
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
  const fixed = text.match(/(\d{4})年(?!度)(?:(\d{1,2})月(?:(\d{1,2})日)?)?|(\d{4})-(\d{2})/)
  const relative = text.match(
    /今天|今日|昨天|昨日|上个月|上月|本月|这个月|本年|今年|去年|本季度|上季度|本季|上季|本周|上周|这周/,
  )
  if (!span && !fixed && !relative) return { rest: text }
  if (!anchor) throw new Error("此指标的来源表没有可用的日期列。")
  const [year, month] = anchor.split("-").map(Number)
  if (span) {
    const count = numeral(span[1])
    if (!count || count > 3660) throw new Error("时间跨度应在 1 至 3660 之间。")
    const start =
      span[2] === "月"
        ? iso(year, month - count + 1, 1)
        : span[2] === "年"
          ? iso(year, month - count * 12 + 1, 1)
          : shift(anchor, 0, 1 - count * (span[2] === "周" ? 7 : 1))
    return { rest: text.replace(span[0], ""), start, end: anchor }
  }
  if (fixed) {
    const y = Number(fixed[1] ?? fixed[4])
    const m = Number(fixed[2] ?? fixed[5] ?? 1)
    const d = Number(fixed[3] ?? 1)
    const start = iso(y, m, d)
    if (start !== [y, String(m).padStart(2, "0"), String(d).padStart(2, "0")].join("-"))
      throw new Error("指定的日期不存在。")
    const end = fixed[3] ? start : fixed[2] || fixed[5] ? iso(y, m + 1, 0) : iso(y, 12, 31)
    return { rest: text.replace(fixed[0], ""), start, end: start <= anchor && anchor < end ? anchor : end }
  }
  const key = relative?.[0] ?? ""
  const rest = text.replace(key, "")
  const prior = /昨|上|去/.test(key)
  if (/天|日/.test(key)) {
    const day = shift(anchor, 0, prior ? -1 : 0)
    return { rest, start: day, end: day }
  }
  if (key.endsWith("周")) {
    const start = shift(anchor, 0, -((new Date(anchor).getUTCDay() + 6) % 7) - (prior ? 7 : 0))
    return { rest, start, end: prior ? shift(start, 0, 6) : anchor }
  }
  const width = key.endsWith("年") ? 12 : key.includes("季") ? 3 : 1
  const first = month - ((month - 1) % width)
  return { rest, start: iso(year, first - (prior ? width : 0), 1), end: prior ? iso(year, first, 0) : anchor }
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

function route(model: Model, table: string, destination: string, path: Relation[] = []): Relation[][] {
  if (table === destination) return [path]
  return model.relations
    .filter((r) => r.from === table && !path.some((p) => p.from === r.to))
    .flatMap((r) => route(model, r.to, destination, [...path, r]))
    .slice(0, 2)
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
  if (input.measures || input.contribution || input.ratio || input.metric === "_margin")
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
  const resolve = (id: string) => {
    const source = model.tables.find((t) => id.startsWith(`${t.id}.`))
    const field = source?.fields.find((f) => `${source.id}.${f.id}` === id)
    if (!source || !field) throw new Error("查询字段已失效，请重新选择。")
    const paths = route(model, table.id, source.id)
    if (paths.length !== 1) throw new Error(`“${field.label}”与指标之间没有唯一的多对一关联路径。`)
    for (const relation of paths[0]) dependencies.add(relation)
    return { column: column(source.id, field.id), field }
  }
  const group = plan.group ? resolve(plan.group) : undefined
  const filters = plan.filters.map((f) => ({ ...resolve(f.field), value: f.value }))
  for (const relation of dependencies) {
    const dimension = model.tables.find((t) => t.id === relation.to)
    if (
      !dimension ||
      relation.key !== dimension.key ||
      new Set(dimension.rows.map((row) => row[relation.key])).size !== dimension.rows.length
    )
      throw new Error("关联目标的主键不唯一，已停止计算以免重复计数。")
  }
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
  const joins = [...dependencies].map(
    (r) => `LEFT JOIN ${quote(r.to)} ON ${column(r.from, r.field)} = ${column(r.to, r.key)}`,
  )
  const params: Cell[] = filters.map((f) => f.value)
  const conditions = filters.map((f) => `${f.column} IS ?`)
  if (plan.grain) conditions.push(`${date} IS NOT NULL`)
  const base = [
    `WITH records AS (SELECT ${target} AS measure, ${bucket ?? "NULL"} AS category, ${date ?? "NULL"} AS day`,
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
  const sql = `${base}\n${[...select("current", range), ...(prior ? select("previous", prior) : [])].join("\nUNION ALL\n")}`
  const db = new Database(":memory:", { strict: true })
  try {
    load(db, table)
    const joined = new Set([...dependencies].map((r) => r.to))
    for (const t of model.tables.filter((t) => joined.has(t.id))) load(db, t)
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
  return `${metric.label}为 ${amount(total)}${change}。${detail}`
}
