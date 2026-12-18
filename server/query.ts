import { Database } from "bun:sqlite"
import { z } from "zod"
import type { Answer, Cell, Field, Metric, Model, Plan, Relation, Table } from "../shared/model"

export const planSchema = z.strictObject({
  metric: z.string().min(1),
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

export async function ask(model: Model, question: string, previous?: Plan): Promise<Answer> {
  if (!question.trim() || question.length > 500) throw new Error("请用 1 至 500 个字符描述问题。")
  try {
    return answer(model, question, parse(model, question, previous))
  } catch (error) {
    // Only send unresolved wording to the optional model. Empty results, invalid
    // dates and ambiguous comparisons must never be silently reinterpreted.
    if (!(error instanceof Wording)) throw error
    if (/预测|未来|原因|为何|为什么|归因|预计|明年|下个月|下周|forecast|predict|why/i.test(question))
      throw new Error("目前可汇总和比较已有数据，暂不支持预测或因果归因。")
    if (!process.env.CHATBI_MODEL_URL || !process.env.CHATBI_MODEL) throw error
    if (/不含|不要|除外|除去|剔除|排除|高于|低于|超过|大于|小于|不少于|增长率最高|中位|[<>]/i.test(question))
      throw error
    const text = await rewrite(model, question, process.env.CHATBI_MODEL_URL, process.env.CHATBI_MODEL)
    if (!text) throw error
    const plan = parse(model, text, previous)
    // An LLM may turn “去年” into “近12个月”, or drop “华东”. Check its
    // interpretation against the constraints parsed from the original wording.
    const original = parse(model, question, previous, plan.metric)
    if (
      original.metric !== plan.metric ||
      original.start !== plan.start ||
      original.end !== plan.end ||
      original.compare !== plan.compare ||
      original.group !== plan.group ||
      original.grain !== plan.grain ||
      original.limit !== plan.limit ||
      original.order !== plan.order ||
      original.filters.length !== plan.filters.length ||
      original.filters.some((f) => !plan.filters.some((v) => v.field === f.field && v.value === f.value))
    ) {
      throw new Error("改写改变了查询条件，请明确指定时间、筛选条件和指标。")
    }
    return { ...answer(model, question, plan), source: "llm", rewrite: text }
  }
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
  const text = compact(question)
  const found = mentions(
    text,
    model.metrics.flatMap((item) => names(item).map((token) => ({ token, item }))),
  )
  if (found.items.length > 1) throw new Error("请一次选择一个指标，其他指标可以在下一句追问。")
  const context =
    (!found.items.length && !suggestion) || /呢|再看|改为|换成|换为|也看|同样|继续/.test(text)
      ? previous
      : undefined
  const metric = found.items[0] ?? model.metrics.find((m) => m.id === (suggestion ?? context?.metric))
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
  const rest = found.rest.replace(/同比|去年同期|上年同期|yoy|环比|上一?期|mom/g, "")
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
    !reset &&
    !summary
  ) {
    throw new Wording("请说明要切换的指标、维度、筛选条件或时间。")
  }
  return {
    metric: metric.id,
    filters,
    start,
    end,
    group,
    grain: granularity,
    compare: compare ?? context?.compare,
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

export function execute(model: Model, input: Plan): Answer {
  const metric = model.metrics.find((m) => m.id === input.metric)
  const table = model.tables.find((t) => t.id === metric?.table)
  if (!metric || !table?.fields.some((f) => f.id === metric.field)) throw new Error("查询指标已失效，请重新选择。")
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
  const aggregate = `${agg}(${metric.agg === "distinct" ? "DISTINCT " : ""}measure)`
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
      throw new Error("当前筛选范围没有可计算的数据，请调整时间或筛选条件。")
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

async function rewrite(model: Model, question: string, url: string, name: string) {
  const env = process.env.CHATBI_MODEL_KEY
  const metadata = {
    指标: model.metrics.map((m) => m.label),
    维度: model.tables.flatMap((t) => t.fields.filter((f) => f.type !== "number").map((f) => f.label)),
  }
  const response = await fetch(`${url.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(env ? { Authorization: `Bearer ${env}` } : {}) },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      model: name,
      temperature: 0,
      max_tokens: 200,
      ...(url.includes(":11434/") ? { reasoning_effort: "none" } : {}),
      messages: [
        {
          role: "system",
          content:
            "只改写问句，去掉口语，保留原义，选择一个已有指标。销售额是卖了多少钱，毛利润是赚了多少钱，订单量是几单，销量是几件。时间和筛选值必须逐字保留，禁止把今年、去年、上个月换成最近几个月。只有明确问“最”才取前1。预测、原因、缺失指标或无法表达时仅输出 NONE。问：上月赚了多少钱？答：上月毛利润。问：上周各平台卖了多少钱？答：上周按渠道销售额。问：哪个商品卖得最多？答：按商品销量前1。只输出改写后的中文问句。",
        },
        { role: "user", content: JSON.stringify({ ...metadata, 问题: question }) },
      ],
    }),
  }).catch(() => undefined)
  if (!response?.ok) return
  const result = z
    .object({ choices: z.array(z.object({ message: z.object({ content: z.string().max(500) }) })) })
    .safeParse(await response.json().catch(() => undefined))
  const text = result.data?.choices[0]?.message.content.trim()
  if (text && text !== "NONE") return text
}
