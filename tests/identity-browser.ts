import assert from "node:assert/strict"
import { once } from "node:events"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright"
import { localIssuer } from "./local-issuer"
import type { Session } from "../shared/session"

const root = new URL("../", import.meta.url)
const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
const origin = probe.url.origin
const port = String(probe.port)
await probe.stop(true)
const issuer = localIssuer(origin)
const browser = await chromium.launch({ channel: "chrome" })
const server = spawn("bun", ["--no-env-file", fileURLToPath(new URL("server/index.ts", root))], {
  cwd: root,
  env: {
    PATH: process.env.PATH,
    PORT: port,
    CHATBI_DB: ":memory:",
    CHATBI_HOST: "127.0.0.1",
    CHATBI_AUTH_MODE: "oidc_only",
    CHATBI_ORIGIN: origin,
    QINGYANG_LOCAL_HTTP: "1",
    QINGYANG_OIDC_ISSUER: issuer.issuer,
    QINGYANG_OIDC_CLIENT_ID: "qingyang-chatbi-test",
    QINGYANG_OIDC_CLIENT_SECRET: "test-only-identity-value",
    QINGYANG_OIDC_SUBJECT: "browser",
    // No model requests are made. Only owner policy and provider availability are exercised.
    CHATBI_MODEL_URL: "https://models.example.test/v1",
    CHATBI_MODEL: "fixture",
    CHATBI_MODEL_MAX_PER_MILLION: "1",
    CHATBI_MODEL_LIMITS: JSON.stringify({ allowRemote: true, context: 4096, dailyCost: 1, dailyCalls: 4 }),
  },
  stdio: ["ignore", "pipe", "inherit"],
})
try {
  const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) })
  assert(String(ready).includes(origin))
  const page = await browser.newPage({ locale: "zh-CN", serviceWorkers: "block" })
  page.setDefaultTimeout(8000)
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.name))
  await page.route("**/*", (route) => {
    const target = new URL(route.request().url())
    if (target.origin === origin || target.origin === issuer.server.url.origin) return route.continue()
    errors.push("Unexpected external request")
    return route.abort()
  })
  const profile = () => page.request.get(`${origin}/api/auth/session`)
  assert.equal((await profile()).status(), 401)
  assert.equal((await page.request.get(`${origin}/index.html`, { maxRedirects: 0 })).status(), 302)
  await page.goto(`${origin}/`)
  const account = page.locator("aside .account").filter({ hasText: "已登录成员" })
  await account.click()
  await page.getByText("清扬统一身份认证").waitFor()
  assert.equal(await page.locator('input[type="password"]').count(), 0)
  const first: Session = await (await profile()).json()
  assert.equal(first.provider, "qingyang")
  await page.getByRole("button", { name: "退出 ChatBI" }).click()
  await page.waitForURL(`${origin}/auth/logged-out`)
  assert.equal((await profile()).status(), 401)
  await page.getByRole("link", { name: "使用清扬账号登录" }).click()
  await account.click()
  const second: Session = await (await profile()).json()
  assert.equal(second.user.id, first.user.id)
  assert.equal(second.space.id, first.space.id)
  for (const enabled of [true, false]) {
    await page.getByRole("button", { name: "用量", exact: true }).click()
    const toggle = page.getByRole("switch", { name: "允许空间使用远端模型" })
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute("aria-checked"), String(enabled))
    const refresh = page.waitForEvent("domcontentloaded")
    await toggle.click()
    await refresh
    await account.click()
    const usage = await (await page.request.get(`${origin}/api/model-usage`)).json()
    assert.equal(usage.calls, 0)
    assert.equal(usage.limits.allowRemote, !enabled)
    const workspace = await (await page.request.get(`${origin}/api/workspace`)).json()
    assert.deepEqual(workspace.providers, enabled ? [] : ["api"])
  }
  await page.getByRole("button", { name: "同时退出清扬账号" }).click()
  await page.waitForURL(`${origin}/auth/logged-out`)
  assert.equal((await profile()).status(), 401)
  assert.deepEqual(issuer.visits, ["/authorize", "/authorize", "/logout"])
  assert.deepEqual(errors, [])
  console.log(
    "Identity browser checks passed · signed local issuer, protected page + API, stable owner, remote model policy, two logout paths",
  )
} finally {
  server.kill()
  await issuer.server.stop(true)
  await browser.close()
}
