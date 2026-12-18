import { useEffect, useState } from "react"
import { api } from "./client"

type ModelUsage = {
  limits: { dailyCalls: number; dailyCost: number; context: number; allowRemote: boolean }
  calls: number
  cost: number
  tokens: number
  canEnableRemote: boolean
}

export function ModelBudget() {
  const [model, setModel] = useState<ModelUsage>()
  const [error, report] = useState("")
  const [saving, save] = useState(false)
  useEffect(() => {
    api<ModelUsage>("model-usage")
      .then(setModel)
      .catch((e: Error) => report(e.message))
  }, [])
  if (!model) return <p className={error ? "error" : "hint"}>{error || "正在加载模型预算…"}</p>
  const remote = model.limits.allowRemote
  function toggle() {
    save(true)
    report("")
    api<ModelUsage>("model-usage", { allowRemote: !remote })
      .then(() => window.location.reload())
      .catch((e: Error) => {
        report(e.message)
        save(false)
      })
  }
  return (
    <section className="panel stack" aria-label="模型预算">
      <div className="spread">
        <b>今日模型预算</b>
        <span className="hint">{remote ? "允许远程模型" : "仅限本地模型"}</span>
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
      <div className="spread">
        <b>空间远端模型</b>
        <button
          type="button"
          className="btn"
          role="switch"
          aria-label="允许空间使用远端模型"
          aria-checked={remote}
          aria-describedby="remote-policy"
          disabled={saving || (!remote && !model.canEnableRemote)}
          onClick={toggle}
        >
          {saving ? "正在更新…" : remote ? "关闭远端模型" : "开启远端模型"}
        </button>
      </div>
      <p className="hint" id="remote-policy">
        {remote || model.canEnableRemote
          ? "开启后，空间成员的问题和获授权的业务上下文可能发送到已配置的远端服务。关闭后仍可本地问数。更改会刷新页面，对后续请求生效。"
          : "部署管理员尚未开放远端模型或可用预算。当前空间仍可使用本地分析。"}
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  )
}
