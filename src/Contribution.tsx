import type { Answer, Plan } from "../shared/model"
import { compareName, numeric } from "./client"

export function Contribution({
  answer,
  onAsk,
}: {
  answer: Answer
  onAsk?: (question: string, plan?: Plan) => void
}) {
  const data = answer.contribution
  const measures = answer.measures
  if (measures?.length) {
    const labels = measures[0].values.map((row) => row.label)
    const amounts = (value: number | null, previous?: number) => (
      <>
        {value === null ? "无记录" : numeric(value)}
        {answer.plan.compare && (
          <div className="hint">
            {compareName(answer)} {previous === undefined ? "—" : numeric(previous)}
          </div>
        )}
      </>
    )
    return (
      <section className="analysis-card" style={{ padding: 16 }}>
        <h3>联合分析</h3>
        <div className="table-wrap details">
          <table>
            <thead>
              <tr>
                <th>{answer.dimension ?? "范围"}</th>
                {measures.map((m) => (
                  <th key={m.metric.id}>
                    {m.metric.label} {m.metric.unit}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {labels.map((label, i) => (
                <tr key={label}>
                  <td>{label}</td>
                  {measures.map((m) => (
                    <td key={m.metric.id}>{amounts(m.values[i].value, m.values[i].previous)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
            {answer.dimension && (
              <tfoot>
                <tr>
                  <th>整体</th>
                  {measures.map((m) => (
                    <th key={m.metric.id}>{amounts(m.total, m.previous)}</th>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        <p className="hint">
          {answer.plan.limit && `按${measures[0].metric.label}排名，整体包括全部匹配记录。`}
          各指标独立汇总。去重人数、平均值和比率按整体口径重算。
        </p>
      </section>
    )
  }
  if (!data) return null
  const field = answer.plan.group
  function drill(label: string) {
    if (!field || !onAsk) return
    onAsk(`只看${label}按月趋势`, {
      ...answer.plan,
      group: undefined,
      limit: undefined,
      order: undefined,
      grain: "month",
      contribution: undefined,
      filters: [...answer.plan.filters.filter((f) => f.field !== field), { field, value: label }],
    })
  }
  const max = Math.max(...data.rows.map((r) => Math.abs(r.delta)), 1)
  const format = (n: number | null) => (n === null ? "无记录" : numeric(n))
  const signed = (n: number) => (n > 0 ? "+" : "") + numeric(n)
  return (
    <section className="analysis-card" style={{ padding: 16 }}>
      <h3>
        按{answer.dimension}拆解 · 净变化 {signed(data.delta)} {answer.metric.unit}
      </h3>
      <p className="hint">
        {data.notice} 合计已核对，差额 {numeric(data.difference)}。
      </p>
      <div className="table-wrap details" style={{ overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>{answer.dimension}</th>
              <th>本期</th>
              <th>{answer.plan.compare === "year" ? "去年同期" : "上一期"}</th>
              <th>增减额</th>
              <th>贡献分布</th>
              {onAsk && <th>追问</th>}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => {
              const width = (Math.abs(r.delta) / max) * 50
              return (
                <tr key={r.label + String(r.other ?? false)}>
                  <td>{r.label}</td>
                  <td>{format(r.current)}</td>
                  <td>{format(r.previous)}</td>
                  <td>{signed(r.delta)}</td>
                  <td>
                    <div
                      aria-hidden="true"
                      style={{
                        position: "relative",
                        minWidth: 100,
                        height: 18,
                        background:
                          "linear-gradient(90deg,transparent calc(50% - .5px),#abb4c3 50%,transparent calc(50% + .5px))",
                      }}
                    >
                      <span
                        style={{
                          position: "absolute",
                          insetBlock: 3,
                          left: `${r.delta < 0 ? 50 - width : 50}%`,
                          width: `${width}%`,
                          borderRadius: 2,
                          background: r.delta < 0 ? "#c35044" : "#2d71db",
                        }}
                      />
                    </div>
                  </td>
                  {onAsk && (
                    <td>
                      {!r.other && r.current !== null && r.label !== "（空值）" && (
                        <button className="btn" type="button" onClick={() => drill(r.label)}>
                          看趋势
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
