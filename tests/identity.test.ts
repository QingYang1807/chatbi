import { Database } from "bun:sqlite"
import { localIssuer } from "./local-issuer"
import { test, expect } from "bun:test"
import { api } from "../server/api"
import { tenancy } from "../server/tenancy"

const origin = "http://127.0.0.1:53677"
const local = {
  CHATBI_AUTH_MODE: "oidc_only",
  CHATBI_ORIGIN: origin,
  QINGYANG_OIDC_ISSUER: "http://127.0.0.1:53678/realms/qingyang",
  QINGYANG_OIDC_CLIENT_ID: "qingyang-chatbi-test",
  QINGYANG_OIDC_CLIENT_SECRET: "test-only-identity-value",
  QINGYANG_LOCAL_HTTP: "1",
  CHATBI_SECURE_COOKIE: "0",
  QINGYANG_OIDC_SUBJECT: "",
}

test("OIDC rejects partial configuration and insecure non-loopback URLs", () => {
  using db = new Database(":memory:")
  using settings = configure(local)
  void settings
  Bun.env.CHATBI_ORIGIN = "http://example.test"
  expect(() => api(db)).toThrow("HTTPS")
  Bun.env.CHATBI_ORIGIN = "https://example.test"
  Bun.env.QINGYANG_OIDC_ISSUER = "https://identity.example.test/realms/qingyang"
  expect(() => api(db)).toThrow("Secure")
  Bun.env.CHATBI_SECURE_COOKIE = "1"
  expect(() => api(db)).not.toThrow()
  delete Bun.env.QINGYANG_OIDC_CLIENT_SECRET
  expect(() => api(db)).toThrow("配置不完整")
  delete Bun.env.CHATBI_AUTH_MODE
  expect(() => api(db)).toThrow("配置不完整")
})

test("OIDC gates static assets, HTML and API without accepting a legacy guest cookie", async () => {
  using db = new Database(":memory:")
  const guest = await tenancy(db).handle(new Request(`${origin}/api/auth/session`))
  const cookie = guest?.headers.get("set-cookie")?.split(";")[0] ?? ""
  using settings = configure(local)
  void settings
  const route = api(db)
  const request = (path: string) => new Request(origin + path, { headers: { cookie } })
  for (const path of ["/", "/index.html", "/assets/resource.js"]) {
    const res = await route.gate(request(path))
    expect(res?.headers.get("location")).toBe("/auth/login")
  }
  for (const path of [
    "/api/auth/session",
    "/api/workspace",
    "/api/auth/login",
    "/api/auth/register",
    "/api/spaces/members",
  ]) {
    const res = await route(request(path))
    expect(res.status).toBe(401)
    expect(res.headers.get("set-cookie")).toBeNull()
  }
  expect(db.query("SELECT COUNT(*) n FROM auth_users").get()).toEqual({ n: 1 })
})

function configure(values: Record<string, string>) {
  const saved = Object.keys(values).map((key) => [key, Bun.env[key]] as const)
  Object.assign(Bun.env, values)
  return {
    [Symbol.dispose]() {
      for (const [key, value] of saved) {
        if (value === undefined) delete Bun.env[key]
        else Bun.env[key] = value
      }
    },
  }
}

test("signed code flow binds unique users, verifies PKCE and nonce and closes the server session on logout", async () => {
  using db = new Database(":memory:", { strict: true })
  const provider = localIssuer()
  using settings = configure({ ...local, QINGYANG_OIDC_ISSUER: provider.issuer })
  void settings
  using server = provider.server
  expect(server.port).toBeGreaterThan(0)
  const route = api(db)
  async function login(subject: string) {
    const start = await route.gate(new Request(`${origin}/auth/login`))
    expect(start?.status).toBe(302)
    const url = new URL(start?.headers.get("location") ?? "")
    expect(url.origin).toBe(new URL(provider.issuer).origin)
    expect(url.searchParams.get("response_type")).toBe("code")
    expect(url.searchParams.get("redirect_uri")).toBe(`${origin}/auth/callback`)
    expect(url.searchParams.get("scope")).toBe("openid profile email")
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(url.searchParams.get("nonce")).toBeTruthy()
    const flow = start?.headers.get("set-cookie")?.split(";")[0] ?? ""
    const target = provider.authorize(url, subject)
    const callback = (cookie: string) => route.gate(new Request(target, { headers: { cookie } }))
    expect((await callback(""))?.status).toBe(403)
    const res = await callback(flow)
    expect((await callback(flow))?.status).toBe(403)
    return res
  }
  for (const sub of ["wrong-audience", "wrong-nonce", "wrong-issuer", "bad-signature", "expired"]) {
    expect((await login(sub))?.status).toBe(403)
  }
  expect(db.query("SELECT count(*) n FROM auth_users").get()).toEqual({ n: 0 })
  const getCookie = (res: Response | undefined) => {
    expect(res?.status).toBe(302)
    expect(res?.headers.get("location")).toBe("/")
    const value = res?.headers.getSetCookie().find((cookie) => cookie.startsWith("chatbi="))
    expect(value).toContain("HttpOnly")
    return value?.split(";")[0] ?? ""
  }
  const request = (path: string, cookie: string, body?: unknown) =>
    route(
      new Request(`${origin}/api/${path}`, {
        headers: { cookie, origin, "Content-Type": "application/json" },
        method: body ? "POST" : "GET",
        body: JSON.stringify(body),
      }),
    )
  const cookie = getCookie(await login("a"))
  expect(await route.gate(new Request(origin, { headers: { cookie } }))).toBeUndefined()
  const profile = await (await request("auth/session", cookie)).json()
  expect(profile).toMatchObject({
    provider: "qingyang",
    user: { guest: false, name: "已登录成员", email: "same@example.test" },
  })
  expect((await request("auth/recovery-key", cookie, { password: "unused" })).status).toBe(403)
  const team = await (await request("spaces/create", cookie, { name: "仅限本账号" })).json()
  expect(
    (
      await route(
        new Request(`${origin}/api/auth/logout`, {
          method: "POST",
          headers: { cookie, "Content-Type": "application/json" },
          body: "{}",
        }),
      )
    ).status,
  ).toBe(403)
  expect((await request("workspace", cookie)).status).toBe(200)
  const out = await request("auth/logout", cookie, { global: true })
  const target = new URL((await out.json()).redirect)
  expect(target.pathname).toBe("/logout")
  expect(target.searchParams.get("post_logout_redirect_uri")).toBe(`${origin}/auth/logged-out`)
  expect((await request("workspace", cookie)).status).toBe(401)
  const reloaded = getCookie(await login("a"))
  const restored = await (await request("auth/session", reloaded)).json()
  expect(restored.user.id).toBe(profile.user.id)
  expect(restored.spaces.map((s: { id: string }) => s.id)).toContain(team.space.id)
  const other = getCookie(await login("b"))
  const isolated = await (await request("auth/session", other)).json()
  expect(isolated.user.id).not.toBe(profile.user.id)
  expect(isolated.spaces).toHaveLength(1)
  expect((await request("spaces/switch", other, { id: team.space.id })).status).toBe(403)
  const localOut = await request("auth/logout", other, {})
  expect(await localOut.json()).toEqual({ redirect: "/auth/logged-out" })
  expect((await request("workspace", other)).status).toBe(401)
  Bun.env.QINGYANG_OIDC_SUBJECT = "only"
  expect(
    (await api(db)(new Request(`${origin}/api/auth/session`, { headers: { cookie: reloaded } }))).status,
  ).toBe(401)
})
