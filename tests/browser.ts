import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { access, readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { strToU8, zipSync } from "fflate"
import { chromium, type Locator, type Page } from "playwright"

const root = new URL("../", import.meta.url)
await access(new URL("dist/index.html", root))
const browser = await chromium.launch({ channel: "chrome" })
const errors: string[] = []
// An OS-assigned port, no dotenv or inherited model settings, and an isolated in-memory database.
const server = spawn("bun", ["--no-env-file", "server/index.ts"], {
  cwd: root,
  env: { PATH: process.env.PATH, CHATBI_HOST: "127.0.0.1", CHATBI_DB: ":memory:", PORT: "0" },
  stdio: ["ignore", "pipe", "inherit"],
})

try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  const url = String(ready).match(/^ChatBI (http:\/\/127\.0\.0\.1:\d+\/)/)?.[1]
  assert(url, "Expected the isolated ChatBI server to report its local address")
  const desktop = await openApp(url, 1440, 960)
  await roundTrip(desktop)
  await conversation(desktop)
  await reports(desktop)
  await analytics(desktop)
  await publishModel(desktop)
  const mobile = await openApp(url, 390, 844)
  await click(mobile, "展开导航")
  await mobile.keyboard.press("Tab")
  assert.equal(await mobile.locator("aside :focus").count(), 1)
  await mobile.keyboard.press("Escape")
  await mobile.locator("aside").waitFor({ state: "hidden" })
  await navigate(mobile, "新建对话")
  const query = await ask(mobile, "今年各渠道销售额占比")
  await click(query, "数据明细")
  assert.equal(await query.locator("tbody tr").count(), 5)
  await click(query, "图表")
  await capture(mobile, "mobile-share")
  await navigate(mobile, "新建对话")
  await ask(mobile, "今年华东天猫销售额")
  await ask(mobile, "改成毛利润")
  await click(mobile, "移除渠道")
  await mobile.getByRole("heading", { name: "去掉渠道限制" }).waitFor()
  await click(mobile, "撤销")
  await mobile.getByRole("heading", { name: "去掉渠道限制" }).waitFor({ state: "hidden" })
  await capture(mobile, "mobile-undo")
  await team(desktop, mobile)
  assert.deepEqual(errors, [])
  console.log(
    "Browser checks passed · CSV, XLSX, Ossie, follow-up, export, history, board, membership, desktop and mobile",
  )
} finally {
  server.kill()
  await browser.close()
}

async function openApp(url: string, width: number, height: number) {
  const page = await browser.newPage({
    viewport: { width, height },
    locale: "zh-CN",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  })
  page.setDefaultTimeout(8000)
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("response", (res) => {
    if (res.status() >= 500) errors.push(`${res.status()} ${res.url()}`)
  })
  await page.route("**/*", (route) => {
    const target = route.request().url()
    if (target.startsWith(url) || target.startsWith("blob:")) return route.continue()
    errors.push("Unexpected external request")
    return route.abort()
  })
  await page.goto(url)
  await page.locator(".exchange .plot svg").waitFor()
  await capture(page, `home-${width}`)
  return page
}

async function capture(page: Page, label: string) {
  // Wait until ResizeObserver has fitted the SVG to this viewport.
  await page.waitForFunction(() =>
    [...document.querySelectorAll<SVGSVGElement>(".plot svg")].every(
      (svg) => Math.abs(svg.viewBox.baseVal.width - svg.clientWidth) < 1,
    ),
  )
  const overflow = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll("main,dialog[open]")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.tagName),
  )
  await page.screenshot({ path: fileURLToPath(new URL(`artifacts/${label}.png`, root)), animations: "disabled" })
  assert.deepEqual(overflow, [], `Unexpected horizontal scroll at ${label}`)
}

function click(parent: Locator | Page, name: string) {
  return parent.getByRole("button", { name, exact: true }).click()
}

async function navigate(page: Page, name: string | RegExp) {
  const menu = page.getByRole("button", { name: "展开导航" })
  if (await menu.isVisible()) await menu.click()
  await page.locator("aside").getByRole("button", { name, exact: true }).click()
}

