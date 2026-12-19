import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { api } from "../server/api"
import { directoryIntent, discoverDirectory } from "../server/public/directory"

const question = "帮我找德国露营帐篷经销商的公开名录"
const source = {
  title: "协会会员目录",
  url: "https://industry.example/members?kind=tents",
  category: "行业协会",
  market: "德国",
  reason: "可按品类检索",
  example: "示例设备厂",
  access: "公开列表",
}

test("名录发现识别公开检索，避免接管工作区、指标查询和一般对话", () => {
  for (const q of [
    question,
    "用 TradeScope 找美国木工设备协会会员名录",
    "挖掘法国参展商名单",
    "数据源发现：澳大利亚咖啡机经销商",
    "找英国的户外用品行业协会会员目录",
    "查找日本进口商黄页",
    "德国露营经销商名录",
  ])
    expect(directoryIntent(q), q).toBe(true)
  for (const q of [
    "如何在 TradeScope 里上传数据？",
    "今年销售额",
    "我的客户名录中有多少人？",
    "查找我的数据源",
    "去掉渠道限制",
    "哪里可以找到中美公开 GDP 数据源？",
    "德国经销商今年的销售额",
  ])
    expect(directoryIntent(q), q).toBe(false)
})

function worker(fetch: (request: Request) => Response | Promise<Response>) {
  const path = `/tmp/chatbi-directory-${crypto.randomUUID()}.sock`
  const server = Bun.serve({ unix: path, fetch })
  return { path, [Symbol.asyncDispose]: () => server.stop(true) }
}

function event(...events: unknown[]) {
  const bytes = new TextEncoder().encode(`${events.map((e) => JSON.stringify(e)).join("\n")}\n`)
  const body = new ReadableStream({
    start(c) {
      c.enqueue(bytes.slice(0, 31))
      c.enqueue(bytes.slice(31))
      c.close()
    },
  })
  return new Response(body, { headers: { "Content-Type": "application/x-ndjson" } })
}

test("通过隔离 Unix 套接字只请求本次名录，跳过进度和非来源字段，按有效入口去重", async () => {
  const requests: unknown[] = []
  const expo = { ...source, title: "展商目录", url: "https://exhibition.example/list", category: "展会名录" }
  const tracked = `${source.url}&utm_source=search`
  await using endpoint = worker(async (req) => {
    requests.push([req.method, new URL(req.url).pathname, await req.json()])
    return event(
      { progress: { type: "search", title: "不应显示的进度" } },
      { progress: { type: "open", links: [{ url: tracked }, { url: expo.url }] } },
      {
        result: {
          sources: [
            { ...source, unrelated: "不应保留的字段", url: tracked },
            source,
            expo,
            { ...source, url: "https://unvisited.example" },
            { ...source, url: "http://unsecured.example" },
          ],
          customerQuery: "不应显示的线索",
          summary: "不应显示的摘要",
        },
      },
    )
  })
  const result = await discoverDirectory(question, AbortSignal.timeout(3000), endpoint.path)
  expect(requests).toEqual([
    ["POST", "/mine", { kind: "sources", query: question, filters: {}, limit: 5, exclude: [], sourceUrls: [] }],
  ])
  expect(result.query).toMatchObject({
    provider: "tradescope",
    indicator: "directories",
    entities: [],
    start: "",
    end: "",
  })
  expect(result.series).toEqual([])
  expect(result.sources).toEqual(
    [source, expo].map((s) => ({
      name: s.title,
      url: s.url,
      note: s.reason,
      category: s.category,
      market: s.market,
      example: s.example,
      access: s.access,
    })),
  )
  expect(result.insights[0]).toContain("2 个")
  expect(result.insights[0]).toContain("行业协会 1")
  expect(result.insights[0]).toContain("展会名录 1")
  expect(result.note).toContain("市场")
  expect(JSON.stringify(result)).not.toContain("不应")
})

test("名录未获可核对的公开入口时停止，不把发现失败算成市场规模为零", async () => {
  const invalid = [
    "http://directory.example",
    "https://127.0.0.1/",
    "https://user:secret@business.example/",
    "https://localhost/",
    "https://name.internal/",
    "https://directory.example/?token=secret",
    "https://directory.example/#access_token=secret",
    "javascript:void(0)",
  ]
  for (const url of invalid) {
    await using endpoint = worker(() =>
      event({ progress: { type: "open", links: [{ url }] } }, { result: { sources: [{ ...source, url }] } }),
    )
    await expect(discoverDirectory(question, AbortSignal.timeout(3000), endpoint.path)).rejects.toThrow("没有找到")
  }
})

test("名录拒绝不规范响应、错误详情、无证据、超大返回", async () => {
  for (const response of [
    event({ error: "私人调试信息" }),
    event({ result: { sources: [source] } }),
    event({ progress: { type: "open", links: [{ url: source.url }] } }),
    event({ result: { sources: [] } }),
    event({ result: { contacts: ["私人信息"] } }),
    event({ result: { sources: [{ ...source, title: "x".repeat(1024 * 1024) }] } }),
    new Response("私人调试信息"),
  ]) {
    await using endpoint = worker(() => response)
    const call = discoverDirectory(question, AbortSignal.timeout(3000), endpoint.path)
    await expect(call).rejects.toThrow("名录")
    await expect(call).rejects.not.toThrow("私人")
  }
})

