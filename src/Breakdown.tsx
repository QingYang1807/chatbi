import type { Answer, Plan } from "../shared/model"
import { ArrowUpRight } from "lucide-react"
import { numeric } from "./client"

export function Breakdown(p: { answer: Answer; ask?: (q: string, plan: Plan) => void }) {
  const a = p.answer
  if (!a.cuts?.length) return null
  return (
    <section className="breakdown">
      <h3>从不同维度看净变化</h3>
      <p className="hint">各维度独立核对同一笔净变化，不能跨维度加总。单位为{a.metric.unit || "指标原单位"}。</p>
      <div>
        {a.cuts.map((c) => {
          const bound = Math.max(...c.items.map((i) => Math.abs(i.delta)), 1)
          return (
            <article key={c.plan.group}>
              <header>
                <b>{c.name}</b>
                {p.ask && (
                  <button onClick={() => p.ask?.(`按${c.name}查看变化贡献`, c.plan)}>
                    展开
                    <ArrowUpRight />
                  </button>
                )}
              </header>
              {c.items.map((i) => (
                <div key={i.other ? "other" : `item-${i.label}`}>
                  <span>{i.label}</span>
                  <b>
                    {i.delta > 0 ? "+" : ""}
                    {numeric(i.delta)}
                  </b>
                  <i>
                    <em
                      style={{
                        width: `${(Math.abs(i.delta) / bound) * 50}%`,
                        background: i.delta < 0 ? "#d56269" : "#0ea683",
                        left: i.delta < 0 ? "auto" : "50%",
                        right: i.delta < 0 ? "50%" : "auto",
                      }}
                    />
                  </i>
                </div>
              ))}
            </article>
          )
        })}
      </div>
    </section>
  )
}
