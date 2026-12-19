import type { Database } from "bun:sqlite"
import type { Answer, Mode, Provider } from "../../shared/model"
import type { PublicQuery, PublicResult } from "../../shared/public"
import { briefingInstructions, verifyBrief } from "../brief"
import { authorizeBudget } from "../budget"
import { infer, modelAvailable } from "../model-router"
import { prepare, toAnswer } from "./analyze"
import { catalogQuery, discoverChart, fetchChart, knownTopic } from "./catalog"
import { economies } from "./countries"
import { dailyIntent, fetchDaily } from "./daily"
import { directoryIntent, discoverDirectory, requireDirectoryQuery } from "./directory"
import { fetchFilings, filingsIntent } from "./filings"
import { reader, type Reader } from "./network"
import { windowFor } from "./period"
import { discoverWorldBank, fetchWorldBank, worldBankIntent } from "./worldbank"

type Options = {
  space: string
  db: Database
  provider?: Provider
  mode?: Mode
  signal: AbortSignal
  access?: { publicSearch: boolean; directorySearch: boolean }
}
type Usage = NonNullable<Answer["usage"]>
const cache = new Map<string, PublicResult>()
const local =
  /我们|我司|本公司|工作区|内部|本地数据|刚上传|这[份张个]表|模拟数据|样例数据|我的数据|订单|按渠道|按门店|按品类|经销商销售额|客户编号|业务本体|指标口径|不要联网|不联网/
const macro =
  /GDP|国内生产总值|人口|生育率|失业率|通胀|通货膨胀|CPI|国民收入|预期寿命|人均|基尼|互联网普及率|碳排放|二氧化碳排放|世界银行|OWID|公开图表|world bank|\b[A-Z]{2,4}\.[A-Z0-9_]+\.[A-Z0-9_.]+/i
const lookup = /联网|上网|网上|公开数据|数据源发现|找数据|帮我搜|搜一下|查找数据源|从网络|\bOWID\b|世界银行/i
const refresh =
  /^(?:请|帮我)?(?:重新获取|刷新|重新抓取|重新查)(?:一下)?(?:公开|这些|当前|这份)?(?:数据|结果)?[。？！!？]?$/
const follow =
  /^(?:(?:[请再帮我改换只回看查调缩短扩展大成到为一下就那对比分析显示按从时间范围取的数据呢吧走势趋势最近过新当前至今昨去上本个零一二两三四五六七八九十百年月日天周\d\s.,/，。~—？?!-])+)$/
const explain =
  /^(?:请|帮我)?(?:深度|深入|详细)?(?:解读|分析|总结|解释|研究)(?:下|一下)?(?:上[一面]|这[个份张组些次]|刚才|上述|当前|该结果|数据|结果|[。？?！!]*$)/
const unsupported =
  /预测|预估|未来|明年|后年|forecast|projection|实时行情|即时行情|各省|各市|各行业|各个行业|分省|分行业|各国排名|全球排名|全球前|世界前/i

