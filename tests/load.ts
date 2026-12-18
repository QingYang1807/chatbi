import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { cpus, release, totalmem } from "node:os"
import { seed } from "../server/seed.ts"
import type { Result } from "../shared/app"
import type { Answer } from "../shared/model"

const sample = seed()
const orders = sample.tables[0].rows.filter((row) => String(row.date).startsWith("2026-"))
const cents = (field: string) => orders.reduce((sum, row) => sum + Math.round(Number(row[field]) * 100), 0)
const rounds = 12
const concurrency = 4
const cases: { question: string; verify: (answer: Answer) => void }[] = [
  {
    question: "今年华东天猫销售额",
    verify(answer) {
      assert.match(answer.sql, /JOIN/i)
      assert.equal(Math.round(answer.total * 100), 51201690)
    },
  },
  {
    question: "今年销售额和毛利润",
    verify(answer) {
      assert.deepEqual(
        answer.measures?.map((m) => Math.round(m.total * 100)),
        [cents("amount"), cents("profit")],
      )
    },
  },
  {
    question: "近12个月销售额趋势，与去年同期对比",
    verify(answer) {
      assert.equal(answer.rows.length, 12)
      assert.equal(Math.round(answer.total * 100), 573949231)
      assert.equal(Math.round((answer.previous ?? 0) * 100), 455856952)
    },
  },
]
const server = spawn("bun", ["--no-env-file", "server/index.ts"], {
  cwd: new URL("../", import.meta.url),
  env: { PATH: process.env.PATH, CHATBI_HOST: "127.0.0.1", CHATBI_DB: ":memory:", PORT: "0" },
  stdio: ["ignore", "pipe", "inherit"],
})
try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const url = String(ready).match(/^ChatBI (http:\/\/127\.0\.0\.1:\d+\/)/)?.[1]
  assert(url)
  const cookies = await Promise.all(
    Array.from({ length: concurrency }, async () => {
      const session = await fetch(`${url}api/auth/session`, { redirect: "error" })
      const cookie = session.headers.get("set-cookie")?.split(";")[0]
      assert(cookie)
      await session.json()
      return cookie
    }),
  )
  assert.equal(new Set(cookies).size, concurrency)
  const start = performance.now()
  const results = await Promise.all(
    cookies.map(async (cookie, index) => {
      const samples: { ms: number; error?: string }[] = []
      for (let i = 0; i < rounds; i++) {
        const check = cases[(index + i) % cases.length]
        const sent = performance.now()
        try {
          const result: Response = await fetch(`${url}api/ask`, {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(30000),
            headers: { cookie, "Content-Type": "application/json" },
            body: JSON.stringify({
              id: "retail",
              version: 1,
              question: check.question,
              requestId: crypto.randomUUID(),
            }),
          })
          assert.equal(result.status, 200)
          const response: Result = await result.json()
          const ms = performance.now() - sent
          assert(response.thread)
          check.verify(response.item.answer)
          samples.push({ ms })
        } catch (error) {
          samples.push({ ms: performance.now() - sent, error: `${check.question} · ${String(error)}` })
        }
      }
      return samples
    }),
  )
  const seconds = (performance.now() - start) / 1000
  const times = results
    .flat()
    .map((r) => r.ms)
    .sort((a, b) => a - b)
  const errors = results.flat().flatMap((r) => (r.error ? [r.error] : []))
  const passed = times.length - errors.length
  const processors = cpus()
  const mid = times.length / 2
  console.log(
    JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        runtime: process.versions.bun ? `Bun ${process.versions.bun}` : process.version,
        host: [process.platform, process.arch, release(), processors[0].model],
        cores: processors.length,
        memoryGiB: Math.round(totalmem() / 2 ** 30),
        rows: sample.tables.map((t) => t.rows.length),
        concurrency,
        rounds,
        passed,
        total: times.length,
        passPercent: (passed * 100) / times.length,
        medianMs: Number(((times[mid - 1] + times[mid]) / 2).toFixed(2)),
        p95Ms: Number(times[Math.ceil(times.length * 0.95) - 1].toFixed(2)),
        elapsedMs: Math.round(seconds * 1000),
        successPerSecond: Number((passed / seconds).toFixed(2)),
        failures: [...new Set(errors)].slice(0, 3),
      },
      null,
      2,
    ),
  )
  assert.equal(errors.length, 0)
} finally {
  server.kill()
}
