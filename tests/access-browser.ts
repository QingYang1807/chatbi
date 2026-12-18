import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { access, readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright"
import type { Dataset, Result, Workspace } from "../shared/app"
import type { Session } from "../shared/session"

const root = new URL("../", import.meta.url)
await access(new URL("dist/index.html", root))
const browser = await chromium.launch({ channel: "chrome" })
const server = spawn("bun", ["--no-env-file", fileURLToPath(new URL("server/index.ts", root))], {
  cwd: root,
  env: {
    PATH: process.env.PATH,
    CHATBI_HOST: "127.0.0.1",
    CHATBI_DB: ":memory:",
    PORT: "0",
    CHATBI_BILLING_SANDBOX: "1",
  },
  stdio: ["ignore", "pipe", "inherit"],
})
const errors: string[] = []

try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const url = String(ready).match(/^ChatBI (http:\/\/127\.0\.0\.1:\d+\/)/)?.[1]
  assert(url)
  const owner = await client(url, 1280, 925)
  const viewer = await client(url, 390, 844)
  await owner.register("owner")
  await owner.call("spaces/create", { name: "受限查询演练" })
  const member = await viewer.register("viewer")
  await viewer.call("spaces/join", await owner.call("spaces/invite", { role: "editor" }))
  async function upload(name: string) {
    const csv = await readFile(new URL(`docs/prompts/fixtures/${name}.csv`, root), "utf8")
    const matrix = csv
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(","))
    return owner.call<Dataset>("import", { name, columns: matrix[0], rows: matrix.slice(1) })
  }
  const orders = await upload("订单")
  const customers = await upload("客户")
  const linked = await owner.call<Dataset>("link", {
    id: orders.id,
    version: orders.version,
    field: "c3",
    source: customers.id,
    key: "c1",
  })
  const question = "2026年销售额"
  const saved = await viewer.call<Result>("ask", { id: linked.id, version: linked.version, question })
  assert.equal(saved.item.answer.total, 450)
  const page = viewer.page
  const files: string[] = []
  page.on("download", (file) => files.push(file.suggestedFilename()))
  await page.goto(url)
  await page
    .locator(".insight")
    .filter({ hasText: /450\s*元/ })
    .waitFor()
  await owner.page.goto(url)
  await owner.page.locator("aside").getByRole("button", { name: "团队协作" }).click()
  const dialog = owner.page.getByRole("dialog")
  await dialog.getByRole("button", { name: "数据权限与邀请管理" }).click()
  await dialog.getByLabel("授权对象").selectOption(member.user.id)
  await dialog.getByLabel("仅允许此数据源").selectOption(linked.id)
  await dialog.getByLabel("行范围").selectOption("dim_2.c2")
  await dialog.getByLabel("仅允许完全匹配的值").fill("华南")
  await dialog.getByRole("checkbox", { name: /毛利润/ }).uncheck()
  await dialog.getByRole("button", { name: "应用数据范围" }).click()
  await dialog.getByText(/权限已生效/).waitFor()
  const csv = page.getByRole("button", { name: "导出 CSV" })
  // Export on a tab with the old answer must reload permissions before it can create a blob.
  await csv.click()
  await page.getByRole("heading", { name: "今天想了解什么？" }).waitFor()
  assert.deepEqual(files, [])
  const workspace = await viewer.call<Workspace>("workspace")
  assert.deepEqual(workspace.threads, [])
  assert.deepEqual(
    workspace.sources.map((s) => s.size),
    [2],
  )
  assert.equal((await page.request.get(`${url}api/thread?id=${saved.thread}`)).status(), 404)
  const input = page.getByLabel("问数输入框")
  await input.fill(question)
  await input.press("Enter")
  await page
    .locator(".insight")
    .filter({ hasText: /\b50\s*元/ })
    .waitFor()
  assert.doesNotMatch(await page.locator("main").innerText(), /450|毛利润|华东/)
  const download = page.waitForEvent("download")
  await csv.click()
  const content = await readFile(await (await download).path(), "utf8")
  assert.match(content, /"50"/)
  assert.doesNotMatch(content, /450|毛利润|华东/)
  assert.equal(files.length, 1)
  await page.screenshot({ path: fileURLToPath(new URL("artifacts/access-mobile.png", root)) })
  await dialog.getByRole("button", { name: "用量" }).click()
  await dialog.getByText("今日模型预算").waitFor()
  await dialog.getByText("仅限本地模型").waitFor()
  await dialog.getByText("2 / 100 次").waitFor()
  await dialog.locator('select[name="plan"]').selectOption("team")
  await dialog.getByRole("button", { name: "模拟套餐变更" }).click()
  await dialog.getByText("2 / 2000 次").waitFor()
  await owner.page.screenshot({ path: fileURLToPath(new URL("artifacts/pilot-desktop.png", root)) })
  assert.deepEqual(errors, [])
  console.log(
    "Scoped browser checks passed · 450 → 50, stale export blocked, filtered CSV, usage, model budget, local plan change",
  )
} finally {
  server.kill()
  await browser.close()
}

async function client(url: string, width: number, height: number) {
  const page = await browser.newPage({
    viewport: { width, height },
    locale: "zh-CN",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  })
  page.setDefaultTimeout(6000)
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("response", (response) => {
    if (response.status() >= 500) errors.push(response.url())
  })
  await page.route("**/*", (route) => {
    const target = route.request().url()
    if (target.startsWith(url) || target.startsWith("blob:")) return route.continue()
    errors.push("Unexpected external request")
    return route.abort()
  })
  async function call<T = unknown>(path: string, body?: unknown): Promise<T> {
    const target = `${url}api/${path}`
    const response = body ? await page.request.post(target, { data: body }) : await page.request.get(target)
    assert.equal(response.status(), 200, path)
    return response.json()
  }
  async function register(name: string) {
    await call("auth/session")
    return call<Session>("auth/register", {
      name,
      email: `${name}@example.test`,
      password: "local-fixture-password",
    })
  }
  return { page, call, register }
}