async function ask(page: Page, question: string) {
  const input = page.getByLabel("问数输入框")
  await input.fill(question)
  await input.press("Enter")
  const answer = page
    .locator(".exchange")
    .filter({ has: page.getByRole("heading", { name: question, exact: true }) })
  await answer.locator(".analysis-card").waitFor()
  return answer
}

async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await click(page, "导入数据")
  const dialog = page.getByRole("dialog", { name: "导入数据" })
  await dialog.getByLabel("选择文件").setInputFiles({ name, mimeType, buffer })
  await dialog.getByRole("table").waitFor()
  await click(dialog, "确认导入")
  await dialog.waitFor({ state: "hidden" })
  await page.getByRole("heading", { name: "今天想了解什么？" }).waitFor()
  assert.equal(await page.locator("header .dataset span").textContent(), name.split(".")[0])
}

async function analytics(page: Page) {
  await navigate(page, "新建对话")
  const input = page.getByLabel("问数输入框")
  await input.fill("预测明年销售额")
  await input.press("Enter")
  await page.getByRole("alert").waitFor()
  assert.equal(await input.inputValue(), "预测明年销售额")
  await click(page, "清除提示")
  const csv = Buffer.from(
    "凭证编号,交易日期,收款渠道,入账金额\n001,2026-03-30,线上,40\n002,2026-04-01,线上,18.25\n003,2026-04-02,柜台,31.75\n004,2026-04-02,线上,10",
  )
  await upload(page, "日结单.csv", "text/csv", csv)
  const grouped = await ask(page, "2026年4月按收款渠道统计入账金额")
  assert.match(await grouped.locator(".insight").innerText(), /60\s*元/)
  await click(grouped, "数据明细")
  assert.deepEqual(await grouped.locator("tbody tr td:nth-child(2)").allTextContents(), ["31.75", "28.25"])
  const download = page.waitForEvent("download")
  await click(grouped, "导出 CSV")
  const file = await download
  assert.match(file.suggestedFilename(), /\.csv$/i)
  assert.equal(
    (await readFile(await file.path(), "utf8")).trim(),
    '"收款渠道","入账金额（元）"\r\n"柜台","31.75"\r\n"线上","28.25"',
  )
  await click(grouped, "图表")
  await click(grouped, "加入看板")
  await page.getByLabel("卡片名称").fill("四月渠道入账")
  await click(page, "保存卡片")
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  const follow = await ask(page, "只看线上")
  assert.match(await follow.locator(".insight").innerText(), /28\.25\s*元/)
  await click(follow, "查询依据")
  assert.match(await follow.locator(".sql-params").innerText(), /线上/)
  assert.doesNotMatch(await follow.locator("pre").innerText(), /线上/)
  await page.reload()
  await page.getByRole("heading", { name: "只看线上" }).waitFor()
  assert.equal(await page.locator(".exchange").count(), 2)
  await navigate(page, /^分析看板/)
  const saved = page.getByRole("article").filter({ hasText: "四月渠道入账" })
  await saved.getByRole("heading", { name: /60\s*元/ }).waitFor()
  await capture(page, "board")
  await click(saved, "查看依据与追问")
  await page.getByRole("heading", { name: "2026年4月按收款渠道统计入账金额" }).waitFor()
  await upload(
    page,
    "物流账单.xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    workbook(),
  )
  const xlsx = await ask(page, "运费合计")
  assert.match(await xlsx.locator(".big-number").innerText(), /42\.5/)
  await capture(page, "xlsx-result")
}

async function publishModel(page: Page) {
  await navigate(page, "业务本体")
  await click(page, "Apache Ossie")
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: /model\.yaml/ }).click()
  const file = await download
  assert.equal(file.suggestedFilename(), "model.yaml")
  const model = await readFile(await file.path(), "utf8")
  assert.match(model, /SUM\(data\.c1\)/)
  await page.getByLabel("语义模型 YAML").fill("name: invalid")
  await click(page, "验证模型")
  await page.getByRole("alert").waitFor()
  await page.getByLabel("导入 YAML / JSON").setInputFiles({
    name: "model.yaml",
    mimeType: "application/yaml",
    buffer: Buffer.from(model.replace("SUM(data.c1)", "AVG(data.c1)")),
  })
  await page.getByRole("alert").waitFor({ state: "hidden" })
  await click(page, "验证模型")
  await click(page, "确认发布 v2")
  await page.getByRole("button", { name: "重新载入 v2" }).waitFor()
  await navigate(page, "智能问数")
  const result = await ask(page, "运费")
  assert.match(await result.locator(".big-number").innerText(), /21\.25/)
  await click(result, "查询依据")
  assert.match(await result.locator("pre").innerText(), /AVG\(/i)
}

