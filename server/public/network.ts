// No user, model or search result can choose a remote host or supply request headers.
const paths = new Map([
  ["api.worldbank.org", /^\/v2\/(?:(?:zh\/)?indicator|country\/[A-Z0-9;]+\/indicator\/[A-Za-z0-9._-]+)$/],
  [
    "data.sec.gov",
    /^\/api\/xbrl\/companyconcept\/CIK\d{10}\/us-gaap\/(?:RevenueFromContractWithCustomerExcludingAssessedTax|SalesRevenueNet|Revenues|NetIncomeLoss|OperatingIncomeLoss|GrossProfit|ResearchAndDevelopmentExpense)\.json$/,
  ],
  ["api.frankfurter.dev", /^\/v2\/rates$/],
  ["www.eia.gov", /^\/dnav\/pet\/hist\/(?:RWTC|RBRTE)d\.htm$/],
  ["fred.stlouisfed.org", /^\/graph\/fredgraph\.csv$/],
  ["api.npmjs.org", /^\/downloads\/range\/\d{4}-\d\d-\d\d:\d{4}-\d\d-\d\d\/[a-z0-9][a-z0-9._-]{0,63}$/],
  ["ourworldindata.org", /^\/(?:sitemap\.xml|grapher\/[a-z0-9-]{2,155}\.(?:csv|metadata\.json))$/],
])
export function publicUrl(input: string) {
  if (input.length > 640 || !URL.canParse(input)) throw new Error("无效的公开数据地址。")
  const url = new URL(input)
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !paths.get(url.hostname)?.test(url.pathname)
  )
    throw new Error("此地址不属于可验证的公开数据接口。")
  if (url.hostname === "www.eia.gov" && url.search) throw new Error("只支持能源信息署的两条日度现货序列。")
  return url
}

let nextFiling = 0
let active = 0
const maxBytes = 5 * 1024 * 1024
export function reader(signal: AbortSignal) {
  let count = 0
  async function load(input: string, retry: boolean) {
    const url = publicUrl(input)
    if (++count > 18) throw new Error("本次检索请求较多，请减少比较对象。")
    signal.throwIfAborted()
    if (url.hostname === "data.sec.gov") {
      const slot = Math.max(Date.now(), nextFiling)
      nextFiling = slot + 165
      if (slot > Date.now()) await Bun.sleep(slot - Date.now())
    }
    if (active >= 16) throw new Error("公开数据服务繁忙，请稍后重试。")
    active++
    try {
      const response = await fetch(url, {
        method: "GET",
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.any([signal, AbortSignal.timeout(retry ? 23000 : 12500)]),
        keepalive: !retry,
        headers: { "user-agent": "ChatBI/0.5 (+https://chatbi.qingyang.ai/)" },
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new Error(`公开来源 ${url.hostname} 返回 ${response.status}，请缩小范围或稍后重试。`)
      }
      const chunks: Uint8Array[] = []
      let length = 0
      for await (const chunk of response.body) {
        length += chunk.byteLength
        if (length > maxBytes) throw new Error("公开数据超过单次下载上限，请缩小查询范围。")
        chunks.push(chunk)
      }
      return Buffer.concat(chunks).toString("utf8")
    } finally {
      active--
    }
  }
  async function text(url: string) {
    // Retry a transport interruption once. Do not replay cancelled requests or HTTP errors.
    return load(url, false)
      .catch((error: unknown) => {
        if (
          signal.aborted ||
          (error instanceof Error && /[一-龥]/.test(error.message) && !/返回 50[0234]/.test(error.message))
        )
          throw error
        return load(url, true)
      })
      .catch((error: unknown) => {
        if (signal.aborted) throw new Error("联网检索已取消或超时。")
        if (error instanceof Error && /[\u4e00-\u9fa5]/.test(error.message)) throw error
        throw new Error("暂时无法连接公开数据源，请稍后重试。")
      })
  }
  async function json(url: string): Promise<unknown> {
    const data = await text(url)
    try {
      return JSON.parse(data)
    } catch {
      throw new Error("公开来源未返回有效的数据，无法可靠分析。")
    }
  }
  return { text, json }
}
export type Reader = ReturnType<typeof reader>
