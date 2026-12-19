import assert from "node:assert/strict"
import { Database } from "bun:sqlite"
import { z } from "zod"
import { publicAnswer } from "../server/public/search"
import type { PublicResult } from "../shared/public"

if (!Bun.argv.includes("--run-live")) throw Error("请显式启用 --run-live，此项访问公开来源。")
if (Bun.env.CHATBI_MODEL_URL) throw Error("此评测仅运行无模型检索。")
const base = "eval/public/"
const manifest = await Bun.file(`${base}frozen.sha256`).text()
for (const line of manifest.trim().split("\n")) {
  const [sha, path] = line.split("  ")
  assert.equal(Bun.SHA256.hash(await Bun.file(`../${path}`).arrayBuffer(), "hex"), sha)
}
const item = z.object({
  id: z.int(),
  q: z.string(),
  parent: z.int().optional(),
  source: z.string().optional(),
  indicator: z.string().optional(),
  entities: z.array(z.string()).optional(),
  recent: z.int().optional(),
  values: z.array(z.number()).optional(),
  count: z.int().optional(),
  stop: z.boolean().optional(),
  local: z.boolean().optional(),
})
const questions = (await Bun.file(`${base}questions.jsonl`).text())
  .trim()
  .split("\n")
  .map((line) => item.parse(JSON.parse(line)))
const correction = z
  .object({ id: z.int(), values: z.array(z.number()) })
  .parse(await Bun.file(`${base}source-review.json`).json())
const context = new Map<number, PublicResult>()
using db = new Database(":memory:")
const opts = { space: "live", db, signal: new AbortController().signal }
const results = []
for (const test of questions) {
  const start = performance.now()
  const prev = test.parent ? context.get(test.parent) : undefined
  const response =
    test.parent && !prev
      ? "父问题未通过"
      : await publicAnswer(test.q, prev, opts).catch((e: unknown) => (e instanceof Error ? e.message : "异常"))
  const error = typeof response === "string" ? response : undefined
  const data = typeof response === "object" ? response.publicData : undefined
  const plan = data?.query
  const expected = test.id === correction.id ? correction.values : test.values
  const values = data?.series.flatMap((s) => s.points.map((p) => p.value))
  const ok = test.local
    ? response === undefined
    : test.stop
      ? !!error && !/未通过|连接|超时|服务繁忙|返回 [45]|异常/.test(error)
      : !!(
          data &&
          plan &&
          data.sources.length &&
          values?.length &&
          (!test.source || test.source === plan.provider) &&
          (!test.indicator || test.indicator === plan.indicator) &&
          (!test.entities || test.entities.join() === plan.entities.join()) &&
          (!test.recent || test.recent === plan.recent) &&
          (!test.count || test.count === values.length) &&
          (!expected ||
            (expected.length === values.length && expected.every((v, i) => Math.abs(values[i] - v) < 1e-7)))
        )
  if (ok && data) context.set(test.id, data)
  const result = {
    id: test.id,
    ok,
    ms: Math.round(performance.now() - start),
    error,
    source: plan?.provider,
    indicator: plan?.indicator,
    entities: plan?.entities,
    recent: plan?.recent,
    count: values?.length,
    values: expected ? values : undefined,
  }
  results.push(result)
  console.error(result.id, ok ? "pass" : "FAIL", result.ms, error ?? plan?.provider ?? "-")
}
const passed = results.filter((r) => r.ok).length
console.log(JSON.stringify({ passed, total: results.length, results }, null, 2))
if (passed !== results.length) process.exitCode = 1