async function register(page: Page, name: string) {
  await navigate(page, /登录.*注册/)
  const dialog = page.getByRole("dialog", { name: "工作空间" })
  await dialog.getByLabel(/昵称/).fill(name)
  await dialog.getByLabel("邮箱").fill(`${name}@example.test`)
  await dialog.getByLabel("密码").fill("test-password-456")
  await capture(page, `register-${name}`)
  await click(dialog, "注册并保留数据")
  await page.locator("aside .account").filter({ hasText: name }).waitFor({ state: "attached" })
}

async function team(owner: Page, viewer: Page) {
  await register(owner, "owner")
  await register(viewer, "viewer")
  await navigate(owner, "团队协作")
  await owner.getByLabel("新建团队").fill("门店小组")
  await click(owner, "创建团队空间")
  await owner.locator("aside .account").filter({ hasText: "门店小组" }).waitFor()
  await navigate(owner, "团队协作")
  await click(owner, "生成邀请码")
  const code = await owner.getByLabel("查看者邀请码").inputValue()
  await navigate(viewer, "团队协作")
  await viewer.getByLabel("加入团队").fill(code)
  await click(viewer, "加入团队空间")
  await viewer.locator("aside .account").filter({ hasText: "门店小组" }).waitFor({ state: "attached" })
  await viewer.locator(".exchange .plot svg").waitFor()
  assert.equal(await viewer.locator(".pin,.upload").count(), 0)
  await navigate(viewer, "团队协作")
  const dialog = viewer.getByRole("dialog")
  await dialog.getByText(/^owner/).waitFor()
  await capture(viewer, "mobile-members")
  await click(dialog, "审计记录")
  await dialog.getByText("仅空间所有者可以查看审计记录。").waitFor()
  await click(owner, "刷新列表")
  await click(owner, "移除viewer")
  await click(owner, "确认移除")
  await owner
    .getByRole("dialog")
    .getByText(/^viewer/)
    .waitFor({ state: "hidden" })
  await viewer.reload()
  await viewer.locator("aside .account").filter({ hasText: "个人空间" }).waitFor({ state: "attached" })
}

