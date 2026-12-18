import { chromium } from "playwright"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
const root = new URL("../", import.meta.url)
const browser = await chromium.launch({ channel: "chrome" })
const local = process.env.CHATBI_EVAL_OLLAMA === "1"
const server = spawn("bun", ["--no-env-file", "server/index.ts"], {
  cwd: root,
  env: {
    PATH: process.env.PATH,
    PORT: "0",
    CHATBI_HOST: "127.0.0.1",
    CHATBI_DB: ":memory:",
    CHATBI_MODEL_URL: "http://127.0.0.1:11434/v1",
    CHATBI_MODEL: "qwen3.5:9b",
    CHATBI_MODEL_LIMITS: '{"dailyCalls":15,"dailyCost":0,"allowRemote":false,"context":24000}',
  },
  stdio: ["ignore", "pipe", "inherit"],
})
const errors: string[] = []
try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const url = String(ready).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
  assert(url)
  const cases = [
    ["今年销售额同比量价分解", "bridge"],
    ["今年各地区销售额同比增长率排名", "rank"],
    ["今年各渠道销售额占比", "pie", "bar", "tree", "pareto", "horizontal"],
    ["今年按月销售额、毛利润同比", "combo", "scatter", "area", "heat", "paired", "cumulative", "line"],
    ["今年各地区销售额同比", "bar", "slope"],
    ["今年销售额", "number"],
    ["毛利率怎么算", "explanation"],
  ]
  for (const width of [1440, 375]) {
    const page = await browser.newPage({
      viewport: { width, height: width > 500 ? 980 : 840 },
      locale: "zh-CN",
      reducedMotion: "reduce",
    })
    page.on("pageerror", (e) => {
      console.log(e.message)
      errors.push(e.message)
    })
    page.setDefaultTimeout(9000)
    await page.goto(url)
    await page.locator(".plot svg").waitFor()
    async function fresh(q: string) {
      const sidebar = page.getByRole("button", { name: "展开导航", exact: true })
      if (await sidebar.isVisible()) await sidebar.click()
      await page.getByRole("button", { name: "新建对话", exact: true }).click()
      await page.getByLabel("问数输入框").fill(q)
    }
    for (const [q, ...styles] of cases) {
      await fresh(q)
      await page.getByRole("button", { name: "问数", exact: true }).click()
      const res = page.waitForResponse((r) => r.url().endsWith("/api/ask"))
      await page.getByLabel("问数输入框").press("Enter")
      const response = await res
      if (!response.ok()) throw new Error(`${q} ${(await response.json()).error}`)
      const entry = page.locator(".exchange").last()
      await entry.waitFor()
      for (const [i, k] of styles.entries()) {
        const pick = entry.getByLabel("选择图表")
        if (i > 0) await pick.selectOption(k)
        if (await pick.count()) assert.equal(await pick.inputValue(), k, `${q} ${k}`)
        if (k === "explanation") {
          await entry.locator(".semantic-proof").waitFor()
          assert.equal(await entry.locator(".analysis-card").count(), 0)
        } else if (!["bar", "pie", "line", "number"].includes(k)) {
          await entry.locator("canvas").first().waitFor()
          assert(
            await entry
              .locator("canvas")
              .first()
              .evaluate((el) => (el as HTMLCanvasElement).toDataURL().length > 5000),
          )
          if (k === "bridge" || k === "combo") {
            const png = page.waitForEvent("download")
            await entry.getByText("保存图片").click()
            const file = await png
            assert((await Bun.file(await file.path()).arrayBuffer()).byteLength > 1000)
          }
        }
        const spill = await page.evaluate(
          () =>
            document.documentElement.scrollWidth > innerWidth + 1 ||
            Array.from(document.querySelectorAll("main,.exchange,.composer-area")).some(
              (e) => e.scrollWidth > e.clientWidth + 2,
            ),
        )
        assert(!spill, `${k} horizontal overflow ${width}`)
        if (["bridge", "combo", "rank", "explanation", "tree", "heat"].includes(k))
          await page.screenshot({ path: `../artifacts/chart-${k}-${width}.png` })
      }
    }
    if (local && width === 1440) {
      await fresh("请解释什么是边际成本")
      await page.getByRole("button", { name: "通用问答", exact: true }).click()
      await page.getByLabel("问数输入框").press("Enter")
      await page.locator(".analysis-text").waitFor({ timeout: 42000 })
      await fresh("今年销售额同比量价分解")
      await page.getByRole("button", { name: "深度分析", exact: true }).click()
      const res = page.waitForResponse((r) => r.url().endsWith("/api/ask"), { timeout: 45000 })
      await page.getByLabel("问数输入框").press("Enter")
      const result = await (await res).json()
      assert.equal(result.item?.answer.cuts?.length, 3, result.error)
      await page.locator(".analysis-text details").waitFor()
      await page.screenshot({ path: "../artifacts/insight.png" })
      await page.locator(".breakdown").screenshot({ path: "../artifacts/insight-cuts.png" })
    }
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log("16 views and ontology · desktop/mobile · PNG export", local ? "· Ollama Q&A and deep analysis" : "")
} finally {
  server.kill()
  await browser.close()
}