// Only a positive public intent may leave the workspace. Never use an unsuccessful
// business query as a reason to send the question to a discovery service.
export async function publicAnswer(
  question: string,
  previous: PublicResult | undefined,
  opts: Options,
): Promise<Answer | undefined> {
  if (opts.mode === "data" || opts.mode === "chat") return
  const q = question.trim().normalize("NFKC")
  const web = opts.mode === "web"
  if (q.length > 500 && web) throw new Error("请用 500 字以内描述一个公开指标、对象和时间范围。")
  const prior = previous?.query.provider === "tradescope" ? undefined : previous
  const explicit = web || lookup.test(q)
  const signal = AbortSignal.any([opts.signal, AbortSignal.timeout(77000)])
  const input = { ...opts, signal }
  if (local.test(q) || /https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(q)) {
    if (explicit)
      throw new Error("联网问数仅检索公开指标或公开名录。请移除私人信息与链接，工作区问题请切换到「问数」。")
    return
  }
  const enabled = Bun.env.CHATBI_PUBLIC_SEARCH !== "0" && opts.access?.publicSearch !== false
  if (directoryIntent(q)) {
    if (!enabled || !opts.access?.directorySearch || !Bun.env.CHATBI_DIRECTORY_SOCKET)
      throw new Error("该空间未开放 TradeScope 名录检索。未访问其他任务或私有名录。")
    if (!web) throw new Error("查询公开名录会将本次问题发送到 TradeScope。请切换到「联网问数」发送。")
    return directories(q, input, Bun.env.CHATBI_DIRECTORY_SOCKET)
  }
  if (
    !explicit &&
    !prior &&
    /^(?:请|帮我)?(?:介绍|解释|分析一下什么是|什么是|怎么理解|如何理解|写一|翻译)|是什么意思|是什么[?。!]*$|怎么算|的定义/.test(
      q,
    )
  )
    return
  if (prior && explain.test(q)) {
    if (!enabled) throw new Error("当前空间已关闭联网问数。")
    return interpret(toAnswer({ ...prior, cached: true }), input, true)
  }
  const scope = economies(q)
  const recognized =
    explicit ||
    macro.test(q) ||
    !!knownTopic(q) ||
    (scope.entities.length > 0 &&
      /近.{1,5}年|[12]\d{3}年|最新|年均|趋势|对比|产量|寿命|占比|普及率|变化|装机|渗透率|价格|出口|进口|增长率|流行率|有多少|历年/.test(
        q,
      ))
  if ((recognized || prior) && unsupported.test(q))
    throw new Error(
      "此查询超出可核验范围，请指定已发布的历史指标及明确的国家、地区或公司，暂不支持预测和细分汇总。",
    )
  const repeat = refresh.test(q)
  const periodOnly =
    prior && (repeat || (q.length <= 100 && /年|月|日|天|周|最新|趋势|走势/.test(q) && follow.test(q)))
  if (
    !explicit &&
    !recognized &&
    !periodOnly &&
    /销售额|今年订单|按地区|渠道|工作空间|营业额|指标字典|GMV/i.test(q)
  )
    return
  const plan = periodOnly
    ? prior.query
    : (dailyIntent(q) ?? filingsIntent(q, prior?.query) ?? worldBankIntent(q, prior?.query))
  if (!plan && !recognized && !prior) return
  if (!enabled) throw new Error("当前空间已关闭联网问数。请使用「问数」查询已导入的数据。")
  if (q.length > 500) throw new Error("请用 500 字以内描述一个公开指标、对象和时间范围。")
  signal.throwIfAborted()
  const get = reader(signal)
  const calls: Usage[] = []
  async function choose(instructions: string, prompt: string) {
    const result = await infer({ ...input, instructions, prompt, json: true })
    calls.push(result.usage)
    return result.text
  }
  const old = prior?.query
  const shortRegion =
    old?.provider === "owid" &&
    scope.entities.length &&
    /^(?:再加上?|加入|加上|也|只看|改看|换成|还有|跟|和|与|对比|比较|呢|[\s、，,。?])*$/u.test(scope.rest)
  const query =
    plan ??
    (shortRegion
      ? catalogQuery(q, old.indicator, old.label, old)
      : knownTopic(q) || /OWID|公开图表/i.test(q)
        ? await discoverChart(q, get, undefined, old)
        : ((await discoverWorldBank(q, get.json, old)) ??
          (await discoverChart(q, get, modelAvailable() ? choose : undefined, old))))
  if (!query) {
    throw new Error(
      "未找到口径一致、可核对的公开数据。请写明对象、指标和时间，或指定世界银行指标代码。未使用工作区样例代答。",
    )
  }
  const period = windowFor(q, query.provider, old)
  const resolved = { ...query, ...period }
  const key = JSON.stringify([
    opts.space,
    resolved.provider,
    resolved.indicator,
    resolved.entities,
    resolved.start,
    resolved.end,
    resolved.recent,
  ])
  const hit = cache.get(key)
  // Narrowing a conversation uses its own immutable observations, even after a restart.
  const compatible =
    old &&
    resolved.provider === old.provider &&
    resolved.indicator === old.indicator &&
    resolved.entities.every((id) => old.entities.includes(id))
  const projected =
    compatible && prior ? resolved.entities.map((id) => prior.series[old.entities.indexOf(id)]) : []
  const aligned =
    projected.length > 0 &&
    prior &&
    projected
      .map((s) => s.points.at(-1)?.date)
      .sort()
      .at(-1) ===
      prior.series
        .map((s) => s.points.at(-1)?.date)
        .sort()
        .at(-1)
  const narrow =
    prior &&
    compatible &&
    !repeat &&
    resolved.end === prior.query.end &&
    ((aligned && resolved.recent && prior.query.recent && resolved.recent <= prior.query.recent) ||
      (!resolved.recent && !prior.query.recent && prior.query.start && resolved.start >= prior.query.start))
  const data =
    narrow && prior
      ? {
          ...prepare(resolved, { series: projected, sources: prior.sources, note: prior.sourceNote }),
          cached: true,
          fetchedAt: prior.fetchedAt,
        }
      : !repeat && hit && Date.now() - hit.fetchedAt < 600000
        ? { ...hit, cached: true }
        : await collect(resolved, get)
  signal.throwIfAborted()
  if (!data.cached) {
    if (cache.size >= 96) cache.delete(cache.keys().next().value ?? "")
    cache.set(key, data)
  }
  const answer = toAnswer(data, combine(calls))
  return opts.mode === "insight" || /^(?:请|帮我)?(?:深度|深入)(?:解读|分析)/.test(q)
    ? interpret(answer, input, false)
    : answer
}

