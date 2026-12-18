import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { api } from "./api"
const file = process.env.CHATBI_DB ?? ".data/chatbi.sqlite"
mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
const db = new Database(file, { create: true, strict: true })
db.exec("PRAGMA journal_mode=WAL; PRAGMA journal_size_limit=33554432;")
if (process.env.CHATBI_DB_LIMIT_MB) {
  const size = db.query<{ page_size: number }, []>("PRAGMA page_size").get()
  if (size)
    db.exec(
      `PRAGMA max_page_count=${Math.floor((Number(process.env.CHATBI_DB_LIMIT_MB) * 1024 * 1024) / size.page_size)}`,
    )
}
const route = api(db)
if (Bun.argv.includes("--check-migration")) {
  db.close()
  process.exit(0)
}
// Catch up at startup, then check a bounded batch on the single SQLite writer.
function dueReports() {
  try {
    route.tick()
  } catch (error) {
    console.error("Report scheduler failed", error instanceof Error ? error.name : "unknown")
  }
}
dueReports()
setInterval(dueReports, 30000)
const server = Bun.serve({
  hostname: process.env.CHATBI_HOST ?? "127.0.0.1",
  port: Number(process.env.PORT || 45197),
  maxRequestBodySize: 12 * 1024 * 1024,
  idleTimeout: 90,
  async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === "/healthz") return Response.json({ status: "ok" })
    if (path.startsWith("/api/")) return route(req)
    const denied = await route.gate(req)
    if (denied) return denied
    if (path !== "/" && !/^\/(assets\/[A-Za-z0-9_\-.]+|icon.svg|index.html)$/.test(path))
      return new Response("Not found", { status: 404 })
    const asset = Bun.file(join("dist", path === "/" ? "/index.html" : path))
    if (!(await asset.exists())) return new Response("Run bun run build", { status: 404 })
    return new Response(asset, {
      headers: {
        "Cache-Control":
          process.env.CHATBI_AUTH_MODE === "oidc_only"
            ? "private, no-store"
            : path.startsWith("/assets/")
              ? "public,max-age=31536000,immutable"
              : "no-cache",
        "Content-Security-Policy":
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    })
  },
})
console.log("ChatBI", server.url.href)
