import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { tenancy } from "../server/tenancy"
import type { AuditEvent, Member, Session } from "../shared/session"

const credentials = { email: "Alice@example.test", name: "艾莉", password: "test-password-123" }

function client(api: ReturnType<typeof tenancy>) {
  const browser = {
    cookie: "",
    request(path = "data", body?: unknown, space?: string) {
      const headers = new Headers({ cookie: browser.cookie })
      if (space) headers.set("X-ChatBI-Space", space)
      if (body !== undefined) headers.set("Content-Type", "application/json")
      return new Request(`https://example.test/api/${path}`, {
        headers,
        method: body === undefined ? "GET" : "POST",
        body: JSON.stringify(body),
      })
    },
    async call(path: string, body?: unknown, status = 200, space?: string) {
      const res = await api.handle(browser.request(path, body, space)).catch((err) => {
        if (err instanceof Response) return err
        throw err
      })
      if (!res) throw new Error("Unhandled request")
      expect(res.status).toBe(status)
      const cookie = res.headers.get("set-cookie")
      if (cookie) browser.cookie = cookie.split(";")[0]
      return res
    },
    async session(path = "auth/session", body?: unknown): Promise<Session> {
      return (await browser.call(path, body)).json()
    },
    async register(email: string) {
      await browser.session()
      return browser.session("auth/register", { ...credentials, email })
    },
  }
  return browser
}

test("guest creation, upgrade, rotation, sign out and sign in preserve personal data", async () => {
  using db = new Database()
  const api = tenancy(db)
  const user = client(api)
  const initial = await user.call("auth/session")
  expect(initial.headers.get("cache-control")).toBe("no-store")
  expect(initial.headers.get("set-cookie")).toContain("HttpOnly")
  expect(initial.headers.get("set-cookie")).toContain("Secure")
  expect(initial.headers.get("set-cookie")).toContain("SameSite=Strict")
  const guest: Session = await initial.json()
  expect(guest.user.guest).toBe(true)
  expect(guest.space.kind).toBe("personal")
  expect(await user.session()).toEqual(guest)
  const other = await client(api).session()
  expect(other.space.id).not.toBe(guest.space.id)
  expect((await user.call("spaces/create", { name: "团队" }, 403)).ok).toBe(false)
  await user.call("spaces/invite", { role: "viewer" }, 403)
  const old = user.request()
  const account = await user.session("auth/register", credentials)
  expect(account.space).toEqual(guest.space)
  expect(account.user).toEqual({ id: guest.user.id, guest: false, name: "艾莉", email: "alice@example.test" })
  expect(() => api.require(old)).toThrow()
  const signedIn = user.request()
  expect(api.require(signedIn, "owner").spaceId).toBe(guest.space.id)
  expect((await user.session("auth/logout", {})).user.guest).toBe(true)
  expect(() => api.require(signedIn)).toThrow()
  await user.call("auth/register", credentials, 409)
  await user.call("auth/login", { ...credentials, password: "different-password" }, 401)
  expect(await user.session("auth/login", credentials)).toEqual(account)
  expect(JSON.stringify(await (await user.call("spaces/audit")).json())).not.toContain(credentials.password)
})

test("file-backed sessions, audit and pending invites survive database reopen", async () => {
  using file = {
    path: join(tmpdir(), `chatbi-${crypto.randomUUID()}.sqlite`),
    [Symbol.dispose]() {
      unlinkSync(this.path)
    },
  }
  const db = new Database(file.path, { create: true, strict: true })
  const first = tenancy(db)
  const owner = client(first)
  await owner.register(credentials.email)
  const team = await owner.session("spaces/create", { name: "运营团队" })
  const invite = await (await owner.call("spaces/invite", { role: "viewer" })).json()
  const guest = client(first)
  const personal = await guest.session()
  db.close()

  using next = new Database(file.path, { strict: true, readwrite: true })
  const restored = tenancy(next)
  const browser = client(restored)
  browser.cookie = owner.cookie
  expect(await browser.session()).toEqual(team)
  const log = await (await browser.call("spaces/audit")).text()
  expect(log).toContain("生成邀请码")
  expect(log).not.toContain(invite.code)
  const visitor = client(restored)
  visitor.cookie = guest.cookie
  expect(await visitor.session()).toEqual(personal)
  await visitor.register("guest@example.test")
  await browser.call("spaces/join", invite, 409)
  const joined = await visitor.session("spaces/join", invite)
  expect(joined.space).toMatchObject({ id: team.space.id, role: "viewer" })
  const stored = JSON.stringify(next.query("SELECT * FROM auth_users").all())
  expect(stored).toContain("$argon2id$")
  expect(stored).not.toContain(credentials.password)
  expect(JSON.stringify(next.query("SELECT * FROM auth_sessions").all())).not.toContain(owner.cookie.split("=")[1])
})

