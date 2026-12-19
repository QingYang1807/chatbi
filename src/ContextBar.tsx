import { GitBranch, Globe, Undo2, X, History } from "lucide-react"
import type { Dataset, Entry, ConversationNode } from "../shared/app"
import type { Plan } from "../shared/model"

export function fieldName(data: Dataset, ref: string) {
  const [table, id] = ref.split(".")
  return data.model.tables.find((t) => t.id === table)?.fields.find((f) => f.id === id)?.label ?? ref
}

export function ContextBar(p: {
  data: Dataset
  base?: Entry
  editing?: Entry
  undo?: () => void
  history?: () => void
  cancel: () => void
  submit: (question: string, plan: Plan) => void
}) {
  const plan =
    p.base?.answer.publicData ||
    p.base?.answer.narrative?.kind === "chat" ||
    p.base?.answer.ontology?.kind === "explanation"
      ? undefined
      : p.base?.answer.plan
  const group = plan?.grain
    ? { day: "按日", week: "按周", month: "按月", year: "按年" }[plan.grain]
    : plan?.group
      ? fieldName(p.data, plan.group)
      : ""
  return (
    <div className="context-line">
      {p.editing && (
        <button className="editing" onClick={p.cancel} title="退出编辑">
          <GitBranch />
          编辑并另起分支
          <X />
        </button>
      )}
      {p.undo && (
        <button title="撤销到上一问" aria-label="撤销" onClick={p.undo}>
          <Undo2 />
          撤销
        </button>
      )}
      {p.history && (
        <button title="对话分支" aria-label="对话分支" onClick={p.history}>
          <History />
          分支
        </button>
      )}
      {p.base?.answer.publicData && (
        <span>
          <Globe />
          {p.base.answer.publicData.query.label} ·{" "}
          {p.base.answer.publicData.query.provider === "tradescope"
            ? "TradeScope"
            : p.base.answer.publicData.series.map((s) => s.label).join("、")}
        </span>
      )}
      {plan && (
        <>
          <span>{p.base?.answer.metric.label}</span>
          {plan.start && (
            <button
              aria-label="移除日期"
              title={`${plan.start} 至 ${plan.end}`}
              onClick={() =>
                p.submit("全部日期", {
                  ...plan,
                  start: undefined,
                  end: undefined,
                  relative: undefined,
                  compare: undefined,
                  contribution: undefined,
                  rankBy: undefined,
                  direction: undefined,
                  drivers: undefined,
                })
              }
            >
              {plan.relative || `${plan.start} — ${plan.end}`}
              <X />
            </button>
          )}
          {plan.filters.map((f) => {
            const label = fieldName(p.data, f.field)
            return (
              <button
                key={f.field}
                title={label}
                aria-label={`移除${label}`}
                onClick={() =>
                  p.submit(`去掉${label}限制`, {
                    ...plan,
                    filters: plan.filters.filter((v) => v.field !== f.field),
                  })
                }
              >
                {String(f.value ?? "空值")}
                <X />
              </button>
            )
          })}
          {group && (
            <button
              aria-label="移除分组"
              onClick={() =>
                p.submit("取消分组", {
                  ...plan,
                  group: undefined,
                  pivot: undefined,
                  grain: undefined,
                  order: undefined,
                  limit: undefined,
                  contribution: undefined,
                  rankBy: undefined,
                  direction: undefined,
                  drivers: undefined,
                })
              }
            >
              {group}
              <X />
            </button>
          )}
          {plan.pivot && (
            <button aria-label="移除交叉维度" onClick={() => p.submit("取消透视", { ...plan, pivot: undefined })}>
              × {fieldName(p.data, plan.pivot)}
              <X />
            </button>
          )}
          {plan.compare && (
            <button
              aria-label="移除对比"
              onClick={() =>
                p.submit("取消时间对比", {
                  ...plan,
                  compare: undefined,
                  contribution: undefined,
                  drivers: undefined,
                  rankBy: undefined,
                  direction: undefined,
                })
              }
            >
              {plan.compare === "year" ? "同比" : "环比"}
              <X />
            </button>
          )}
        </>
      )}
    </div>
  )
}

export function Branches(p: { nodes: ConversationNode[]; active?: string; select: (id: string) => void }) {
  const sequence = new Map(p.nodes.map((n, i) => [n.id, i + 1]))
  return (
    <div className="stack">
      <p className="hint">选择任意一问接着分析，原来的回答和其他分支都会保留。</p>
      <div className="branch-list">
        {p.nodes.map((n, i) => (
          <button key={n.id} aria-current={n.id === p.active} onClick={() => p.select(n.id)}>
            <span>{i + 1}</span>
            <strong>{n.question}</strong>
            <small>
              {n.parent ? `承接第 ${sequence.get(n.parent)} 问` : "起点"} · v{n.version}
            </small>
          </button>
        ))}
      </div>
    </div>
  )
}

export function difference(data: Dataset, prev: Entry, next: Entry) {
  const a = prev.answer.plan
  const b = next.answer.plan
  const changes = [
    prev.answer.metric.label !== next.answer.metric.label && next.answer.metric.label,
    (a.start !== b.start || a.end !== b.end) &&
      (b.relative || (b.start && `${b.start} 至 ${b.end}`) || "全部日期"),
    ...a.filters
      .filter((f) => !b.filters.some((v) => v.field === f.field))
      .map((f) => `取消${fieldName(data, f.field)}`),
    ...b.filters
      .filter((f) => !a.filters.some((v) => v.field === f.field && v.value === f.value))
      .map((f) => `${fieldName(data, f.field)} ${f.value ?? "空值"}`),
    (a.group !== b.group || a.grain !== b.grain) &&
      (b.group
        ? `按${fieldName(data, b.group)}`
        : b.grain
          ? { day: "按日", week: "按周", month: "按月", year: "按年" }[b.grain]
          : "汇总"),
    a.pivot !== b.pivot && (b.pivot ? `交叉查看${fieldName(data, b.pivot)}` : "取消交叉维度"),
    a.compare !== b.compare && (b.compare === "year" ? "同比" : b.compare ? "环比" : "取消对比"),
    (a.limit !== b.limit || a.order !== b.order) &&
      (b.order ? (b.order === "asc" ? "升序" : "降序") + (b.limit ? `前 ${b.limit}` : "") : "默认排序"),
  ].filter(Boolean)
  return changes.join(" · ")
}
