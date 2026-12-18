import assert from "node:assert/strict"
import { z } from "zod"

// Never refresh a historical report as a side effect of the regression gate.
for (const suite of ["acceptance", "calendar", "matrix"]) {
  const manifest = await Bun.file(new URL(`eval/${suite}/frozen.sha256`, import.meta.url)).text()
  for (const line of manifest.trim().split("\n")) {
    const [expected, path] = line.split("  ")
    const bytes = await Bun.file(new URL(`../${path}`, import.meta.url)).arrayBuffer()
    assert.equal(Bun.SHA256.hash(bytes, "hex"), expected, `Frozen input changed: ${path}`)
  }
}
const count = z.int().nonnegative()
const misses = z.array(z.union([z.number(), z.string()]))
const details = z.object({
  results: z.array(z.object({ ok: z.boolean(), id: z.union([z.number(), z.string()]) })),
})
const suites = [
  ["evaluate", 116],
  ["business-eval", 56],
  ["independent-eval", 28],
  ["acceptance", 16],
  ["calendar-eval", 28],
  ["matrix-eval", 18],
] as const
let failures = 0
for (const [name, size] of suites) {
  const processInfo = Bun.spawnSync(
    [process.execPath, "--no-env-file", `${name}.ts`, "--offline", "--stdout-only"],
    {
      cwd: import.meta.dir,
      env: { PATH: process.env.PATH },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  assert.equal(processInfo.exitCode, 0, processInfo.stderr.toString())
  const data: unknown = JSON.parse(processInfo.stdout.toString())
  const result = scores(name, data)
  assert.equal(result.total, size, name)
  failures += result.wrong.length
  console.log(
    name,
    `${size - result.wrong.length}/${size}`,
    result.wrong.length ? `missed ${result.wrong.join(", ")}` : "",
  )
}
assert.equal(failures, 0, "Offline regression failed")

function scores(name: string, data: unknown) {
  if (name === "evaluate") {
    const report = z
      .object({
        results: z
          .array(z.object({ mode: z.literal("rules"), all: z.object({ total: count, missed: misses }) }))
          .length(1),
      })
      .parse(data)
    return { total: report.results[0].all.total, wrong: report.results[0].all.missed }
  }
  if (name === "business-eval") {
    const report = z
      .object({ mode: z.literal("rules"), modelCalls: z.literal(0), all: z.object({ total: count, misses }) })
      .parse(data)
    return { total: report.all.total, wrong: report.all.misses }
  }
  const report = details.parse(data)
  return { total: report.results.length, wrong: report.results.filter((r) => !r.ok).map((r) => r.id) }
}
