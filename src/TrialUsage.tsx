import { useEffect, useState } from "react"
import { api } from "./client"
import type { PilotUsage } from "../shared/session"

const plans = { free: "基础试点", team: "团队试点", cancelled: "已取消" }
type ModelUsage = {
  limits: { dailyCalls: number; dailyCost: number; context: number; allowRemote: boolean }
  calls: number
  cost: number
  tokens: number
}

export function TrialUsage() {
  const [data, set] = useState<PilotUsage>()
  const [model, setModel] = useState<ModelUsage>()
  const [modelError, setModelError] = useState("")
  const [error, report] = useState("")
  const [busy, wait] = useState(false)
  useEffect(() => {
    api<PilotUsage>("usage")
      .then(set)
      .catch((e: Error) => report(e.message))
    api<ModelUsage>("model-usage")
      .then(setModel)
      .catch((e: Error) => setModelError(e.message))
  }, [])
  if (!data) return <p className={error ? "error" : "hint"}>{error || "正在加载用量…"}</p>
  const rows = [
    ["当月首次问数成功", data.first ? `${data.firstSuccess} / ${data.first} 人` : "暂无记录"],
    ["查询耗时 P50 / P95", data.p50 === null ? "暂无记录" : `${data.p50} / ${data.p95} 毫秒`],
    ["失败退还", data.failed],
    ["纠错 / 复用", `${data.correction} / ${data.reuse}`],
    [
      "成功问数平均模型成本（元）",
      data.used && data.used === data.knownCosts
        ? (data.costMicros / data.used / 1000000).toFixed(6)
        : "成本数据不足",
    ],
  ]
  return (
    <div className="stack pilot-usage">
      <div className="spread">
        <h3>{plans[data.plan]}</h3>
        <span className="hint">{data.source}</span>
      </div>
      <div className="panel stack">
        <div className="spread">
          <b>{data.period} · 问数</b>
          <strong>
            {data.used} / {data.limit} 次
          </strong>
        </div>
        <progress
          value={Math.min(data.used + data.pending, data.limit)}
          max={Math.max(1, data.limit)}
          aria-label="已用问数额度"
        />
        <p className="hint">
          已预留 {data.pending} 次 · 剩余 {data.remaining} 次 · 每月按 UTC 重置
        </p>
        {data.nearLimit && (
          <p role="status" className="error">
            {data.remaining ? "额度即将用完。" : "额度已用完。"}历史与导出仍可使用。
          </p>
        )}
      </div>
      {model ? (
        <section className="panel stack" aria-label="模型预算">
          <div className="spread">
            <b>今日模型预算</b>
            <span className="hint">{model.limits.allowRemote ? "允许远程模型" : "仅限本地模型"}</span>
          </div>
          <dl className="stack">
            <div className="spread">
              <dt>模型调用</dt>
              <dd>
                {model.calls} / {model.limits.dailyCalls} 次
              </dd>
            </div>
            <div className="spread">
              <dt>预估费用</dt>
              <dd>
                ¥{model.cost.toFixed(6)} / ¥{model.limits.dailyCost}
              </dd>
            </div>
            <div className="spread">
              <dt>累计用量</dt>
              <dd>{model.tokens.toLocaleString("zh-CN")} tokens</dd>
            </div>
          </dl>
          <p className="hint">
            单次上下文上限 {model.limits.context.toLocaleString("zh-CN")} tokens。按 UTC
            每日重置，费用为人民币估算，含预留。
          </p>
        </section>
      ) : (
        <p className={modelError ? "error" : "hint"}>{modelError || "正在加载模型预算…"}</p>
      )}
      <dl className="stack">
        {rows.map((row) => (
          <div key={row[0]} className="spread">
            <dt>{row[0]}</dt>
            <dd>{row[1]}</dd>
          </div>
        ))}
      </dl>
      <p className="hint">首次问数按用户和自然月统计。成本只统计服务端记录的模型费用，不含基础设施。</p>
      <p className="hint">基础试点每月 100 次，团队试点 2,000 次。更高额度请联系部署管理员，未接入真实支付。</p>
      {data.sandbox && (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault()
            report("")
            wait(true)
            const plan = new FormData(event.currentTarget).get("plan")
            api<PilotUsage>("usage/plan", { id: crypto.randomUUID(), sequence: data.sequence + 1, plan })
              .then(set)
              .catch((e: Error) => report(e.message))
              .finally(() => wait(false))
          }}
        >
          <label>
            本地沙箱 · 不收费
            <select name="plan" defaultValue={data.plan}>
              <option value="free">基础试点</option>
              <option value="team">团队试点</option>
              <option value="cancelled">取消试点，停止新问数</option>
            </select>
          </label>
          <button className="btn" type="submit" disabled={busy}>
            模拟套餐变更
          </button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
