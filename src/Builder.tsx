import { useState } from "react"
import { Play, Plus, X } from "lucide-react"
import type { Model, Plan } from "../shared/model"

export function Builder(p: { model: Model; plan?: Plan; submit: (title: string, plan: Plan) => void }) {
  const model = p.model
  const [metric, setMetric] = useState(p.plan?.metric ?? model.metrics[0].id)
  const [dimension, group] = useState(p.plan?.grain ? `@${p.plan.grain}` : (p.plan?.group ?? ""))
  const [column, setColumn] = useState(p.plan?.pivot ?? "")
  const [compare, change] = useState(p.plan?.compare ?? "")
  const [start, from] = useState(p.plan?.start ?? "")
  const [end, to] = useState(p.plan?.end ?? "")
  const [filters, setFilters] = useState(
    () => p.plan?.filters.map((f) => ({ ...f, id: crypto.randomUUID() })) ?? [],
  )
  const [order, sort] = useState(p.plan?.order ?? "")
  const [top, setTop] = useState(p.plan?.limit ? String(p.plan.limit) : "")
  const selected = model.metrics.find((m) => m.id === metric) ?? model.metrics[0]
  const table = model.tables.find((t) => t.id === selected.table)
  const dates = table?.fields.some((f) => f.type === "date")
  const groups = model.tables.flatMap((t) =>
    t.fields
      .filter((f) => f.type === "text")
      .map((f) => ({ label: f.label, id: `${t.id}.${f.id}`, table: t.label })),
  )
  const grain = dimension.startsWith("@") ? (dimension.slice(1) as Plan["grain"]) : undefined
  const periods = { day: "日", week: "周", month: "月", year: "年" }
  const single = metric !== p.plan?.metric || !(p.plan?.measures || p.plan?.contribution)
  const pivot = single && dimension && column && column !== dimension ? column : undefined
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        const plan: Plan = {
          metric,
          relative: dates && start === p.plan?.start && end === p.plan?.end ? p.plan.relative : undefined,
          ...(metric === p.plan?.metric
            ? {
                measures: p.plan.measures,
                ratio: p.plan.ratio,
                contribution: compare && dimension && !grain ? p.plan.contribution : undefined,
              }
            : {}),
          group: grain ? undefined : dimension || undefined,
          grain,
          pivot,
          filters: filters.filter((f) => f.field).map((f) => ({ field: f.field, value: f.value })),
          start: (dates && start) || undefined,
          end: (dates && end) || undefined,
          compare: dates && compare ? (compare === "previous" ? "previous" : "year") : undefined,
          limit: top && dimension && !pivot ? Number(top) : undefined,
          order:
            !dimension || pivot
              ? undefined
              : order === "asc"
                ? "asc"
                : order === "desc" || top
                  ? "desc"
                  : undefined,
        }
        const title = [
          plan.start && `${plan.start} 至 ${plan.end}`,
          ...plan.filters.map((f) => f.value),
          plan.ratio?.label ?? selected.label,
          grain
            ? `按${periods[grain]}趋势`
            : dimension && `按${groups.find((f) => f.id === dimension)?.label}拆分`,
          pivot && `× ${groups.find((g) => g.id === pivot)?.label}`,
          plan.order === "asc" ? "升序" : plan.order && "降序",
          plan.limit && `前 ${top}`,
          plan.compare === "previous" ? "环比" : plan.compare && "同比",
        ]
          .filter(Boolean)
          .join(" ")
        p.submit(title, plan)
      }}
    >
      {p.plan?.metric === metric && (p.plan.ratio || p.plan.measures || p.plan.contribution) && (
        <p className="hint">
          保留当前分析 {p.plan.ratio?.label ?? (p.plan.measures ? "多指标对比" : "变动贡献")}
          。选择其他主指标可切换到普通分析。
        </p>
      )}
      <div className="pair">
        <label>
          业务指标
          <select
            value={metric}
            onChange={(e) => {
              setMetric(e.target.value)
            }}
          >
            {model.metrics.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          分组方式
          <select
            value={dimension}
            onChange={(e) => {
              group(e.target.value)
              if (e.target.value === column || !e.target.value) setColumn("")
            }}
          >
            <option value="">汇总</option>
            {dates &&
              Object.entries(periods).map(([key, label]) => (
                <option key={key} value={`@${key}`}>
                  按{label}趋势
                </option>
              ))}
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.table} · {g.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {dimension && single && (
        <label>
          交叉维度
          <select value={pivot ?? ""} onChange={(e) => setColumn(e.target.value)}>
            <option value="">不交叉</option>
            {groups
              .filter((g) => g.id !== dimension)
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.table} · {g.label}
                </option>
              ))}
          </select>
        </label>
      )}
      {dates && (
        <div className="pair">
          <label>
            开始日期
            <input type="date" value={start} required={!!end} max={end} onChange={(e) => from(e.target.value)} />
          </label>
          <label>
            结束日期
            <input type="date" required={!!start} min={start} value={end} onChange={(e) => to(e.target.value)} />
          </label>
        </div>
      )}
      {filters.map((f, i) => (
        <div className="row" key={f.id}>
          <div className="pair" style={{ flex: 1 }}>
            <label>
              筛选字段 {i + 1}
              <select
                required
                value={f.field}
                onChange={(e) =>
                  setFilters(
                    filters.map((item) =>
                      item.id === f.id ? { ...item, field: e.target.value, value: "" } : item,
                    ),
                  )
                }
              >
                <option value="">选择字段</option>
                {groups
                  .filter((g) => g.id === f.field || !filters.some((entry) => entry.field === g.id))
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.table} · {g.label}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              等于
              <input
                disabled={!f.field}
                required
                maxLength={128}
                value={f.value ?? ""}
                onChange={(e) =>
                  setFilters(filters.map((item) => (item.id === f.id ? { ...item, value: e.target.value } : item)))
                }
                placeholder="输入完整字段值"
              />
            </label>
          </div>
          <button
            type="button"
            aria-label="移除条件"
            className="icon-btn"
            onClick={() => setFilters(filters.filter((item) => item.id !== f.id))}
          >
            <X />
          </button>
        </div>
      ))}
      {groups.length > filters.length && filters.length < 20 && (
        <button
          type="button"
          className="btn"
          onClick={() => setFilters([...filters, { id: crypto.randomUUID(), field: "", value: "" }])}
        >
          <Plus />
          添加筛选条件
        </button>
      )}
      <div className="pair">
        <label>
          排序
          <select
            value={pivot ? "" : order}
            onChange={(e) => sort(e.target.value)}
            disabled={!dimension || !!pivot}
          >
            <option value="">默认顺序</option>
            <option value="desc">从高到低</option>
            <option value="asc">从低到高</option>
          </select>
        </label>
        <label>
          排名数量
          <input
            type="number"
            disabled={!dimension || !!pivot}
            placeholder="全部分组"
            min="1"
            max="366"
            value={pivot ? "" : top}
            onChange={(e) => setTop(e.target.value)}
          />
        </label>
      </div>
      {dates && (
        <label>
          对比时间
          <select value={compare} onChange={(e) => change(e.target.value)}>
            <option value="">不对比</option>
            <option value="year">去年同期</option>
            <option value="previous">上一期</option>
          </select>
        </label>
      )}
      <p className="hint">
        本次查询仅采用以上条件。未指定日期时，普通查询使用全部数据，对比查询使用数据中最近的月份。
      </p>
      <button className="btn primary">
        <Play />
        运行查询
      </button>
    </form>
  )
}
