import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { chromium } from "playwright"
import type { Result } from "../shared/app"

if (!Bun.argv.includes("--ollama")) throw Error("指定 --ollama 后才会调用本机 qwen3.5:9b。")
const browser = await chromium.launch({ channel: "chrome" })
const server = spawn("bun", ["--no-env-file", "server/index.ts"], {
  cwd: new URL("../", import.meta.url),
  env: {
    PATH: process.env.PATH,
    PORT: "0",
    CHATBI_HOST: "127.0.0.1",
    CHATBI_DB: ":memory:",
    CHATBI_MODEL_URL: "http://127.0.0.1:11434/v1",
    CHATBI_MODEL: "qwen3.5:9b",
    CHATBI_MODEL_LIMITS: '{"dailyCalls":2,"dailyCost":0,"allowRemote":false,"context":24000}',
  },
  stdio: ["ignore", "pipe", "inherit"],
})
try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const url = String(ready).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
  assert(url)
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, locale: "zh-CN" })
  page.setDefaultTimeout(10000)
  await page.goto(url)
  await page.locator(".plot svg").waitFor()
  await page.getByRole("button", { name: "新建对话", exact: true }).click()
  await page.getByLabel("问数输入框").fill("今年销售额同比量价分解")
  await page.getByRole("button", { name: "深度分析", exact: true }).click()
  const res = page.waitForResponse((r) => r.url().endsWith("/api/ask"), { timeout: 45000 })
  await page.getByLabel("问数输入框").press("Enter")
  const response = await res
  assert(response.ok())
  const result: Result = await response.json()
  const note = result.item.answer.narrative
  assert(note?.findings && note.evidence)
  const findings = note.findings
  const facts = note.evidence
  assert(
    findings.some((item) => item.action),
    "模型未提供通过引用检查的验证方法",
  )
  assert.equal(note.kind, "insight")
  const section = page.locator(".analysis-text").last()
  await section.getByText("验证方法", { exact: true }).first().waitFor()
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 940 })
    assert.equal(await section.locator(".finding").count(), findings.length)
    for (const item of findings) {
      const value = facts[item.fact - 1]
      assert(value)
      const button = section.getByRole("button", { name: `核对依据 F${item.fact}`, exact: true })
      await button.click()
      const row = section.locator(`[data-fact="${item.fact}"]`)
      assert.equal(await row.innerText(), `[F${item.fact}] ${value}`)
      assert(await row.evaluate((el) => document.activeElement === el))
      assert(await section.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await section.locator("summary").click()
    }
    await page.setViewportSize({ width, height: 1460 })
    await section.evaluate((el) => el.scrollIntoView({ block: "center" }))
    await section.screenshot({ path: `../artifacts/brief-${width}.png` })
  }
  const downloaded = page.waitForEvent("download")
  await section.getByRole("button", { name: "导出" }).click()
  const file = await downloaded
  const markdown = await Bun.file(await file.path()).text()
  assert(markdown.includes(note.markdown))
  assert(markdown.includes("[F1]"))
  assert(markdown.includes("验证方法"))
  assert(markdown.includes("不能跨维度加总"))
  console.log("Ollama · desktop/mobile references, focus, Markdown ·", findings.length, "facts")
} finally {
  server.kill()
  await browser.close()
}