// A minimal OOXML file with inline Unicode headers and numeric cells, parsed through the actual upload control.
function workbook() {
  const sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  const rels = "http://schemas.openxmlformats.org/package/2006/relationships"
  const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml"
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/>
    </Types>`),
      "_rels/.rels": strToU8(`<Relationships xmlns="${rels}">
      <Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`),
      "xl/workbook.xml": strToU8(`<workbook xmlns="${sheet}" xmlns:r="${office}">
      <sheets><sheet name="物流" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`),
      "xl/_rels/workbook.xml.rels": strToU8(`<Relationships xmlns="${rels}">
      <Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/>
    </Relationships>`),
      "xl/worksheets/sheet1.xml": strToU8(`<worksheet xmlns="${sheet}"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>运费</t></is></c></row>
      <row r="2"><c r="A2"><v>12.5</v></c></row>
      <row r="3"><c r="A3"><v>30</v></c></row>
    </sheetData></worksheet>`),
    }),
  )
}

async function roundTrip(page: Page) {
  for (const q of ["今年华东天猫销售额", "今年哪个地区销售额最低"]) {
    const first = page.waitForResponse((res) => res.url().endsWith("/api/ask"))
    await ask(page, q)
    await click(page, "查询条件")
    const next = page.waitForResponse((res) => res.url().endsWith("/api/ask"))
    await click(page, "运行查询")
    const original = (await (await first).json()).item.answer
    const repeated = (await (await next).json()).item.answer
    assert.deepEqual(repeated.plan, original.plan)
    assert.deepEqual(repeated.rows, original.rows)
    assert.equal(repeated.total, original.total)
  }
  const monthly = await ask(page, "近24个月销售额趋势")
  const labels = await monthly.locator(".plot text").allTextContents()
  assert(labels.some((label) => label === "24.12") && labels.some((label) => label === "25.12"))
}

async function conversation(page: Page) {
  await navigate(page, "新建对话")
  const input = page.getByLabel("问数输入框")
  await input.fill("生意怎么样")
  await input.press("Enter")
  await page.getByRole("alert").getByRole("button", { name: "销售额", exact: true }).waitFor()
  await click(page, "清除提示")
  const steps = ["今年华东天猫销售额", "按月看", "只看京东", "去掉地区限制", "改成毛利润", "去掉渠道限制"]
  for (const q of steps) {
    const response = page.waitForResponse((res) => res.url().endsWith("/api/ask"))
    const section = await ask(page, q)
    const result = (await (await response).json()).item.answer
    if (q === steps[0]) assert.equal(result.total, 512016.9)
    if (q === steps[2])
      assert.deepEqual(result.plan.filters.map((f: { value: string }) => f.value).sort(), ["京东", "华东"].sort())
    if (q === steps[4])
      assert.deepEqual(
        result.plan.filters.map((f: { value: string }) => f.value),
        ["京东"],
      )
    if (q === steps[5]) {
      assert.equal(result.plan.filters.length, 0)
      assert.equal(result.plan.grain, "month")
      await click(section, "查询依据")
    }
  }
  await input.fill("保留的草稿")
  await page.reload()
  await page.getByRole("heading", { name: steps[5] }).waitFor()
  assert.equal(await input.inputValue(), "保留的草稿")
  await input.fill("撤销")
  await input.press("Enter")
  await page.getByRole("heading", { name: steps[5] }).waitFor({ state: "hidden" })
  assert.equal(await page.locator(".exchange").count(), 5)
  await click(page.locator(".exchange").nth(1), "编辑问题")
  await ask(page, "按周看")
  assert.equal(await page.locator(".exchange").count(), 2)
  await click(page, "对话分支")
  const dialog = page.getByRole("dialog")
  await capture(page, "branches")
  await dialog.getByRole("button", { name: /去掉渠道限制/ }).click()
  await page.getByRole("heading", { name: steps[5] }).waitFor()
  assert.equal(await page.locator(".exchange").count(), 6)
  await capture(page, "context-restored")
  await navigate(page, "品类增长贡献")
  const result = page.locator(".exchange").last()
  await result.getByText(/合计已核对/).waitFor()
  await capture(page, "contribution")
  await result.getByRole("button", { name: "看趋势" }).first().click()
  await page.locator(".exchange").nth(1).waitFor()
  await navigate(page, "经营概览")
  await page.getByRole("heading", { name: "联合分析" }).waitFor()
  assert.match(await page.locator(".exchange table").innerText(), /31.42/)
  await click(page, "查看毛利率")
  assert.match(await page.locator(".exchange .plot-title h3").innerText(), /毛利率/)
  await capture(page, "overview")
  await click(page, "查看销售额")
  await page.getByRole("button", { name: /探索2026-11/ }).click()
  await capture(page, "drill")
  const next = page.waitForResponse((res) => res.url().endsWith("/api/ask"))
  await click(page, "按渠道看贡献")
  const drill = (await (await next).json()).item.answer
  assert.equal(drill.plan.start, "2026-11-01")
  assert.equal(drill.plan.end, "2026-11-30")
  assert.equal(drill.contribution.difference, 0)
  assert.equal(drill.total, 667839.04)
  await page
    .locator(".exchange")
    .nth(1)
    .getByText(/合计已核对/)
    .waitFor()
}
async function reports(page: Page) {
  await navigate(page, "销售额趋势与同比分析")
  await page.locator(".exchange .plot svg").waitFor()
  await click(page, "加入看板")
  await page.getByLabel("卡片名称").fill("销售趋势周报")
  await page.getByLabel("保存方式").selectOption("live")
  await click(page, "保存卡片")
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  await navigate(page, /^分析看板/)
  await click(page, "刷新")
  await click(page, "订阅")
  await click(page, "保存订阅")
  await page.getByRole("dialog").waitFor({ state: "hidden" })
  await capture(page, "subscribed")
  await click(page, "试跑")
  await page.getByText("查看报告", { exact: true }).waitFor()
  await capture(page, "inbox")
  await click(page, "查看报告")
  await page.locator(".exchange .plot svg").waitFor()
}
