import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, request } from "node:http"
import { test } from "node:test"
import { directoryProxy } from "../ops/chatbi-directory.mjs"

const payload = {
  kind: "sources",
  query: "找德国露营装备经销商名录",
  filters: {},
  limit: 5,
  exclude: [],
  sourceUrls: [],
}
const ndjson = "application/x-ndjson"

async function fixture(worker, verify) {
  const path = `/tmp/chatbi-${crypto.randomUUID()}`
  const upstream = createServer(worker)
  const proxy = directoryProxy(`${path}.upstream`)
  try {
    await once(upstream.listen(`${path}.upstream`), "listening")
    await once(proxy.listen(path), "listening")
    await verify(
      (input = payload, route = "/mine", signal) =>
        new Promise((resolve, reject) => {
          const req = request(
            {
              method: "POST",
              path: route,
              socketPath: path,
              signal,
              agent: false,
              headers: { "Content-Type": "application/json", "X-Test": "not-forwarded" },
            },
            async (resp) => {
              const chunks = []
              for await (const chunk of resp) chunks.push(chunk)
              resolve({
                status: resp.statusCode,
                body: Buffer.concat(chunks).toString("utf8"),
                headers: resp.headers,
              })
            },
          )
          req.on("error", reject)
          req.end(JSON.stringify(input))
        }),
    )
  } finally {
    proxy.close()
    upstream.close()
  }
}

test("ChatBI 专属转发仅允许固定名录参数和路径，隔离两端请求头", async () => {
  const visits = []
  const lines = '{"progress":{"type":"search"}}\n{"result":{"sources":[]}}\n'
  await fixture(
    async (req, res) => {
      const data = []
      for await (const chunk of req) data.push(chunk)
      visits.push([req.method, req.url, req.headers["x-test"], JSON.parse(Buffer.concat(data).toString("utf8"))])
      res.writeHead(200, { "Content-Type": ndjson, "X-Test": "private" }).end(lines)
    },
    async (send) => {
      for (const denied of [
        { method: "crawler" },
        { kind: "companies" },
        { limit: 20 },
        { seeds: [] },
        { filters: { a: [] } },
        { filters: { 来源类型: ["未定义类别"] } },
        { filters: { 来源类型: ["行业协会", "行业协会"] } },
        { exclude: ["https://directory.example/"] },
        { sourceUrls: ["https://directory.example/"] },
        { query: "   " },
        { query: "a".repeat(301) },
        { query: "a@example.test" },
        { query: "https://example.test" },
      ])
        assert.equal((await send({ ...payload, ...denied })).status, 400)
      assert.equal((await send(payload, "/api/library")).status, 400)
      assert.equal((await send(payload, "/mine?tag=test")).status, 400)
      assert.equal(visits.length, 0)
      const result = await send()
      assert.deepEqual(visits, [["POST", "/mine", undefined, payload]])
      assert.equal(result.status, 200)
      assert.equal(result.body, lines)
      assert.equal(result.headers["content-type"], ndjson)
      assert.equal(result.headers["x-test"], undefined)
      const classified = { ...payload, filters: { 来源类型: ["行业协会"] } }
      assert.equal((await send(classified)).status, 200)
      assert.deepEqual(visits.at(-1)?.[3], classified)
    },
  )
})

test("名录转发失败不返回服务内部错误，不接受大响应或跟随跳转", async () => {
  const replies = [
    [500, ndjson, "private-error"],
    [302, ndjson, "moved"],
    [200, "text/plain", "unrelated"],
    [200, ndjson, "x".repeat(512 * 1024 + 1)],
  ]
  await fixture(
    (_, res) => {
      const [code, type, body] = replies.shift()
      res.writeHead(code, { "Content-Type": type, Location: "/other" }).end(body)
    },
    async (send) => {
      for (let n = 0; n < 4; n++) {
        const result = await send()
        assert.equal(result.status, 502)
        assert.equal(result.body, "")
        assert.equal(result.headers.location, undefined)
      }
    },
  )
})

test("名录仅单个请求运行，前端停止时中止上游工作", async () => {
  const started = Promise.withResolvers()
  const cancelled = Promise.withResolvers()
  await fixture(
    (_, res) => {
      res.writeHead(200, { "Content-Type": ndjson })
      res.write('{"progress":{"type":"search"}}\n')
      res.on("close", cancelled.resolve)
      started.resolve()
    },
    async (send) => {
      const control = new AbortController()
      const initial = send(payload, "/mine", control.signal)
      await started.promise
      assert.equal((await send()).status, 429)
      control.abort()
      await assert.rejects(initial, { name: "AbortError" })
      await cancelled.promise
    },
  )
})
