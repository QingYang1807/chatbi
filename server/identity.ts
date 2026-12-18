import type { Database } from "bun:sqlite"
import {
  allowInsecureRequests,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  buildEndSessionUrl,
  calculatePKCECodeChallenge,
  ClientSecretBasic,
  discovery,
  enableNonRepudiationChecks,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
  type Configuration,
} from "openid-client"

type Attempt = { nonce: string; verifier: string }
export type Identity = { issuer: string; subject: string; name: string; email: string | null }
const ttl = 300

export function identity(db: Database) {
  const mode = Bun.env.CHATBI_AUTH_MODE
  const issuer = Bun.env.QINGYANG_OIDC_ISSUER
  const client = Bun.env.QINGYANG_OIDC_CLIENT_ID ?? ""
  const secret = Bun.env.QINGYANG_OIDC_CLIENT_SECRET ?? ""
  const subject = Bun.env.QINGYANG_OIDC_SUBJECT
  const origin = Bun.env.CHATBI_ORIGIN
  if (mode === "local" || (!mode && !issuer && !client && !secret && !subject)) return
  if (mode !== "oidc_only" || !origin || !client?.trim() || !issuer || !secret?.trim())
    throw new Error("统一认证配置不完整，请核对 CHATBI_AUTH_MODE、CHATBI_ORIGIN 及 QINGYANG_OIDC 配置。")
  const provider = new URL(issuer)
  const base = new URL(origin)
  const insecure =
    Bun.env.QINGYANG_LOCAL_HTTP === "1" &&
    [base, provider].every(
      (url) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.protocol === "http:",
    )
  if (
    base.origin !== origin ||
    [base, provider].some(
      (url) => url.username || url.password || url.search || url.hash || (!insecure && url.protocol !== "https:"),
    ) ||
    (!insecure && Bun.env.CHATBI_SECURE_COOKIE !== "1")
  )
    throw new Error("统一认证要求 HTTPS 来源、HTTPS 签发者和 Secure Cookie。仅隔离回环测试可显式允许 HTTP。")
  const callback = new URL("/auth/callback", base)
  const loggedOut = new URL("/auth/logged-out", base)
  const cookieName = insecure ? "chatbi-flow" : "__Host-chatbi-flow"
  const flowCookie = (value: string) =>
    new Bun.Cookie(cookieName, value, {
      httpOnly: true,
      secure: !insecure,
      sameSite: "lax",
      path: "/",
      maxAge: value ? ttl : 0,
    }).toString()
  db.run(`
    CREATE TABLE IF NOT EXISTS auth_oidc_flows (
      state TEXT PRIMARY KEY,browser TEXT NOT NULL,nonce TEXT NOT NULL,verifier TEXT NOT NULL,expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_oidc_expires ON auth_oidc_flows(expires);
  `)

  let pending: Promise<Configuration> | undefined
  function configuration() {
    pending ??= discovery(provider, client, secret, ClientSecretBasic(secret), {
      execute: insecure ? [allowInsecureRequests, enableNonRepudiationChecks] : [enableNonRepudiationChecks],
      timeout: 8,
    }).catch((error: unknown) => {
      pending = undefined
      throw error
    })
    return pending
  }

  async function start() {
    const state = randomState()
    const nonce = randomNonce()
    const browser = randomState()
    const verifier = randomPKCECodeVerifier()
    const location = buildAuthorizationUrl(await configuration(), {
      scope: "openid profile email",
      redirect_uri: callback.href,
      code_challenge_method: "S256",
      code_challenge: await calculatePKCECodeChallenge(verifier),
      state,
      nonce,
    })
    db.run("DELETE FROM auth_oidc_flows WHERE expires<=?", [Date.now()])
    db.run("INSERT INTO auth_oidc_flows(state,browser,nonce,verifier,expires) VALUES(?,?,?,?,?)", [
      state,
      Bun.SHA256.hash(browser, "hex"),
      nonce,
      verifier,
      Date.now() + ttl * 1000,
    ])
    return redirect(location.href, flowCookie(browser))
  }

  async function complete(req: Request, login: (identity: Identity) => string) {
    const url = new URL(callback)
    url.search = new URL(req.url).search
    const state = url.searchParams.get("state")
    const browser = new Bun.CookieMap(req.headers.get("cookie") ?? "").get(cookieName)
    if (!state || !browser) return failed()
    // Consume a matching browser's flow before exchanging its one-time authorization code.
    const attempt = db
      .query<Attempt, [string, string, number]>(
        "DELETE FROM auth_oidc_flows WHERE state=? AND browser=? AND expires>? RETURNING nonce,verifier",
      )
      .get(state, Bun.SHA256.hash(browser, "hex"), Date.now())
    if (!attempt) return failed()
    const tokens = await authorizationCodeGrant(await configuration(), url, {
      expectedState: state,
      expectedNonce: attempt.nonce,
      pkceCodeVerifier: attempt.verifier,
      idTokenExpected: true,
    })
    const claims = tokens.claims()
    if (!claims?.sub || (subject && claims.sub !== subject)) return failed()
    const label = [claims.name, claims.preferred_username].find((name) => typeof name === "string" && name.trim())
    const email =
      claims.email_verified === true && typeof claims.email === "string" ? claims.email.trim().toLowerCase() : null
    const session = login({
      issuer: claims.iss,
      subject: claims.sub,
      name: typeof label === "string" ? label.trim().slice(0, 40) : "清扬用户",
      email,
    })
    const res = redirect("/", session)
    res.headers.append("Set-Cookie", flowCookie(""))
    return res
  }

  async function logout() {
    const config = await configuration()
    return buildEndSessionUrl(config, {
      client_id: client,
      post_logout_redirect_uri: loggedOut.href,
    }).href
  }
  return { issuer, client, subject, origin, start, complete, logout }
}

export function redirect(location: string, cookie?: string) {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    Location: location,
    "Referrer-Policy": "no-referrer",
  })
  if (cookie) headers.set("Set-Cookie", cookie)
  return new Response(null, { status: 302, headers })
}

export function failed() {
  return message(403, "无法完成清扬账号登录", "登录请求已失效，或当前账号未获授权。请重新登录或联系管理员。")
}

export function message(status: number, title: string, text: string) {
  return new Response(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>ChatBI · 清扬账号</title>
    <style>body{font:16px/1.65 system-ui,sans-serif;color:#17213c;background:#f5f7ff;margin:0;display:grid;place-items:center;min-height:100dvh}
    main{background:white;margin:20px;padding:36px;max-width:390px;border:1px solid #dfe5ef;border-radius:20px}
    b{color:#3059e8} h1{font-size:24px;margin:28px 0 12px} p{color:#556683;margin:0 0 28px} a{display:inline-block;background:#3059e8;color:white;border-radius:10px;padding:10px 18px;text-decoration:none}</style>
    </head><body><main><b>ChatBI</b><h1>${title}</h1><p>${text}</p><a href="/auth/login">使用清扬账号登录</a></main></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html;charset=utf-8",
        "Cache-Control": "private, no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
      },
    },
  )
}
