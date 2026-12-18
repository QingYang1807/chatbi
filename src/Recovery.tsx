import { useState } from "react"
import { api } from "./client"

export function Recovery({ guest }: { guest: boolean }) {
  const [code, save] = useState("")
  const [error, report] = useState("")
  const [saved, done] = useState(false)
  const [busy, wait] = useState(false)
  return (
    <details className="panel account-recovery">
      <summary>{guest ? "已有恢复码，重置密码" : "账号安全与恢复码"}</summary>
      <form
        className="stack"
        method="post"
        onSubmit={(event) => {
          event.preventDefault()
          const form = event.currentTarget
          const data = Object.fromEntries(new FormData(form))
          report("")
          save("")
          done(false)
          if (guest && data.password !== data.confirm) return report("两次密码输入不一致。")
          wait(true)
          api<{ code?: string }>(guest ? "auth/recover" : "auth/recovery-key", data)
            .then((result) => {
              form.reset()
              done(true)
              save(result.code ?? "")
            })
            .catch((e: Error) => report(e.message))
            .finally(() => wait(false))
        }}
      >
        <p className="hint">
          {guest
            ? "重置后所有设备退出，恢复码失效。请在上方使用新密码登录。"
            : "生成后请离线保存。新码会立即替换旧码，无恢复码时无法自助找回账号。"}
        </p>
        {guest && (
          <>
            <label>
              注册邮箱
              <input type="email" name="email" required autoComplete="username" />
            </label>
            <label>
              一次性恢复码
              <input name="code" required autoComplete="off" />
            </label>
          </>
        )}
        <label>
          {guest ? "新密码" : "当前密码"}
          <input
            type="password"
            name="password"
            autoComplete={guest ? "new-password" : "current-password"}
            required
            minLength={10}
            maxLength={128}
          />
        </label>
        {guest && (
          <label>
            重复新密码
            <input
              type="password"
              name="confirm"
              autoComplete="new-password"
              required
              minLength={10}
              maxLength={128}
            />
          </label>
        )}
        <button className="btn" type="submit" disabled={busy}>
          {guest ? "确认重置密码" : "生成新的恢复码"}
        </button>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {saved && guest && (
          <p role="status" className="success">
            密码已更新，请重新登录。
          </p>
        )}
        {code && (
          <label>
            恢复码（仅显示一次）
            <input readOnly value={code} onFocus={(e) => e.currentTarget.select()} />
          </label>
        )}
      </form>
    </details>
  )
}
