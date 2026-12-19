import { createServer, request } from "node:http"
import { isDeepStrictEqual } from "node:util"

// The only caller is the ChatBI service account, via its systemd-owned socket.
// Never forward a requested URL, arbitrary worker inputs, or any request/response headers.
export function directoryProxy(socketPath) {
  let busy = false
  return createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    const fail = (status) => res.writeHead(status, { Connection: "close" }).end()
    if (req.method !== "POST" || req.url !== "/mine" || req.headers["content-type"] !== "application/json")
      return fail(400)
    if (busy) return fail(429)
    busy = true
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 72000)
    res.on("close", () => {
      clearTimeout(timer)
      busy = false
      if (!res.writableFinished) controller.abort()
    })
    const input = await parse(req).catch(() => undefined)
    if (res.destroyed) return
    if (!input) return fail(400)
    const body = await forward(socketPath, input, controller.signal).catch(() => undefined)
    if (res.destroyed) return
    if (!body) return fail(502)
    res.writeHead(200, { "Content-Type": "application/x-ndjson", Connection: "close" }).end(body)
  })
}

async function parse(req) {
  const data = await read(req, 2048)
  const input = JSON.parse(data.toString("utf8"))
  const query = input?.query
  if (typeof query !== "string" || !query.trim() || query.length > 300 || /[\r\n@]|https?:\/\//i.test(query))
    return
  const allowed = ["行业协会", "展会名录", "经销商网络", "行业目录", "采购公告", "贸易数据"]
  const categories = input?.filters?.["来源类型"]
  if (
    categories !== undefined &&
    (!Array.isArray(categories) ||
      !categories.length ||
      categories.length > allowed.length ||
      categories.some((value) => !allowed.includes(value)) ||
      new Set(categories).size !== categories.length)
  )
    return
  const payload = {
    kind: "sources",
    query,
    filters: categories ? { 来源类型: categories } : {},
    limit: 5,
    exclude: [],
    sourceUrls: [],
  }
  if (isDeepStrictEqual(input, payload)) return JSON.stringify(payload)
}

async function forward(socketPath, body, signal) {
  const response = await new Promise((resolve, reject) => {
    const req = request(
      {
        method: "POST",
        socketPath,
        path: "/mine",
        signal,
        agent: false,
        headers: { "Content-Type": "application/json" },
      },
      resolve,
    )
    req.on("error", reject)
    req.end(body)
  })
  if (response.statusCode !== 200 || !response.headers["content-type"]?.startsWith("application/x-ndjson")) {
    response.destroy()
    return
  }
  return read(response, 512 * 1024)
}

async function read(stream, max) {
  const chunks = []
  let bytes = 0
  for await (const chunk of stream) {
    bytes += chunk.byteLength
    if (bytes > max) throw new Error("Size limit exceeded")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// Only systemd socket activation starts a listener. Tests use isolated temporary sockets.
if (process.env.LISTEN_FDS === "1" && process.env.LISTEN_PID === String(process.pid))
  directoryProxy("/run/tradescope-worker/codex.sock").listen({ fd: 3 })
