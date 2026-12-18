import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { api } from "../server/api"
import { authorizeBudget, budgetUsage, setBudget } from "../server/budget"
import type { Session } from "../shared/session"

const limits = { allowRemote: true, dailyCost: 2, dailyCalls: 20, context: 8192 }
const isolated = {
  CHATBI_MODEL_LIMITS: JSON.stringify(limits),
  CHATBI_MODEL_URL: "https://models.example.test/v1",
  CHATBI_MODEL: "private-test",
  CHATBI_MODEL_MAX_PER_MILLION: "0.81",
}

test("only space owners may disable and restore remote use without raising deployment or tenant budgets", async () => {
  using db = new Database(":memory:", { strict: true })
  const saved = Object.keys(isolated).map((key) => [key, Bun.env[key]] as const)
  Object.assign(Bun.env, isolated)
  try {
    const route = api(db)
    async function client(name: string) {
      const initial = await route(new Request("http://localhost/api/auth/session"))
      const login = await route(
        new Request("http://localhost/api/auth/register", {
          method: "POST",
          headers: {
            cookie: initial.headers.get("set-cookie")?.split(";")[0] ?? "",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ email: `${name}@example.test`, password: "local-model-policy", name }),
        }),
      )
      const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? ""
      return async (path: string, body?: unknown, expected = 200) => {
        const result = await route(
          new Request(`http://localhost/api/${path}`, {
            method: body ? "POST" : "GET",
            headers: { cookie, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
        )
        expect(result.status, `${path} expected ${expected}`).toBe(expected)
        return result.json()
      }
    }
    const admin = await client("admin")
    const editor = await client("editor")
    const team: Session = await admin("spaces/create", { name: "用量测试" })
    const space = team.space.id
    await editor("spaces/join", await admin("spaces/invite", { role: "editor" }))
    await editor("model-usage", undefined, 403)
    await editor("model-usage", { allowRemote: false }, 403)
    setBudget(space, { ...limits, dailyCalls: 7, context: 4000 }, db)
    const estimate = { remote: true, model: "fixture", tokens: 80, cost: 0.2 }
    authorizeBudget(space, estimate, db).finish({
      ...estimate,
      costSource: "fixture",
      status: "ok",
      elapsedMs: 23,
    })
    expect(await admin("model-usage")).toMatchObject({ canEnableRemote: true, calls: 1, tokens: 80, cost: 0.2 })
    await admin("model-usage", { allowRemote: true, dailyCalls: 300 }, 400)
    const off = await admin("model-usage", { allowRemote: false })
    expect(off).toMatchObject({ limits: { allowRemote: false }, calls: 1 })
    expect(() => authorizeBudget(space, estimate, db)).toThrow()
    expect(budgetUsage("unrelated", db).limits.allowRemote).toBe(true)
    const on = await admin("model-usage", { allowRemote: true })
    expect(on.limits).toEqual({ ...limits, context: 4000, dailyCalls: 7 })
    expect(on.calls).toBe(1)
    Bun.env.CHATBI_MODEL_LIMITS = JSON.stringify({
      allowRemote: false,
      context: 1000,
      dailyCalls: 2,
      dailyCost: 1,
    })
    expect(budgetUsage(space, db).limits).toEqual({
      allowRemote: false,
      context: 1000,
      dailyCalls: 2,
      dailyCost: 1,
    })
    expect(() => authorizeBudget(space, estimate, db)).toThrow()
    expect((await admin("model-usage")).canEnableRemote).toBe(false)
    await admin("model-usage", { allowRemote: true }, 403)
    const events = await admin("spaces/audit")
    expect(events.events.map((e: { action: string }) => e.action)).toContain("关闭空间远端模型")
    expect(events.events.map((e: { action: string }) => e.action)).toContain("开启空间远端模型")
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete Bun.env[key]
      else Bun.env[key] = value
    }
  }
})
