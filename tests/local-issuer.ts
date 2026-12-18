import { generateKeyPairSync, sign, createHash } from "node:crypto"

const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url")

export function localIssuer(site?: string) {
  const visits: string[] = []
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const jwk = { ...key.publicKey.export({ format: "jwk" }), kid: "fixture", use: "sig", alg: "RS256" }
  const issued = new Map<
    string,
    { subject: string; nonce: string | null; challenge: string | null; callback: string }
  >()
  function authorize(url: URL, subject: string) {
    const params = url.searchParams
    const callback = params.get("redirect_uri") ?? ""
    const code = crypto.randomUUID()
    issued.set(code, { subject, nonce: params.get("nonce"), challenge: params.get("code_challenge"), callback })
    const target = new URL(callback)
    target.searchParams.set("code", code)
    target.searchParams.set("state", params.get("state") ?? "")
    return target
  }
  const client = "qingyang-chatbi-test"
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req): Promise<Response> {
      const url = new URL(req.url)
      const issuer = `${url.origin}/realms/qingyang`
      if (url.pathname === "/realms/qingyang/.well-known/openid-configuration")
        return Response.json({
          issuer,
          authorization_endpoint: `${url.origin}/authorize`,
          token_endpoint: `${url.origin}/token`,
          jwks_uri: `${url.origin}/keys`,
          end_session_endpoint: `${url.origin}/logout`,
          id_token_signing_alg_values_supported: ["RS256"],
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
        })
      if (url.pathname === "/keys") return Response.json({ keys: [jwk] })
      if (
        site &&
        url.pathname === "/authorize" &&
        url.searchParams.get("redirect_uri") === `${site}/auth/callback`
      ) {
        visits.push(url.pathname)
        return Response.redirect(authorize(url, "browser"))
      }
      if (
        site &&
        url.pathname === "/logout" &&
        url.searchParams.get("post_logout_redirect_uri") === `${site}/auth/logged-out`
      ) {
        visits.push(url.pathname)
        return Response.redirect(`${site}/auth/logged-out`)
      }
      if (url.pathname !== "/token" || req.method !== "POST") return new Response(null, { status: 404 })
      const body = new URLSearchParams(await req.text())
      const code = body.get("code") ?? ""
      const record = issued.get(code)
      issued.delete(code)
      const proof = createHash("sha256")
        .update(body.get("code_verifier") ?? "")
        .digest("base64url")
      if (
        !record ||
        record.challenge !== proof ||
        record.callback !== body.get("redirect_uri") ||
        decodeURIComponent(atob(req.headers.get("Authorization")?.slice(6) ?? "")) !==
          `${client}:test-only-identity-value`
      )
        return Response.json({ error: "invalid_grant" }, { status: 400 })
      const sub = record.subject
      const iat = Math.floor(Date.now() / 1000)
      const claims = {
        sub,
        iat,
        exp: iat + (sub === "expired" ? -1200 : 300),
        aud: sub === "wrong-audience" ? "another" : client,
        iss: sub === "wrong-issuer" ? url.origin : issuer,
        nonce: sub === "wrong-nonce" ? "unexpected" : record.nonce,
        name: "已登录成员",
        email: "same@example.test",
        email_verified: true,
      }
      const signingInput = `${encode({ kid: "fixture", alg: "RS256" })}.${encode(claims)}`
      const signature = sign("sha256", Buffer.from(signingInput), key.privateKey)
      if (sub === "bad-signature") signature[0] ^= 1
      return Response.json({
        access_token: "fixture",
        token_type: "Bearer",
        id_token: `${signingInput}.${signature.toString("base64url")}`,
      })
    },
  })
  return { server: provider, issuer: `${provider.url.origin}/realms/qingyang`, authorize, visits }
}
