import type { Database } from "bun:sqlite"
import { z } from "zod"
import type { AuditEvent, Member, Role, Session, Space } from "../shared/session"
import { setAccess } from "./access"
import { identity, redirect, failed, message, type Identity } from "./identity"

export type Actor = {
  userId: string
  spaceId: string
  role: Role
  guest: boolean
  revision?: string
}

const sessionSeconds = 30 * 24 * 60 * 60
const name = z.string().trim().min(1).max(40)
const credentials = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(10).max(128),
  name: name.optional(),
})

export function tenancy(db: Database) {
  db.run(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS auth_users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE,
      password_hash TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      attempt_until INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('personal', 'team'))
    );
    CREATE TABLE IF NOT EXISTS auth_members (
      user_id TEXT NOT NULL REFERENCES auth_users(id),
      space_id TEXT NOT NULL REFERENCES spaces(id),
      role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
      PRIMARY KEY(user_id, space_id)
    );
    CREATE INDEX IF NOT EXISTS space_members ON auth_members(space_id);
    CREATE TABLE IF NOT EXISTS auth_sessions (
      hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      space_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id,space_id) REFERENCES auth_members(user_id,space_id)
    );
    CREATE TABLE IF NOT EXISTS auth_invites (
      hash TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id),
      role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_events (
      id INTEGER PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id),
      user_id TEXT NOT NULL REFERENCES auth_users(id),
      action TEXT NOT NULL,
      detail TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS space_events ON auth_events(space_id,id);
    CREATE TABLE IF NOT EXISTS auth_access (
      user_id TEXT NOT NULL REFERENCES auth_users(id),
      space_id TEXT NOT NULL REFERENCES spaces(id),
      revision TEXT NOT NULL,
      policy TEXT,
      PRIMARY KEY(user_id,space_id)
    );
    CREATE TABLE IF NOT EXISTS auth_invite_access (
      hash TEXT PRIMARY KEY REFERENCES auth_invites(hash) ON DELETE CASCADE,
      policy TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_recovery (
      user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
      hash TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS auth_identities (
      issuer TEXT NOT NULL, subject TEXT NOT NULL,
      user_id TEXT NOT NULL UNIQUE REFERENCES auth_users(id),
      email TEXT, PRIMARY KEY(issuer,subject)
    );
    CREATE TABLE IF NOT EXISTS auth_identity_sessions (
      hash TEXT PRIMARY KEY REFERENCES auth_sessions(hash) ON DELETE CASCADE,
      client TEXT NOT NULL
    );
  `)
  const provider = identity(db)

  function audit(actor: Actor, action: string, detail = "") {
    db.run("INSERT INTO auth_events(space_id,user_id,action,detail,at) VALUES(?,?,?,?,?)", [
      actor.spaceId,
      actor.userId,
      action,
      detail,
      Date.now(),
    ])
  }

  function lookup(hash: string) {
    const row = db
      .query<
        {
          userId: string
          spaceId: string
          email: string | null
          role: Role
          revision: string
          issuer: string | null
          subject: string | null
          client: string | null
        },
        [string, number]
      >(`
      SELECT s.user_id AS userId, s.space_id AS spaceId, u.email, i.issuer,i.subject,login.client,
        CASE WHEN a.policy IS NULL THEN m.role ELSE 'viewer' END AS role, coalesce(a.revision,'0') AS revision
      FROM auth_sessions s JOIN auth_members m USING(user_id,space_id)
      LEFT JOIN auth_access a USING(user_id,space_id)
      JOIN auth_users u ON u.id = s.user_id
      LEFT JOIN auth_identities i ON i.user_id=s.user_id
      LEFT JOIN auth_identity_sessions login ON login.hash=s.hash
      WHERE s.hash = ? AND s.expires_at > ?`)
      .get(hash, Date.now())
    if (
      provider &&
      (row?.issuer !== provider.issuer ||
        row.client !== provider.client ||
        (provider.subject && row.subject !== provider.subject))
    )
      return
    if (!provider && row?.client) return
    if (row)
      return {
        userId: row.userId,
        spaceId: row.spaceId,
        role: row.role,
        guest: !provider && row.email === null,
        revision: row.revision,
      }
  }

  function requireAccess(req: Request, mode: "read" | "write" | "owner" = "read"): Actor {
    const actor = lookup(cookieHash(req))
    if (!actor) fail(401, "会话已过期，请刷新页面")
    const expected = req.headers.get("X-ChatBI-Space")
    if (expected && expected !== actor.spaceId) fail(409, "当前空间已变更，请刷新页面")
    const revision = req.headers.get("X-ChatBI-Revision")
    if (revision && revision !== actor.revision) fail(409, "数据权限已变更，请刷新页面")
    if (mode === "write" && actor.role === "viewer") fail(403, "当前空间只有查看权限")
    if (mode === "owner" && actor.role !== "owner") fail(403, "仅空间所有者可执行此操作")
    return actor
  }

  function session(userId: string, spaceId?: string): Session {
    const user = db
      .query<{ id: string; name: string; email: string | null }, [string]>(
        "SELECT u.id,u.name,coalesce(u.email,i.email) email FROM auth_users u LEFT JOIN auth_identities i ON u.id=i.user_id WHERE u.id = ?",
      )
      .get(userId)
    const spaces = db
      .query<Space, [string]>(`
      SELECT s.id, s.name, s.kind, CASE WHEN a.policy IS NULL THEN m.role ELSE 'viewer' END AS role,
        coalesce(a.revision,'0') revision, a.policy IS NOT NULL AS restricted
      FROM spaces s JOIN auth_members m ON m.space_id = s.id
      LEFT JOIN auth_access a ON a.user_id=m.user_id AND a.space_id=m.space_id
      WHERE m.user_id = ? ORDER BY s.kind, s.rowid`)
      .all(userId)
      .map((item) => ({ ...item, restricted: Boolean(item.restricted) }))
    const space = spaces.find((s) => (spaceId ? s.id === spaceId : s.kind === "personal"))
    if (!user || !space) fail(403, "无权访问该空间")
    return {
      user: { ...user, guest: !provider && user.email === null },
      space,
      spaces,
      ...(provider ? { provider: "qingyang" as const } : {}),
    }
  }

  function createSpace(userId: string, label: string, kind: Space["kind"]) {
    const id = crypto.randomUUID()
    db.run("INSERT INTO spaces(id,name,kind) VALUES (?,?,?)", [id, label, kind])
    db.run("INSERT INTO auth_members(user_id,space_id,role) VALUES(?,?,'owner')", [userId, id])
    return id
  }

  // Rotate on registration, login and logout. Only a fresh guest gets a new personal space.
  function issue(req: Request, userId?: string) {
    const id = userId ?? crypto.randomUUID()
    if (!userId) {
      db.run("INSERT INTO auth_users(id,name) VALUES(?, '访客')", [id])
      createSpace(id, "个人空间", "personal")
    }
    const data = session(id)
    const token = crypto.randomUUID()
    const secure = isSecure(req)
    const lifetime = provider ? 8 * 60 * 60 : sessionSeconds
    const cookie = new Bun.Cookie(cookieName(req), token, {
      secure,
      httpOnly: true,
      sameSite: provider ? "lax" : "strict",
      maxAge: lifetime,
      path: "/",
    })
    db.run("DELETE FROM auth_sessions WHERE hash = ?", [cookieHash(req)])
    const hash = Bun.SHA256.hash(token, "hex")
    db.run("INSERT INTO auth_sessions(hash,user_id,space_id,expires_at) VALUES(?,?,?,?)", [
      hash,
      id,
      data.space.id,
      Date.now() + lifetime * 1000,
    ])
    if (provider) db.run("INSERT INTO auth_identity_sessions(hash,client) VALUES(?,?)", [hash, provider.client])
    return { data, cookie: cookie.toString() }
  }

  function rotate(req: Request, userId?: string) {
    const issued = issue(req, userId)
    return json(issued.data, issued.cookie)
  }

  function signIn(req: Request, profile: Identity) {
    return db
      .transaction(() => {
        const bound = db
          .query<{ user_id: string }, [string, string]>(
            "SELECT user_id FROM auth_identities WHERE issuer=? AND subject=?",
          )
          .get(profile.issuer, profile.subject)
        const id = bound?.user_id ?? crypto.randomUUID()
        if (!bound) {
          // A matching email cannot prove control of an existing local password account.
          if (profile.email && db.query("SELECT 1 FROM auth_users WHERE email=?").get(profile.email))
            throw new Error("Existing local identity requires separate verification")
          db.run("INSERT INTO auth_users(id,name) VALUES(?,?)", [id, profile.name])
          db.run("INSERT INTO auth_identities(issuer,subject,user_id,email) VALUES(?,?,?,?)", [
            profile.issuer,
            profile.subject,
            id,
            profile.email,
          ])
          createSpace(id, "个人空间", "personal")
        }
        if (bound) {
          db.run("UPDATE auth_users SET name=? WHERE id=?", [profile.name, id])
          db.run("UPDATE auth_identities SET email=? WHERE user_id=?", [profile.email, id])
        }
        const issued = issue(req, id)
        audit(
          { userId: id, spaceId: issued.data.space.id, guest: false, role: "owner" },
          bound ? "清扬账号登录" : "绑定清扬账号",
        )
        return issued.cookie
      })
      .immediate()
  }

  async function gate(req: Request) {
    if (!provider) return
    const path = new URL(req.url).pathname
    if (!path.startsWith("/auth/")) return lookup(cookieHash(req)) ? undefined : redirect("/auth/login")
    if (req.method !== "GET") return new Response(null, { status: 405 })
    if (path === "/auth/login")
      return provider.start().catch(() => message(503, "身份服务暂时不可用", "请稍后尝试登录。"))
    if (path === "/auth/callback") return provider.complete(req, (profile) => signIn(req, profile)).catch(failed)
    if (path === "/auth/logged-out")
      return message(200, "已退出 ChatBI", "当前 ChatBI 会话已结束。你可以使用清扬账号重新登录。")
    return new Response(null, { status: 404 })
  }

  async function authenticate(req: Request, input: unknown, register: boolean) {
    const parsed = credentials.safeParse(input)
    if (!parsed.success) fail(400, "请使用有效邮箱、10 至 128 位密码和不超过 40 字的昵称")
    const data = parsed.data
    const actor = requireAccess(req)
    if (!actor.guest) fail(409, "请先退出当前账号")
    if (register) {
      const hash = await Bun.password.hash(data.password, {
        algorithm: "argon2id",
        memoryCost: 19456,
        timeCost: 2,
      })
      return db.transaction(() => {
        const update = db.run(
          `
          UPDATE OR IGNORE auth_users SET name = ?, email = ?, password_hash = ?
          WHERE id = ? AND email IS NULL`,
          [data.name ?? data.email.split("@")[0].slice(0, 40), data.email, hash, actor.userId],
        )
        if (!update.changes) fail(409, "邮箱已注册，请登录")
        audit(actor, "注册账号")
        return rotate(req, actor.userId)
      })()
    }

    // Reserve an attempt before the asynchronous password check so requests share one budget.
    const now = Date.now()
    const account = db
      .query<{ id: string; password_hash: string }, [number, number, number, string, number]>(`
      UPDATE auth_users SET
        attempts = CASE WHEN attempt_until <= ? THEN 1 ELSE attempts+1 END,
        attempt_until = CASE WHEN attempt_until <= ? THEN ? ELSE attempt_until END
      WHERE email = ? AND (attempts < 8 OR attempt_until <= ?)
      RETURNING id, password_hash`)
      .get(now, now, now + 600000, data.email, now)
    if (!account && db.query("SELECT 1 FROM auth_users WHERE email = ?").get(data.email))
      fail(429, "尝试次数过多，请稍后再试")
    if (!account || !(await Bun.password.verify(data.password, account.password_hash)))
      fail(401, "邮箱或密码不正确")
    return db.transaction(() => {
      db.run("UPDATE auth_users SET attempts = 0, attempt_until = 0 WHERE id = ?", [account.id])
      const res = rotate(req, account.id)
      const space = session(account.id).space
      audit({ userId: account.id, spaceId: space.id, role: space.role, guest: false }, "登录")
      return res
    })()
  }

  function members(actor: Actor) {
    return json({
      members: db
        .query<Member, [string]>(`
      SELECT u.id,u.name,CASE WHEN a.policy IS NULL THEN m.role ELSE 'viewer' END AS role
      FROM auth_members m JOIN auth_users u ON m.user_id = u.id
      LEFT JOIN auth_access a USING(user_id,space_id)
      WHERE m.space_id = ? ORDER BY m.rowid`)
        .all(actor.spaceId),
    })
  }

  function switchSpace(req: Request, actor: Actor, id: string, action: string) {
    const data = session(actor.userId, id)
    db.run("UPDATE auth_sessions SET space_id = ? WHERE hash = ?", [id, cookieHash(req)])
    audit({ ...actor, spaceId: id, role: data.space.role }, action)
    return json(data)
  }

  function change(req: Request, path: string, data: Record<string, unknown>) {
    const actor = requireAccess(req)
    if (path === "/api/auth/logout") {
      audit(actor, "退出登录")
      return rotate(req)
    }
    if (actor.guest) fail(403, "注册后可使用团队空间")
    if (path === "/api/spaces/create") {
      const label = name.safeParse(data.name)
      if (!label.success) fail(400, "请填写 1 至 40 字的空间名称")
      return switchSpace(req, actor, createSpace(actor.userId, label.data, "team"), "创建团队空间")
    }
    if (path === "/api/spaces/switch") {
      if (typeof data.id !== "string" || !data.id) fail(400, "请选择空间")
      return switchSpace(req, actor, data.id, "切换空间")
    }
    if (path === "/api/spaces/join") {
      if (typeof data.code !== "string") fail(400, "请填写邀请码")
      const hash = Bun.SHA256.hash(data.code.trim(), "hex")
      const policy = db
        .query<{ policy: string }, [string]>("SELECT policy FROM auth_invite_access WHERE hash=?")
        .get(hash)
      const invite = db
        .query<{ space_id: string; role: Role }, [string, number]>(`
        DELETE FROM auth_invites WHERE hash = ? AND expires_at > ? RETURNING space_id,role
      `)
        .get(hash, Date.now())
      if (!invite) fail(400, "邀请码已使用、过期或无效")
      const added = db.run("INSERT OR IGNORE INTO auth_members(user_id,space_id,role) VALUES(?,?,?)", [
        actor.userId,
        invite.space_id,
        invite.role,
      ])
      if (!added.changes) fail(409, "你已加入该空间")
      if (policy) setAccess(db, actor.userId, invite.space_id, policy.policy)
      return switchSpace(req, actor, invite.space_id, "加入团队空间")
    }
    if (actor.role !== "owner" || session(actor.userId, actor.spaceId).space.kind !== "team")
      fail(403, "仅团队空间所有者可管理成员")
    if (path === "/api/spaces/revoke") {
      if (
        typeof data.id !== "string" ||
        !db.run("DELETE FROM auth_invites WHERE hash=? AND space_id=?", [data.id, actor.spaceId]).changes
      )
        fail(404, "邀请已失效")
      audit(actor, "撤回邀请")
      return json({ ok: true })
    }
    if (path === "/api/spaces/invite") {
      if (data.role !== "editor" && data.role !== "viewer") fail(400, "请选择编辑或查看权限")
      const code = crypto.randomUUID()
      const expiresAt = Date.now() + 24 * 60 * 60 * 1000
      db.run("INSERT INTO auth_invites(hash,space_id,role,expires_at) VALUES(?,?,?,?)", [
        Bun.SHA256.hash(code, "hex"),
        actor.spaceId,
        data.role,
        expiresAt,
      ])
      audit(actor, "生成邀请码", data.role === "editor" ? "编辑者" : "查看者")
      return json({ code, expiresAt })
    }
    if (path === "/api/spaces/remove") {
      if (typeof data.id !== "string" || data.id === actor.userId) fail(403, "不能移除空间所有者")
      // Return all the member's active devices to their own personal space before revocation.
      const personal = session(data.id).space
      db.run("UPDATE auth_sessions SET space_id = ? WHERE user_id = ? AND space_id = ?", [
        personal.id,
        data.id,
        actor.spaceId,
      ])
      const removed = db
        .query<{ name: string }, [string, string]>(`
        DELETE FROM auth_members WHERE user_id = ? AND space_id = ?
        RETURNING (SELECT name FROM auth_users WHERE id = user_id) AS name
      `)
        .get(data.id, actor.spaceId)
      if (!removed) fail(403, "无权访问该空间")
      const old = db
        .query<{ policy: string | null }, [string, string]>(
          "SELECT policy FROM auth_access WHERE user_id=? AND space_id=?",
        )
        .get(data.id, actor.spaceId)
      setAccess(db, data.id, actor.spaceId, old?.policy ?? null)
      audit(actor, "移除成员", removed.name)
      return members(actor)
    }
    fail(404, "接口不存在")
  }

  async function handle(req: Request): Promise<Response | undefined> {
    const path = new URL(req.url).pathname
    if (provider) {
      const actor = lookup(cookieHash(req))
      if (!actor) return json({ error: "请先使用清扬账号登录。", login: "/auth/login" }, undefined, 401)
      if (req.method === "POST" && path === "/api/auth/logout") {
        if (req.headers.get("origin") !== provider.origin) fail(403, "请从当前站点退出登录")
        const input = await readBody(req)
        requireAccess(req)
        db.run("DELETE FROM auth_sessions WHERE hash=?", [cookieHash(req)])
        audit(actor, "退出清扬账号")
        const local = "/auth/logged-out"
        const location = input.global === true ? await provider.logout().catch(() => local) : local
        const cookie = new Bun.Cookie(cookieName(req), "", {
          httpOnly: true,
          secure: isSecure(req),
          sameSite: "lax",
          path: "/",
          maxAge: 0,
        })
        return json({ redirect: location }, cookie.toString())
      }
      if (path.startsWith("/api/auth/") && !(req.method === "GET" && path === "/api/auth/session"))
        fail(403, "请通过清扬身份中心管理账号")
    }
    if (!path.startsWith("/api/auth/") && !path.startsWith("/api/spaces/")) return
    if (req.method === "GET" && path === "/api/auth/session") {
      const actor = lookup(cookieHash(req))
      if (actor) return json(session(actor.userId, actor.spaceId))
      return db.transaction(() => rotate(req))()
    }
    if (req.method === "GET" && path === "/api/spaces/members") return members(requireAccess(req))
    if (req.method === "GET" && path === "/api/spaces/invites") {
      const actor = requireAccess(req, "owner")
      return json({
        invites: db
          .query(`SELECT i.hash AS id,i.role,i.expires_at AS expiresAt,a.policy IS NOT NULL AS restricted
        FROM auth_invites i LEFT JOIN auth_invite_access a USING(hash) WHERE i.space_id=? AND expires_at>? ORDER BY i.expires_at DESC`)
          .all(actor.spaceId, Date.now()),
      })
    }
    if (req.method === "GET" && path === "/api/spaces/audit") {
      const actor = requireAccess(req, "owner")
      return json({
        events: db
          .query<AuditEvent, [string]>(`
        SELECT e.id, u.name, e.action, e.detail, e.at FROM auth_events e JOIN auth_users u ON u.id = e.user_id
        WHERE e.space_id = ? ORDER BY e.id DESC LIMIT 100`)
          .all(actor.spaceId),
      })
    }
    if (req.method !== "POST") fail(405, "该接口仅支持 POST")
    const data = await readBody(req)
    if (path === "/api/auth/recovery-key") {
      const actor = requireAccess(req)
      const account = db
        .query<{ password_hash: string }, [string]>("SELECT password_hash FROM auth_users WHERE id=?")
        .get(actor.userId)
      if (
        actor.guest ||
        !account ||
        typeof data.password !== "string" ||
        !(await Bun.password.verify(data.password, account.password_hash))
      )
        fail(403, "请核对当前密码")
      requireAccess(req)
      const code = crypto.randomUUID()
      db.run("INSERT OR REPLACE INTO auth_recovery(user_id,hash) VALUES(?,?)", [
        actor.userId,
        Bun.SHA256.hash(code, "hex"),
      ])
      audit({ ...actor, spaceId: session(actor.userId).space.id }, "更新账号恢复码")
      return json({ code })
    }
    if (path === "/api/auth/recover") {
      if (!requireAccess(req).guest) fail(409, "请先退出当前账号")
      const input = credentials.extend({ code: z.string().trim().min(1) }).safeParse(data)
      if (!input.success) fail(400, "请核对邮箱、恢复码和新密码格式")
      const key = Bun.SHA256.hash(input.data.code, "hex")
      const account = db
        .query<{ id: string }, [string, string]>(
          "SELECT u.id FROM auth_users u JOIN auth_recovery r ON u.id=r.user_id WHERE u.email=? AND r.hash=?",
        )
        .get(input.data.email, key)
      if (!account) fail(400, "账号或恢复码无效")
      const hash = await Bun.password.hash(input.data.password, {
        algorithm: "argon2id",
        memoryCost: 19456,
        timeCost: 2,
      })
      return db.transaction(() => {
        if (!db.run("DELETE FROM auth_recovery WHERE user_id=? AND hash=?", [account.id, key]).changes)
          fail(400, "账号或恢复码无效")
        db.run("UPDATE auth_users SET password_hash=?,attempts=0,attempt_until=0 WHERE id=?", [hash, account.id])
        db.run("DELETE FROM auth_sessions WHERE user_id=?", [account.id])
        audit(
          { userId: account.id, spaceId: session(account.id).space.id, role: "owner", guest: false },
          "使用恢复码重置密码",
        )
        return json({ ok: true })
      })()
    }
    if (path === "/api/auth/register" || path === "/api/auth/login")
      return authenticate(req, data, path === "/api/auth/register")
    return db.transaction(() => change(req, path, data))()
  }

  return { handle, require: requireAccess, audit, gate }
}

function isSecure(req: Request) {
  return req.url.startsWith("https:") || Bun.env.CHATBI_SECURE_COOKIE === "1"
}

function cookieName(req: Request) {
  return isSecure(req) ? "__Host-chatbi" : "chatbi"
}

function cookieHash(req: Request) {
  const value = new Bun.CookieMap(req.headers.get("cookie") ?? "").get(cookieName(req)) ?? ""
  return Bun.SHA256.hash(value, "hex")
}

async function readBody(req: Request) {
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) fail(415, "请使用 JSON 请求")
  if (Number(req.headers.get("content-length")) > 4096) fail(413, "请求内容过长")
  const bytes = await req.bytes()
  if (bytes.length > 4096) fail(413, "请求内容过长")
  const data: unknown = await new Response(bytes).json().catch(() => null)
  if (!data || typeof data !== "object" || Array.isArray(data)) fail(400, "请求格式错误")
  return data as Record<string, unknown>
}

function json(data: unknown, cookie?: string, status = 200) {
  const headers = new Headers({ "Cache-Control": "no-store" })
  if (cookie) headers.set("Set-Cookie", cookie)
  return Response.json(data, { headers, status })
}

function fail(status: number, error: string): never {
  throw Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } })
}
