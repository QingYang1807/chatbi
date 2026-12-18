import type { Answer } from "./model"

export function statistics(a: Answer) {
  const measures = a.measures
  const pairs =
    measures && measures.length >= 2
      ? measures[0].values.flatMap((r, i) => {
          const other = measures[1].values[i]
          return r.value !== null && other?.label === r.label && other.value !== null
            ? [{ x: r.value, y: other.value }]
            : []
        })
      : []
  const n = pairs.length
  const meanX = pairs.reduce((sum, p) => sum + p.x, 0) / n
  const meanY = pairs.reduce((sum, p) => sum + p.y, 0) / n
  const varianceX = pairs.reduce((sum, p) => sum + (p.x - meanX) ** 2, 0)
  const varianceY = pairs.reduce((sum, p) => sum + (p.y - meanY) ** 2, 0)
  const product = pairs.reduce((sum, p) => sum + (p.x - meanX) * (p.y - meanY), 0)
  const coefficient =
    n >= 3 && varianceX > 0 && varianceY > 0 ? product / Math.sqrt(varianceX * varianceY) : undefined
  const correlation =
    coefficient !== undefined && Number.isFinite(coefficient) && measures
      ? {
          n,
          coefficient: Math.min(1, Math.max(-1, coefficient)),
          x: measures[0].metric.label,
          y: measures[1].metric.label,
        }
      : undefined
  if (!a.dimension || a.rows.length < 8 || a.plan.limit || a.ranking) return { correlation }
  const sorted = a.rows.map((r) => r.value).sort((x, y) => x - y)
  function quantile(p: number) {
    const index = (sorted.length - 1) * p
    const low = Math.floor(index)
    return sorted[low] + (index - low) * (sorted[Math.ceil(index)] - sorted[low])
  }
  const q1 = quantile(0.25)
  const q3 = quantile(0.75)
  const iqr = q3 - q1
  const outliers = a.rows.filter((r) => r.value < q1 - 1.5 * iqr || r.value > q3 + 1.5 * iqr)
  return { correlation, distribution: { q1, median: quantile(0.5), q3, outliers } }
}