async function collect(query: PublicQuery, get: Reader) {
  if (query.provider === "owid") {
    const result = await fetchChart(query, get)
    return prepare(result.query, result.data)
  }
  const values =
    query.provider === "worldbank"
      ? await fetchWorldBank(query, get.json)
      : query.provider === "filings"
        ? await fetchFilings(query, get.json)
        : await fetchDaily(query, get)
  return prepare(query, values)
}

function combine(calls: Usage[]) {
  if (!calls.length) return
  return {
    ...calls[0],
    tokens: calls.reduce((n, c) => n + c.tokens, 0),
    elapsedMs: calls.reduce((n, c) => n + c.elapsedMs, 0),
    cost: calls.reduce((n, c) => n + c.cost, 0),
  }
}

async function interpret(answer: Answer, input: Options, context: boolean): Promise<Answer> {
  const facts = answer.publicData?.insights
  if (!facts?.length || !modelAvailable())
    return { ...answer, warning: "未启用模型解读，已保留可核验的计算结果。" }
  const result = await infer({
    ...input,
    json: true,
    instructions: `${briefingInstructions}围绕公开统计数据设计核验方法，注意发布时间、口径和缺口。`,
    prompt: JSON.stringify({ metric: answer.metric.label, facts: facts.map((text, i) => `[F${i + 1}] ${text}`) }),
  }).catch(() => undefined)
  input.signal.throwIfAborted()
  if (!result) return { ...answer, warning: "模型不可用或预算不足，已保留可核验的公开数据分析。" }
  const brief = verifyBrief(result.text, facts)
  return {
    ...answer,
    source: "llm",
    usage: combine(answer.usage ? [answer.usage, result.usage] : [result.usage]),
    warning: brief.warning,
    narrative: {
      kind: "insight",
      provider: result.provider,
      markdown: brief.markdown,
      evidence: facts,
      findings: brief.findings,
      context,
    },
  }
}

async function directories(q: string, opts: Options, socket: string): Promise<Answer> {
  requireDirectoryQuery(q)
  const tag = "TradeScope · 名录发现"
  const count = opts.db
    .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM model_usage WHERE day=date('now') AND model=?")
    .get(tag)
  if ((count?.n ?? 0) >= 10) throw new Error("今天的名录发现服务额度已用完。")
  const reservation = authorizeBudget(
    opts.space,
    { model: tag, tokens: Buffer.byteLength(q) + 128, cost: 0, remote: true },
    opts.db,
  )
  const start = performance.now()
  let status = "failed"
  try {
    const data = await discoverDirectory(q, opts.signal, socket)
    status = "completed"
    return {
      publicData: data,
      title: "公开名录 · 来源发现",
      summary: data.insights[0],
      source: "llm",
      metric: {
        id: data.query.indicator,
        label: data.query.label,
        field: "",
        table: "",
        agg: "count",
        unit: "个",
      },
      plan: { metric: "", filters: [] },
      chart: "number",
      total: data.sources.length,
      rows: [],
      params: [],
      sql: "",
    }
  } finally {
    reservation.finish({
      status,
      tokens: 0,
      elapsedMs: performance.now() - start,
      cost: 0,
      costSource: "TradeScope 未提供 token 及费用，不计入金额估算",
    })
  }
}
