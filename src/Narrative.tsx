import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Check, Copy, Download } from "lucide-react"
import { useState } from "react"
import type { Answer } from "../shared/model"
import { download } from "./client"

export default function Narrative({ answer: a }: { answer: Answer }) {
  const [done, set] = useState(false)
  const note = a.narrative
  if (!note) return null
  const evidence = note.evidence ?? []
  const text = [note.markdown, ...evidence.map((f, i) => `[F${i + 1}] ${f}`)].join("\n\n")
  return (
    <section className="analysis-text">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img", "a", "input"]} unwrapDisallowed>
        {note.markdown}
      </Markdown>
      {evidence.length > 0 && (
        <details>
          <summary>核对分析依据 · {evidence.length} 条</summary>
          {evidence.map((f, i) => (
            <p key={f}>
              <b>[F{i + 1}]</b> {f}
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
