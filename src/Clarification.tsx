import { RotateCcw, X } from "lucide-react"

export function Clarification(p: {
  message: string
  choices: string[]
  select: (q: string) => void
  dismiss: () => void
  retry?: () => void
}) {
  return (
    <div className="recovery resolution" role="alert">
      <div className="spread">
        <span>{p.message}</span>
        <button className="icon-btn" aria-label="清除提示" onClick={p.dismiss}>
          <X />
        </button>
      </div>
      {p.choices.length > 0 ? (
        <div className="row">
          {p.choices.map((q) => (
            <button key={q} className="btn" onClick={() => p.select(q)}>
              {q}
            </button>
          ))}
        </div>
      ) : (
        p.retry && (
          <button className="retry" onClick={p.retry}>
            <RotateCcw />
            重试
          </button>
        )
      )}
    </div>
  )
}
