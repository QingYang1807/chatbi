import { Matrix } from "./Pivot"
import { lazy, Suspense } from "react"
import type { Answer } from "../shared/model"
import type { Kind } from "../shared/visual"
import { Donut } from "./Donut"
import { Plot } from "./Plot"

const AdvancedPlot = lazy(() => import("./AdvancedPlot"))
export function Chart(p: { answer: Answer; kind: Kind; small?: boolean; choose?: (label: string) => void }) {
  if (p.answer.pivot && p.kind === "matrix") return <Matrix answer={p.answer} small={p.small} />
  if (p.kind === "pie") return <Donut answer={p.answer} />
  if (p.kind === "line" || p.kind === "bar")
    return <Plot answer={p.answer} style={p.kind} small={p.small} choose={p.choose} />
  if (p.kind === "number") return null
  return (
    <Suspense fallback={<p className="hint">正在绘制图表…</p>}>
      <AdvancedPlot {...p} />
    </Suspense>
  )
}
