import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { chromium } from "playwright"
import type { Dataset, Result } from "../shared/app"

// Live public-provider integration. Keep this separate from offline regressions.
const browser = await chromium.launch({ channel: "chrome" })
const model = Bun.argv.includes("--ollama")
const server = spawn("bun", ["--no-env-file", "server/index.ts"], {
  cwd: new URL("../", import.meta.url),
  env: {
    PATH: process.env.PATH,
    PORT: "0",
    CHATBI_HOST: "127.0.0.1",
    CHATBI_DB: ":memory:",
    CHATBI_MODEL_URL: "http://127.0.0.1:11434/v1",
    CHATBI_MODEL: "qwen3.5:9b",
    CHATBI_MODEL_LIMITS: JSON.stringify({
      dailyCalls: model ? 1 : 0,
      dailyCost: 0,
      allowRemote: false,
      context: 24000,
    }),
  },
  stdio: ["ignore", "pipe", "inherit"],
})
try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const url = String(ready).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
  assert(url)
  const page = await browser.newPage({
    viewport: { width: 1440, height: 980 },
    locale: "zh-CN",
    reducedMotion: "reduce",
  })
  page.setDefaultTimeout(9000)
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const latest = page.locator(".exchange").last()
  const action = (name: string) => latest.getByRole("button", { name, exact: true })
  const field = page.getByLabel("问数输入框")
  const sent = () => page.waitForResponse((r) => r.url().endsWith("/api/ask"), { timeout: 85000 })
  async function ask(question: string, click?: () => Promise<void>) {
    const pending = sent()
    if (click) await click()
    if (!click) {
      await field.fill(question)
      await field.press("Enter")
    }
    let response = await pending
    if (!response.ok()) {
      const error = (await response.json()).error
      if (!/连接公开数据源|超时/.test(error)) throw new Error(`${question} · ${error}`)
      console.warn(`${question} · ${error} 使用界面重试一次`)
      const retried = sent()
      await button("重试").click()
      response = await retried
    }
    if (!response.ok()) throw new Error(`${question} · ${(await response.json()).error}`)
    const result: Result = await response.json()
    assert.equal(result.item.question, question)
    await latest.getByRole("heading", { name: question, exact: true }).waitFor()
    console.log(question, result.item.answer.publicData?.query.indicator ?? result.item.answer.metric.id)
    return result.item.answer
  }
  async function snapshot(name: string, width: number) {
    await page.setViewportSize({ width, height: width === 320 ? 700 : width < 768 ? 850 : 980 })
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".viz canvas")].every(
        (c) => Math.abs(c.clientWidth - (c.closest(".viz")?.clientWidth ?? 0)) < 2,
      ),
    )
    await page.screenshot({ path: `../artifacts/public-${name}-${width}.png` })
    const spill = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          "main,.exchange,.analysis-card,.card-head,.plot-head,.composer,.assistant-modes,.composer-area,.public-details,.welcome,.public-policy",
        ),
      )
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    )
    assert.deepEqual(spill, [], `${name} ${width} ${JSON.stringify(spill)}`)
  }
  await page.goto(url)
  await page.locator(".plot svg").waitFor()
  await button("联网问数").click()
  await page.getByText("想查哪些公开数据？").waitFor()
  assert.equal(await page.getByText("找德国露营装备经销商名录").count(), 0)
  await snapshot("welcome", 390)
  await button("公开数据示例").click()
  await page.getByRole("dialog").waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  const rejected = sent()
  await field.fill("中国按季度GDP趋势")
  await field.press("Enter")
  assert(!(await rejected).ok())
  await page.getByRole("alert").waitFor()
  assert.equal(await field.inputValue(), "中国按季度GDP趋势")
  await snapshot("error", 320)
  await button("自动").click()
  const first = (await ask("中美近十年人均GDP对比")).publicData
  assert(first)
  assert.equal(first.query.indicator, "NY.GDP.PCAP.CD")
  assert.equal(first.query.recent, 10)
  assert.deepEqual(first.query.entities, ["CHN", "USA"])
  assert.equal(first.series.length, 2)
  assert(first.series.every((s) => s.points.length === 10))
  assert.equal(new URL(first.sources[0].url).host, "api.worldbank.org")
  await latest.locator(".viz canvas").first().waitFor()
  assert.equal(await page.locator(".exchange").count(), 1)
  for (const width of [320, 390, 768, 1024, 1280, 1920, 1440]) await snapshot("trend", width)
  await action("指数").click()
  await latest.getByText(/指数 = 当期值/).waitFor()
  await action("柱状图").click()
  assert.equal(await action("柱状图").getAttribute("aria-pressed"), "true")
  await snapshot("index", 1440)
  const png = page.waitForEvent("download")
  await action("保存图片").click()
  const downloaded = await png
  assert(Bun.file(await downloaded.path()).size > 5000)
  await downloaded.saveAs("../artifacts/public-export.png")
  await action("放大查看").click()
  await page.getByRole("dialog").locator("canvas").first().waitFor()
  await page.keyboard.press("Escape")
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  await action("数据明细").click()
  assert.equal(await latest.locator("tbody tr").count(), 10)
  assert.equal(
    await latest.locator("tbody tr").first().locator("td").nth(1).innerText(),
    String(first.series[0].points[0].value),
  )
  await snapshot("table", 390)
  const csv = page.waitForEvent("download")
  await action("导出 CSV").click()
  const contents = await Bun.file(await (await csv).path()).text()
  assert.equal(contents.trim().split("\r\n").length, 21)
  assert(contents.includes(first.sources[0].url))
  assert(contents.includes(String(first.series[0].points[0].value)))
  await action("数据来源").click()
  const link = latest.locator(".public-details a").first()
  assert.equal(await link.getAttribute("href"), first.sources[0].url)
  assert.equal(await link.getAttribute("referrerpolicy"), "no-referrer")
  await snapshot("evidence", 320)
  const next = (await ask("改看近5年")).publicData
  assert(next)
  assert.deepEqual(next.query.entities, first.query.entities)
  assert.deepEqual(next.series[0].points, first.series[0].points.slice(-5))
  await page.reload()
  await latest.locator(".viz canvas").first().waitFor()
  assert.equal(await page.locator(".public-answer").count(), 2)
  await action("保存为数据源").click()
  await page
    .getByRole("dialog")
    .getByText(/固定快照/)
    .waitFor()
  await snapshot("save", 390)
  const stored = page.waitForResponse((r) => r.url().endsWith("/api/public-save"))
  await button("保存并开始问数").click()
  const saved = await stored
  if (!saved.ok()) throw new Error((await saved.json()).error)
  const dataset: Dataset = await saved.json()
  assert.equal(dataset.counts[dataset.model.tables[0].id], 10)
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  assert.equal(await button("问数").getAttribute("aria-pressed"), "true")
  const grouped = await ask("按对象看观测均值")
  assert.equal(grouped.rows.length, 2)
  for (const s of next.series) {
    const avg = s.points.reduce((sum, p) => sum + p.value, 0) / s.points.length
    const group = grouped.rows.find((row) => row.label === s.label)
    assert(group && Math.abs(group.value - avg) < 0.00001)
  }
  await snapshot("saved", 1440)
  await action("加入看板").click()
  const pinned = page.waitForResponse((r) => r.url().endsWith("/api/board/pin"))
  await button("保存卡片").click()
  assert((await pinned).ok())
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  await page.locator(".past button").filter({ hasText: "中美近十年人均GDP对比" }).click()
  await latest.getByRole("heading", { name: "改看近5年" }).waitFor()
  await button("撤销").click()
  await latest.getByRole("heading", { name: "中美近十年人均GDP对比" }).waitFor()
  const refresh = (await ask("刷新数据", () => action("刷新数据").click())).publicData
  assert(refresh && !refresh.cached && refresh.fetchedAt > next.fetchedAt)
  assert.deepEqual(refresh.query, first.query)
  if (model) {
    const brief = await ask("深度解读这份结果", () => action("深度解读这份结果").click())
    assert(brief.narrative?.evidence?.length)
    assert.deepEqual(brief.narrative.evidence, refresh.insights)
    await latest.locator(".fact-ref").first().click()
    await latest.locator("details[open]").waitFor()
    await snapshot("insight", 390)
  }
  await button("问工作区").click()
  const local = await ask("今年华东天猫销售额")
  assert(!local.publicData)
  assert.equal(local.total, 512016.9)
  await page.setViewportSize({ width: 1440, height: 980 })
  await button("数据源").click()
  const access = page.getByRole("switch", { name: "允许空间联网问数" })
  await access.click()
  await page.locator('.public-policy button[aria-checked="false"]').waitFor()
  assert.equal(await page.locator(".source-online").count(), 0)
  await access.click()
  await page.locator('.public-policy button[aria-checked="true"]').waitFor()
  await snapshot("policy", 1440)
  await page.locator(".source-online").click()
  const value = (await ask("2023年苹果营收")).publicData
  assert(value)
  assert.equal(value.series[0].points[0].date, "2023")
  assert.equal(value.series[0].points[0].value, 3832.85)
  await latest.locator(".big-number").waitFor()
  await snapshot("single", 390)
  assert.deepEqual(errors, [])
  console.log(
    "Public sources · 7 widths, annual, index, evidence, PNG/CSV, follow-up, reload, save dataset, group means, board, refresh, workspace, switch, SEC",
  )
} finally {
  server.kill()
  await browser.close()
}
