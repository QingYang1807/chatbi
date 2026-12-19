import { isIP } from "node:net"
import { z } from "zod"
import type { PublicResult } from "../../shared/public"

const commerce =
  /企业|公司|行业|协会|会员|联盟|黄页|参展|展商|展会|展览|贸易|进口商|出口商|供应商|制造商|经销商|批发商|分销商|代理商|零售商|采购商|采购公告|门店|买家|厂家|厂商|商会|经销网络|经销店|渠道商/
const local =
  /我的|我们|我司|本公司|本地|内部|私有|工作区|工作空间|数据集|客户库|这[张份个]表|上传|附件|文件|上一[轮问]|刚才|不要联网|不联网|销售额|毛利|订单量/
const sensitive =
  /(?:token|password|passwd|secret|session|signature|credential|authorization|(?:api|access)[_-]?key|\b(?:key|auth|sig|sid|jwt|pwd|ticket))\s*[=:]/i

export function directoryIntent(q: string) {
  if (!commerce.test(q) || local.test(q)) return false
  return /名录|名单|黄页|会员目录|企业目录|行业目录|经销商目录|展商目录|公开目录|数据源发现|定向挖掘|TradeScope|(?:找|搜|查|发现).*(?:数据源|经销网络|采购公告)/i.test(
    q,
  )
}

const text = z.string().trim().min(1).max(600)
const categories = z.enum(["行业协会", "展会名录", "经销商网络", "行业目录", "采购公告", "贸易数据", "其他"])
const explicitCategories = [
  { label: categories.enum.行业协会, match: /协会.{0,8}会员|商会.{0,8}会员|行业协会(?:的)?(?:公开)?名录/ },
  {
    label: categories.enum.展会名录,
    match: /展会(?:名录|目录|名单)|展(?:览会|商).{0,6}(?:名单|名录|目录)|参展商/,
  },
  { label: categories.enum.经销商网络, match: /经销(?:商)?网络|官方经销商|授权经销商/ },
  { label: categories.enum.行业目录, match: /行业目录|黄页/ },
  { label: categories.enum.采购公告, match: /采购公告|招标公告/ },
  { label: categories.enum.贸易数据, match: /贸易数据|进口记录|出口记录/ },
]

const entry = z.object({
  title: text.max(160),
  url: z.string(),
  category: categories,
  market: text.max(160),
  reason: text,
  example: text,
  access: text,
})
const event = z.union([
  z.object({
    progress: z.object({ type: z.string(), links: z.array(z.object({ url: z.string() })).optional() }),
  }),
  z.object({ result: z.object({ sources: z.array(z.unknown()).max(5) }) }),
])

export function requireDirectoryQuery(q: string) {
  if (
    !directoryIntent(q) ||
    q.length > 300 ||
    sensitive.test(q) ||
    /@|https?:\/\/|\d{7,}|[\r\n]|电话|邮箱|手机号|密码|密钥/i.test(q)
  )
    throw new Error("请用简短的市场、产品和公开名录类型提问，不要包含私人资料或网址。")
  return q
}

export async function discoverDirectory(q: string, signal: AbortSignal, socket: string): Promise<PublicResult> {
  signal.throwIfAborted()
  if (!socket.startsWith("/")) throw new Error("未配置名录发现服务。")
  requireDirectoryQuery(q)
  const timeout = AbortSignal.timeout(70000)
  const wanted = explicitCategories.filter((type) => type.match.test(q)).map((type) => type.label)
  const sources = await search(q, wanted, AbortSignal.any([signal, timeout]), socket).catch(() => {
    signal.throwIfAborted()
    if (timeout.aborted) throw new Error("名录发现超时，请缩小市场或品类范围后重试。")
    throw new Error("名录发现服务暂不可用或未返回可核验的结果。")
  })
  if (!sources.length)
    throw new Error(
      `没有找到可核对的${wanted.length ? wanted.join("或") : "公开名录"}入口。请更换市场、来源类型或品类后重试。`,
    )
  const breakdown = entry.shape.category.options.flatMap((key) => {
    const count = sources.filter((s) => s.category === key).length
    return count ? [`${key} ${count} 个`] : []
  })
  return {
    query: {
      provider: "tradescope",
      indicator: "directories",
      label: "公开名录",
      unit: "个入口",
      entities: [],
      start: "",
      end: "",
    },
    series: [],
    sources,
    fetchedAt: Date.now(),
    insights: [`本次核对到 ${sources.length} 个公开名录入口，${breakdown.join("、")}。`],
    note: "TradeScope 已打开来源页，ChatBI 按入口链接去重并统计类别。每次最多返回 5 个入口，不能据此推断企业总数、市场规模或采购意愿。请打开原页核对示例和访问条件。",
  }
}

async function search(query: string, wanted: z.infer<typeof categories>[], signal: AbortSignal, socket: string) {
  // Only the stateless worker is used. TradeScope's web API includes unrelated jobs and bookmarks.
  const response = await fetch("http://localhost/mine", {
    unix: socket,
    method: "POST",
    redirect: "error",
    keepalive: false,
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "sources",
      query,
      filters: wanted.length ? { 来源类型: wanted } : {},
      limit: 5,
      exclude: [],
      sourceUrls: [],
    }),
  })
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get("Content-Type")?.startsWith("application/x-ndjson")
  ) {
    await response.body?.cancel()
    throw new Error("Invalid directory response")
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 512 * 1024) throw new Error("Directory limit exceeded")
    chunks.push(chunk)
  }
  signal.throwIfAborted()
  const events = Buffer.concat(chunks)
    .toString("utf8")
    .trim()
    .split("\n")
    .map((line) => event.parse(JSON.parse(line)))
  const last = events.pop()
  if (!last || !("result" in last)) throw new Error("Missing directory result")
  const opened = new Set(
    events.flatMap((e) =>
      "progress" in e && e.progress.type === "open"
        ? (e.progress.links ?? []).map((page) => reference(page.url))
        : [],
    ),
  )
  const seen = new Set<string>()
  return last.result.sources.flatMap((row) => {
    const parsed = entry.safeParse(row)
    if (!parsed.success || (wanted.length && !wanted.includes(parsed.data.category))) return []
    const item = parsed.data
    const url = reference(item.url)
    if (!url || !opened.has(url) || seen.has(url)) return []
    seen.add(url)
    return [
      {
        name: item.title,
        url,
        category: item.category,
        market: item.market,
        note: item.reason,
        example: item.example,
        access: item.access,
      },
    ]
  })
}

// Only links visible in the worker's open events may leave the service. ChatBI never fetches them.
function reference(value: string) {
  if (value.length > 2048 || !URL.canParse(value)) return
  const url = new URL(value)
  const host = url.hostname.replace(/\.$/, "")
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    isIP(host) ||
    !/^[\w-]+(?:\.[\w-]+)+$/.test(host) ||
    /\.(localhost|local|internal|lan|home|onion)$/.test(host)
  )
    return
  for (const params of [url.searchParams, new URLSearchParams(url.hash.slice(1))]) {
    if ([...params].some(([key, value]) => sensitive.test(`${key}=${value}`))) return
  }
  const tracking = [...url.searchParams.keys()].filter((key) => /^(utm_.*|gclid|fbclid|msclkid)$/i.test(key))
  tracking.forEach((key) => {
    url.searchParams.delete(key)
  })
  url.searchParams.sort()
  return url.href
}
