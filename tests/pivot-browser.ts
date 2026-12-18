import { chromium } from "playwright"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import type { Result } from "../shared/app"

const browser = await chromium.launch({ channel: "chrome" })
const server = spawn("bun", ["--no-env-file", "server/index.ts"], {
  cwd: new URL("../", import.meta.url),
  env: { PATH: process.env.PATH, PORT: "0", CHATBI_HOST: "127.0.0.1", CHATBI_DB: ":memory:" },
  stdio: ["ignore", "pipe", "inherit"],
})
const errors: string[] = []
try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const url = String(ready).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
  assert(url)
  for (const width of [1440, 375]) {
    const page = await browser.newPage({
      viewport: { width, height: width > 500 ? 1020 : 830 },
      locale: "zh-CN",
      reducedMotion: "reduce",
    })
    page.setDefaultTimeout(8000)
    page.on("pageerror", (err) => errors.push(err.message))
    await page.goto(url)
    await page.locator(".plot svg").waitFor()
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const sidebar = button("展开导航")
    if (await sidebar.isVisible()) await sidebar.click()
    await button("地区 × 渠道交叉分析").click()
    const matrix = page.locator(".exchange .matrix").last()
    const cell = matrix.getByRole("button", { name: /^华东 × 天猫 / })
    await cell.waitFor()
    assert.equal(await cell.innerText(), "512,016.90")
    assert.equal(await matrix.locator("tbody td button").count(), 35)
    assert.equal(await matrix.locator("tfoot td").last().innerText(), "5,261,240.60")
    assert.notEqual(await cell.evaluate((el) => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)")
    await page.screenshot({ path: `../artifacts/pivot-${width}.png` })
    const chart = page.getByLabel("选择图表")
    for (const kind of ["stacked", "grouped"]) {
      await chart.selectOption(kind)
      const canvas = page.locator(".exchange canvas").first()
      await canvas.waitFor()
      assert(await canvas.evaluate((el) => (el as HTMLCanvasElement).toDataURL().length > 5000))
      if (kind === "stacked") await page.screenshot({ path: `../artifacts/stacked-${width}.png` })
    }
    await chart.selectOption("matrix")
    await button("增幅").click()
    assert.match(await cell.innerText(), /%$/)
    await button("行占比").click()
    assert.equal(await matrix.locator("tbody tr").first().locator("td").last().innerText(), "100%")
    await button("列占比").click()
    assert.equal(await matrix.locator("tfoot td").first().innerText(), "100%")
    await button("增减额").click()
    assert.match(await cell.innerText(), /^[+-]/)
    await button("去年同期").click()
    assert.notEqual(await cell.innerText(), "512,016.90")
    await button("本期").click()
    await button("行列互换").click()
    const transpose = matrix.getByRole("button", { name: /^天猫 × 华东 / })
    assert.equal(await transpose.innerText(), "512,016.90")
    await transpose.click()
    await button("只看这个组合").waitFor()
    assert(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll(".exchange,main,.analysis-card,.matrix")].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
      ),
    )
    const downloading = page.waitForEvent("download")
    await button("导出 CSV").click()
    const csv = await Bun.file(await (await downloading).path()).text()
    assert.equal(csv.trim().split("\r\n").length, 36)
    assert(csv.includes('"华东","天猫","512016.9"'))
    if (width > 500) {
      await button("加入看板").click()
      await page.getByLabel("卡片名称").fill("渠道交叉")
      await page.getByLabel("保存方式").selectOption("live")
      await button("保存卡片").click()
      await page.getByRole("dialog").waitFor({ state: "hidden" })
    }
    const res = page.waitForResponse((r) => r.url().endsWith("/api/ask"))
    await button("只看这个组合").click()
    const entry: Result = await (await res).json()
    assert.equal(entry.item.answer.total, 512016.9)
    assert.equal(entry.item.answer.plan.filters.length, 2)
    assert.equal(entry.item.answer.plan.compare, "year")
    assert(!entry.item.answer.pivot)
    if (width > 500) {
      await page.getByRole("button", { name: /^分析看板/ }).click()
      const card = page.locator(".board .matrix")
      await card.getByRole("button", { name: /^华东 × 天猫 / }).click()
      const refresh = page.waitForResponse((r) => r.url().endsWith("/api/board/refresh"))
      await button("刷新").click()
      assert((await refresh).ok())
      await card.locator(".matrix-detail").waitFor({ state: "hidden" })
      assert.equal(await card.locator("tbody td button").count(), 35)
    }
    if (await sidebar.isVisible()) await sidebar.click()
    await button("新建对话").click()
    const field = page.getByLabel("问数输入框")
    await field.fill("今年按月分渠道统计销售额")
    await field.press("Enter")
    await page.locator(".exchange canvas").first().waitFor()
    assert.equal(await chart.inputValue(), "multiLine")
    await page.screenshot({ path: `../artifacts/pivot-trend-${width}.png` })
    await chart.selectOption("matrix")
    await matrix.locator("tbody tr").first().waitFor()
    assert.equal(await matrix.locator("tbody tr").count(), 11)
    const point = matrix.getByRole("button", { name: /^2026-06 × 天猫 / })
    await point.click()
    const drill = page.waitForResponse((r) => r.url().endsWith("/api/ask"))
    await button("只看这个组合").click()
    const june: Result = await (await drill).json()
    assert.equal(june.item.answer.plan.start, "2026-06-01")
    assert.equal(june.item.answer.plan.end, "2026-06-30")
    assert.equal(june.item.answer.total, 247467.26)
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log(
    "Pivot · 35 combinations, both periods, change, shares, transpose, drill, multi-series, CSV and live board · Chrome desktop/mobile",
  )
} finally {
  server.kill()
  await browser.close()
}
