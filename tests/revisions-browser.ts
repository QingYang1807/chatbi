import assert from "node:assert/strict"
import { once } from "node:events"
import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { chromium, type Page } from "playwright"

const root = new URL("../", import.meta.url)
const browser = await chromium.launch({ channel: "chrome" })
const server = spawn("bun", ["--no-env-file", fileURLToPath(new URL("server/index.ts", root))], {
  cwd: process.env.CHATBI_TEST_SITE ?? root,
  env: { PATH: process.env.PATH, CHATBI_HOST: "127.0.0.1", CHATBI_DB: ":memory:", PORT: "0" },
  stdio: ["ignore", "pipe", "inherit"],
})
const errors: string[] = []
async function exercise(page: Page, width: number, base: string) {
  page.setDefaultTimeout(5000)
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`)
  })
  await page.route("**/*", (route) =>
    route.request().url().startsWith(base) || route.request().url().startsWith("blob:")
      ? route.continue()
      : route.abort(),
  )
  await page.goto(base)
  await page.getByRole("button", { name: "导入数据", exact: true }).waitFor()
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click()
  async function navigate(name: string) {
    if (width < 700) await click("展开导航")
    await page.locator("aside").getByRole("button", { name, exact: true }).click()
  }
  async function capture(name: string) {
    await page.screenshot({ path: fileURLToPath(new URL(`artifacts/revisions-${name}-${width}.png`, root)) })
    const overflow = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll("main,dialog[open],.modal-core")]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.tagName),
    )
    assert.deepEqual(overflow, [])
  }
  async function select(csv: string) {
    await page
      .getByLabel("选择文件")
      .setInputFiles({ name: "物流.csv", mimeType: "text/csv", buffer: Buffer.from(csv) })
  }
  await navigate("业务本体")
  await click("本体推理")
  await page.getByText("orders.customer_id = customers.id", { exact: true }).waitFor()
  await capture("reasoning")
  await click("地区能唯一确定城市吗？")
  await page.getByText("冲突 7 个", { exact: true }).waitFor()
  await page.getByText("查看反例", { exact: false }).click()
  await page.getByText("customers.region → customers.city", { exact: true }).waitFor()
  assert.equal(await page.locator(".proof-witness .proof-top").count(), 3)
  await capture("dependency")
  await page.getByLabel("终点实体").selectOption("products")
  await click("验证路径")
  await page.getByText("orders.product_id = products.id", { exact: true }).waitFor()
  await page.getByLabel("检查方式").selectOption("field")
  await page.getByLabel("已知字段").selectOption("customers.city")
  await page.getByLabel("待验证字段").selectOption("customers.region")
  await click("检查依赖")
  await page.getByText("冲突 0 个", { exact: true }).waitFor()
  await page.getByLabel("检查粒度").selectOption("orders")
  await click("添加层级")
  await page.getByLabel("第 1 级").selectOption("orders.customer_id")
  await page.getByLabel("第 2 级").selectOption("customers.city")
  await page.getByLabel("第 3 级").selectOption("customers.region")
  await click("检查层级")
  await page.getByText("首尾复核", { exact: true }).waitFor()
  assert.equal(await page.getByText("配对 13,035 行", { exact: true }).count(), 3)
  assert.equal(await page.getByText("唯一对应", { exact: true }).count(), 3)
  await capture("hierarchy")
  await click("移除末级")
  await page.getByRole("button", { name: "检查依赖" }).waitFor()
  await navigate("数据源")
  const dirty = "编号,日期,运费\n001,2026-02-01,12.5\n002,2026-02-31,30"
  if (width >= 700) {
    await page.evaluate((csv) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([csv], "物流.csv", { type: "text/csv" }))
      document.body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }))
    }, dirty)
  } else {
    await click("导入数据")
    await select(dirty)
  }
  await page.getByText(/请修正异常后/).waitFor()
  assert(await page.getByRole("button", { name: "确认导入" }).isDisabled())
  await page.getByLabel(/日期无效/).fill("2026-02-28")
  await page.getByLabel(/日期无效/).blur()
  await click("确认导入")
  await navigate("数据源")
  await click("更新文件")
  await select("编号,日期,运费\n003,2026-03-01,5")
  await click("预览更新")
  await page.getByText("47.5元").waitFor()
  await capture("update")
  await click("确认发布 v2")
  await page.getByText("物流 · v2", { exact: true }).waitFor()
  await click("版本记录")
  await click("预览恢复")
  await page.getByText("42.5元").waitFor()
  await click("确认发布 v3")
  await page.getByText("物流 · v3", { exact: true }).waitFor()
  await capture("source")
  await navigate("业务本体")
  await click("Apache Ossie")
  const files = []
  for (const file of ["model", "ontology", "mapping"]) {
    const downloaded = page.waitForEvent("download")
    await page.getByRole("button", { name: new RegExp(`${file}\\.yaml`) }).click()
    const result = await downloaded
    const yaml = await readFile(await result.path(), "utf-8")
    files.push({
      name: result.suggestedFilename(),
      mimeType: "application/yaml",
      buffer: Buffer.from(yaml.replace("SUM(data.c3)", "AVG(data.c3)")),
    })
  }
  await page.getByLabel("导入 YAML / JSON").setInputFiles(files)
  await page.getByText(/已载入三份/).waitFor()
  await click("验证模型")
  await page.getByText("21.25元").waitFor()
  await click("确认发布 v4")
  await page.getByRole("button", { name: "重新载入 v4" }).waitFor()
  await click("指标口径")
  await click("编辑运费")
  await page.getByLabel("汇总方式").selectOption("sum")
  await click("预览指标")
  await page.getByText("42.5元").waitFor()
  await click("确认发布 v5")
  await click("版本记录")
  await page.getByText("v5 · 指标口径", { exact: false }).waitFor()
  await capture("history")
}
try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(10000) })
  const base = String(ready).match(/^ChatBI (http:\/\/127\.0\.0\.1:\d+\/)/)?.[1]
  assert(base)
  for (const width of [1360, 375]) {
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      locale: "zh-CN",
      reducedMotion: "reduce",
    })
    try {
      await exercise(page, width, base)
    } catch (error) {
      await page.screenshot({ path: fileURLToPath(new URL("artifacts/revisions-failure.png", root)) })
      console.error(errors)
      throw error
    }
  }
  assert.deepEqual(errors, [])
  console.log("文件校正、快照更新、恢复、Ossie 三文件导入、指标编辑、历史 · 桌面及手机通过")
} finally {
  server.kill()
  await browser.close()
}
