import { Download, ExternalLink, Globe } from "lucide-react"
import { useState } from "react"
import type { PublicResult } from "../shared/public"

export function DirectoryAnswer(p: { data: PublicResult; summary: string; csv: () => void }) {
  const data = p.data
  const [selected, choose] = useState("")
  const categories = [...new Set(data.sources.map((s) => s.category || "未分类"))]
    .map((name) => ({
      name,
      matches: data.sources.filter((s) => (s.category || "未分类") === name),
    }))
    .sort((a, b) => b.matches.length - a.matches.length)
  const visible = categories.find((c) => c.name === selected)?.matches ?? data.sources
  const retrieved = new Date(data.fetchedAt)
  return (
    <>
      <div className="response">
        <div className="intelligence">
          <Globe size={18} />
        </div>
        <div>
          <div className="row author">
            <b>ChatBI</b>
            <span className="checked">TradeScope · 数据源发现</span>
          </div>
          <p className="insight">{p.summary}</p>
          <div className="public-attribution">
            <time dateTime={retrieved.toISOString()}>
              检索于 {retrieved.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}
            </time>
          </div>
        </div>
      </div>
      <section className="analysis-card public-answer public-directory">
        <div className="card-head spread">
          <b>公开名录 · {data.sources.length} 个来源</b>
          <button onClick={p.csv} title="导出全部来源及检索时间" aria-label="导出 CSV">
            <Download />
            导出全部
          </button>
        </div>
        <div className="chart-view">
          <p className="hint">各类数量仅统计本次找到的来源，无法据此推算企业总量或市场份额。</p>
          <div className="directory-categories">
            {categories.map((c) => (
              <button
                key={c.name}
                aria-pressed={selected === c.name}
                onClick={() => choose(selected === c.name ? "" : c.name)}
              >
                <span>{c.name}</span>
                <i>
                  <span style={{ width: `${(c.matches.length / data.sources.length) * 100}%` }} />
                </i>
                <strong>{c.matches.length}</strong>
              </button>
            ))}
          </div>
          <div className="spread">
            <h3 aria-live="polite">
              {selected || "全部来源"} · {visible.length}
            </h3>
            {selected && <button onClick={() => choose("")}>查看全部</button>}
          </div>
          <div className="public-details">
            {visible.map((s) => (
              <div key={s.url}>
                <a href={s.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
                  {s.name}
                  <ExternalLink />
                </a>
                <p className="hint">
                  {[new URL(s.url).hostname, s.category, s.market, s.access].filter(Boolean).join(" · ")}
                </p>
                {s.note && <p>{s.note}</p>}
                {s.example && (
                  <p>
                    <b>收录示例</b>　{s.example}
                  </p>
                )}
              </div>
            ))}
          </div>
          {data.note && <p className="hint public-note">{data.note}</p>}
        </div>
      </section>
    </>
  )
}
