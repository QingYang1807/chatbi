import { Check, Copy, Download } from "lucide-react"
import { useId, useRef, useState } from "react"
import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { inlineText } from "../shared/brief"
import type { Answer } from "../shared/model"
import { download } from "./client"

export default function Narrative({ answer: a }: { answer: Answer }) {
  const [done, set] = useState(false)
  const panel = useRef<HTMLDetailsElement>(null)
  const panelId = useId()
  const note = a.narrative
  if (!note) return null
  const evidence = note.evidence ?? []
  const references = evidence.map((value, i) => ({ fact: i + 1, value }))
  const text = [
    note.markdown,
    a.warning && inlineText(a.warning),
    (a.cuts?.length ?? 0) > 1 && "各维度独立核对同一笔净变化，不能跨维度加总。",
    ...references.map((r) => `[F${r.fact}] ${inlineText(r.value)}`),
    ...(a.publicData?.sources.map((s) => `${inlineText(s.name)}　${s.url}`) ?? []),
    a.publicData && `抓取时间　${new Date(a.publicData.fetchedAt).toISOString()}`,
  ]
    .filter(Boolean)
    .join("\n\n")
  function inspect(fact: number) {
    if (!panel.current) return
    panel.current.open = true
    const row = panel.current.querySelector<HTMLElement>(`[data-fact="${fact}"]`)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: "center" })
  }
  return (
    <section className="analysis-text">
      {note.findings ? (
        <div className="brief">
          {note.findings.map((item) => (
            <div className="finding" key={item.fact}>
              <p>
                <button
                  className="fact-ref"
                  aria-label={`核对依据 F${item.fact}`}
                  aria-controls={panelId}
                  onClick={() => inspect(item.fact)}
                >
                  F{item.fact}
                </button>
                {evidence[item.fact - 1]}
              </p>
              {item.hypothesis && (
                <p>
                  <b>待验证假设</b>
                  {item.hypothesis}
                </p>
              )}
              {item.action && (
                <p>
                  <b>验证方法</b>
                  {item.action}
                </p>
              )}
            </div>
          ))}
        </div>
      ) : (
        <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img", "a", "input"]} unwrapDisallowed>
          {note.markdown}
        </Markdown>
      )}
      {evidence.length > 0 && (
        <details ref={panel} id={panelId}>
          <summary>核对分析依据 · {evidence.length} 条</summary>
          {references.map((r) => (
            <p key={r.fact} data-fact={r.fact} tabIndex={-1}>
              <b>[F{r.fact}]</b> {r.value}
            </p>
          ))}
        </details>
      )}
      <div className="row note-tools">
        <span>
          {a.usage?.model} · {((a.usage?.elapsedMs ?? 0) / 1000).toFixed(1)} 秒
        </span>
        <button
          title="复制回答"
          onClick={() =>
            navigator.clipboard
              .writeText(text)
              .then(() => set(true))
              .catch(() => set(false))
          }
        >
          {done ? <Check /> : <Copy />}
          {done ? "已复制" : "复制"}
        </button>
        <button
          title="导出 Markdown"
          onClick={() => download(`${a.title}.md`, text, "text/markdown;charset=utf-8")}
        >
          <Download />
          导出
        </button>
      </div>
    </section>
  )
}