test("owner-controlled, single-use invitations and removal enforce live workspace membership", async () => {
  using db = new Database()
  const api = tenancy(db)
  const owner = client(api)
  const guest = client(api)
  const viewer = client(api)
  const editor = client(api)
  const account = await owner.register("owner@example.test")
  const personal = await viewer.register("viewer@example.test")
  await editor.register("editor@example.test")
  await guest.session()
  await owner.call("spaces/invite", { role: "editor" }, 403)
  const team = await owner.session("spaces/create", { name: "华南" })
  expect(team.space).toMatchObject({ kind: "team", role: "owner", name: "华南" })
  await owner.call("spaces/audit", undefined, 409, account.space.id)
  await viewer.call("spaces/switch", { id: team.space.id }, 403)
  await owner.call("spaces/invite", { role: "owner" }, 400)
  const invite = await (await owner.call("spaces/invite", { role: "viewer" })).json()
  await guest.call("spaces/join", invite, 403)
  const joined = await viewer.session("spaces/join", { ...invite, role: "owner" })
  expect(joined.space.role).toBe("viewer")
  expect(api.require(viewer.request()).spaceId).toBe(team.space.id)
  expect(() => api.require(viewer.request(), "write")).toThrow()
  await viewer.call("spaces/invite", { role: "editor" }, 403)
  await viewer.call("spaces/audit", undefined, 403)
  await editor.call("spaces/join", invite, 400)
  const edit = await (await owner.call("spaces/invite", { role: "editor" })).json()
  await editor.session("spaces/join", edit)
  expect(api.require(editor.request(), "write").role).toBe("editor")
  expect(() => api.require(editor.request(), "owner")).toThrow()
  await editor.call("spaces/remove", { id: personal.user.id }, 403)
  await owner.call("spaces/remove", { id: account.user.id }, 403)
  const res: { members: Member[] } = await (await editor.call("spaces/members")).json()
  expect(res.members.map((m) => m.role).sort()).toEqual(["editor", "owner", "viewer"])
  expect(JSON.stringify(res)).not.toContain("@example.test")
  const staleTab = viewer.request("data", undefined, team.space.id)
  await owner.call("spaces/remove", { id: personal.user.id })
  expect(() => api.require(staleTab)).toThrow()
  expect(await viewer.session()).toEqual(personal)
  await viewer.call("spaces/switch", { id: team.space.id }, 403)
  const events: { events: AuditEvent[] } = await (await owner.call("spaces/audit")).json()
  expect(events.events.length).toBeGreaterThanOrEqual(6)
  expect(JSON.stringify(events)).not.toContain(invite.code)
  const switched = await owner.session("spaces/switch", { id: account.space.id })
  expect(switched.space).toEqual(account.space)
  expect(switched.spaces).toHaveLength(2)
})

test("rejects malformed bodies, handles expiry, and limits login attempts", async () => {
  using db = new Database()
  const api = tenancy(db)
  const user = client(api)
  await user.call("spaces/audit", undefined, 401)
  await user.session()
  await user.call("auth/register", { ...credentials, password: "1234" }, 400)
  await user.call("auth/register", { ...credentials, email: "invalid" }, 400)
  await user.call("auth/register", { ...credentials, name: "a".repeat(4096) }, 413)
  await user.session("auth/register", credentials)
  await user.session("spaces/create", { name: "测试组" })
  const invite = await (await user.call("spaces/invite", { role: "viewer" })).json()
  db.run("UPDATE auth_invites SET expires_at = 0")
  const other = client(api)
  await other.register("test@example.test")
  await other.call("spaces/join", invite, 400)
  db.run("UPDATE auth_sessions SET expires_at = 0")
  expect(() => api.require(user.request())).toThrow()
  expect((await user.session()).user.guest).toBe(true)
  for (let i = 0; i < 8; i++) await user.call("auth/login", { ...credentials, password: "incorrect-pw" }, 401)
  await user.call("auth/login", credentials, 429)
  db.run("UPDATE auth_users SET attempt_until = 0")
  expect((await user.session("auth/login", credentials)).user.guest).toBe(false)
})