test("取消请求、非名录问题、私有信息和无效配置不调用发现服务", async () => {
  const requests: string[] = []
  await using endpoint = worker((req) => {
    requests.push(req.url)
    return event({ result: { sources: [] } })
  })
  const signal = AbortSignal.timeout(3000)
  await expect(discoverDirectory(question, AbortSignal.abort(), endpoint.path)).rejects.toThrow()
  await expect(discoverDirectory(question, signal, "")).rejects.toThrow()
  for (const q of [
    "查询销售额",
    `${question}，根据我上传的文件`,
    `${question} a@example.org`,
    `${question} 13800138000`,
  ]) {
    await expect(discoverDirectory(q, signal, endpoint.path)).rejects.toThrow()
  }
  expect(requests).toEqual([])
})

test("联网名录按空间授权、限制模式、保存可复核的快照，撤权时退还未成功的问数", async () => {
  using db = new Database(":memory:", { strict: true })
  const visits: string[] = []
  const arrived = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await using endpoint = worker(async (req) => {
    visits.push((await req.json()).query)
    if (visits.length === 2) {
      arrived.resolve()
      await release.promise
    }
    return event({ progress: { type: "open", links: [{ url: source.url }] } }, { result: { sources: [source] } })
  })
  const config = {
    CHATBI_MODEL_LIMITS: JSON.stringify({ dailyCalls: 2, dailyCost: 2, context: 8192, allowRemote: true }),
    CHATBI_DIRECTORY_SOCKET: endpoint.path,
    CHATBI_PUBLIC_SEARCH: "1",
  }
  const saved = Object.keys(config).map((key) => [key, Bun.env[key]] as const)
  Object.assign(Bun.env, config)
  try {
    const route = api(db)
    function client(name: string) {
      let cookie = ""
      async function call(path: string, body?: unknown, status = 200) {
        const response = await route(
          new Request(`http://localhost/api/${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: { "Content-Type": "application/json", cookie },
            body: JSON.stringify(body),
          }),
        )
        cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie
        expect(response.status, path).toBe(status)
        return response.json()
      }
      return {
        call,
        register: () => call("auth/register", { name, email: `${name}@example.test`, password: "isolated-12345" }),
      }
    }
    const owner = client("directory")
    const editor = client("other")
    const input = { id: "retail", version: 1, mode: "web", question, requestId: "first" }
    await owner.call("auth/session")
    await editor.call("auth/session")
    expect((await owner.call("workspace")).directorySearch).toBe(false)
    await owner.call("ask", input, 400)
    await owner.register()
    await editor.register()
    await owner.call("spaces/create", { name: "名录试点" })
    await editor.call("spaces/join", await owner.call("spaces/invite", { role: "editor" }))
    expect((await owner.call("workspace")).directorySearch).toBe(true)
    expect((await editor.call("workspace")).directorySearch).toBe(false)
    await editor.call("ask", input, 400)
    await owner.call("ask", { ...input, mode: "auto" }, 400)
    expect(visits).toEqual([])
    const first = await owner.call("ask", input)
    expect(first.item.answer.total).toBe(1)
    expect(first.item.answer.publicData.sources[0].url).toBe(source.url)
    expect((await owner.call("ask", input)).item).toEqual(first.item)
    await editor.call(`conversation?id=${first.thread}`, undefined, 404)
    expect(visits).toEqual([question])
    expect(await owner.call("usage")).toMatchObject({ used: 1, knownCosts: 0, pending: 0 })
    const pending = owner.call("ask", { ...input, requestId: "second" }, 403)
    await arrived.promise
    await owner.call("public-policy", { enabled: false })
    release.resolve()
    await pending
    expect((await owner.call("workspace")).threads).toHaveLength(1)
    expect(await owner.call("usage")).toMatchObject({ used: 1, pending: 0 })
    await owner.call("public-policy", { enabled: true })
    await owner.call("ask", { ...input, requestId: "third" }, 400)
    const ref = { thread: first.thread, entry: first.item.id }
    await editor.call("public-save", ref, 404)
    const snapshot = await owner.call("public-save", ref)
    expect(snapshot.model.tables[0].rows[0].c4).toBe(source.url)
    expect((await owner.call("public-save", ref)).id).toBe(snapshot.id)
    expect(
      (await owner.call("workspace")).sources.filter((item: { id: string }) => item.id === snapshot.id),
    ).toHaveLength(1)
    const checked = await editor.call("ask", {
      id: snapshot.id,
      version: snapshot.version,
      question: "按分类统计记录数",
      mode: "data",
    })
    expect(checked.item.answer.rows).toMatchObject([{ label: "行业协会", value: 1 }])
    expect((await owner.call("model-usage")).calls).toBe(2)
    expect(visits).toEqual([question, question])
  } finally {
    release.resolve()
    for (const [key, value] of saved) {
      if (value === undefined) delete Bun.env[key]
      else Bun.env[key] = value
    }
  }
})

test("协会会员诉求不能以展会名录代答，传给 TradeScope 指定类别", async () => {
  const expo = { ...source, category: "展会名录", url: "https://expo.example/exhibitors" }
  await using endpoint = worker(async (req) => {
    expect((await req.json()).filters).toEqual({ 来源类型: ["行业协会"] })
    return event(
      { progress: { type: "open", links: [{ url: source.url }, { url: expo.url }] } },
      { result: { sources: [source, expo] } },
    )
  })
  const found = await discoverDirectory(
    "找德国木工设备行业协会的公开会员名录",
    AbortSignal.timeout(3000),
    endpoint.path,
  )
  expect(found.sources.map((s) => s.category)).toEqual(["行业协会"])
})
