import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

const events = z.object({
  type: z.string(),
  item: z.object({ type: z.string(), text: z.string().optional() }).optional(),
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }).optional(),
})
let active = 0

// A single-use Responses endpoint strips local metadata and never forwards CLI tools or credentials.
export async function codex(args: {
  bin: string
  url: string
  model: string
  headers: Record<string, string>
  instructions: string
  prompt: string
  limit: number
  signal: AbortSignal
}) {
  if (active >= 2) throw new Error("Codex 正在处理其他分析，请稍后重试或切换 API。")
  const dir = await mkdtemp(join(tmpdir(), "chatbi-"))
  const ticket = crypto.randomUUID()
  let called = false
  let upstream = 0
  const proxy = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    maxRequestBodySize: 1024 * 1024,
    async fetch(req) {
      if (
        req.headers.get("authorization") !== `Bearer ${ticket}` ||
        req.method !== "POST" ||
        new URL(req.url).pathname !== "/v1/responses" ||
        called
      )
        return new Response(null, { status: 403 })
      called = true
      const request = z.object({ input: z.array(z.unknown()), stream: z.literal(true) }).parse(await req.json())
      const last = z
        .object({
          role: z.literal("user"),
          content: z.array(z.object({ type: z.literal("input_text"), text: z.string() })),
        })
        .parse(request.input.at(-1))
      if (!last.content.some((c) => c.text.trim() === args.prompt.trim()))
        return new Response(null, { status: 400 })
      const response = await fetch(`${args.url}/responses`, {
        method: "POST",
        redirect: "error",
        headers: args.headers,
        signal: args.signal,
        body: JSON.stringify({
          model: args.model,
          stream: true,
          store: false,
          instructions: args.instructions,
          input: [last],
          tools: [],
          reasoning: { effort: "low" },
          max_output_tokens: args.limit,
        }),
      })
      upstream = response.status
      if (!response.ok) return new Response(null, { status: response.status })
      return new Response(response.body, { headers: { "content-type": "text/event-stream" } })
    },
    error() {
      return new Response(null, { status: 502 })
    },
  })
  active++
  try {
    const proc = Bun.spawn({
      cmd: [
        args.bin,
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--disable",
        "shell_tool",
        "--disable",
        "apps",
        "--disable",
        "plugins",
        "--disable",
        "multi_agent",
        "-c",
        'web_search="disabled"',
        "-c",
        'approval_policy="never"',
        "-c",
        'model_provider="chatbi"',
        "-c",
        `model_providers.chatbi={name="ChatBI",base_url="http://127.0.0.1:${proxy.port}/v1",env_key="CHATBI_TICKET",wire_api="responses",request_max_retries=0,stream_max_retries=0}`,
        "-m",
        args.model,
        "-",
      ],
      cwd: dir,
      env: {
        HOME: dir,
        CODEX_HOME: dir,
        PATH: "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin",
        CHATBI_TICKET: ticket,
      },
      stdin: new Blob([args.prompt]),
      stdout: "pipe",
      stderr: "ignore",
      signal: args.signal,
      killSignal: "SIGKILL",
    })
    const [exit, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    if (exit !== 0 || upstream !== 200)
      throw new Error(
        `Codex 未能完成请求（${upstream || (called ? "转发失败" : "连接失败")}），请重试或切换 API。`,
      )
    const items = output
      .trim()
      .split("\n")
      .map((line) => events.parse(JSON.parse(line)))
    const reply = items.findLast((e) => e.type === "item.completed" && e.item?.type === "agent_message")?.item
      ?.text
    const usage = items.find((e) => e.type === "turn.completed")?.usage
    if (!reply || !usage) throw new Error("Codex 未返回完整结果，请重试。")
    return { text: reply, tokens: usage.input_tokens + usage.output_tokens }
  } finally {
    active--
    proxy.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
}
