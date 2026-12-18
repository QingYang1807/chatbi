import type { Answer } from "../shared/model"
import { statistics } from "../shared/statistics"
import { numeric } from "./client"
export function Statistics({ answer: a }: { answer: Answer }) {
  const s = statistics(a)
  if (!s.correlation && !s.distribution) return null
  return (
    <details className="stats">
      <summary>
        分组统计{s.correlation ? "与相关性" : ""}
        {s.distribution?.outliers.length ? ` · ${s.distribution.outliers.length} 个离群点` : ""}
      </summary>
      {s.correlation && (
        <p>
          {s.correlation.x}与{s.correlation.y}的 Pearson 相关系数为 <b>{numeric(s.correlation.coefficient, 3)}</b>
          ，按 {s.correlation.n} 个同时有值的分组计算。相关性不能证明因果。
        </p>
      )}
      {s.distribution && (
        <>
          <p>
            {a.rows.length} 个分组的中位数为{" "}
            <b>
              {numeric(s.distribution.median)} {a.metric.unit}
            </b>
            ，中间一半落在 {numeric(s.distribution.q1)} 至 {numeric(s.distribution.q3)} 之间。
          </p>
          <p>
            按 1.5 倍四分位距筛查，
            {s.distribution.outliers.length ? (
              <>
                需关注{" "}
                {s.distribution.outliers
                  .slice(0, 5)
                  .map((r) => `${r.label} (${numeric(r.value)})`)
                  .join("、")}
                {s.distribution.outliers.length > 5 ? " 等" : ""}。
              </>
            ) : (
              "未发现离群点。"
            )}
            此方法未校正季节性和趋势。
          </p>
        </>
      )}
    </details>
  )
}
