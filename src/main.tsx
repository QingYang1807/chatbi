import { useEffect, useEffectEvent, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import {
  ArrowRight,
  ArrowUp,
  BarChart3,
  BookOpen,
  Boxes,
  ChevronDown,
  ChevronsUpDown,
  CircleHelp,
  Database,
  FileUp,
  History,
  LayoutDashboard,
  LoaderCircle,
  Menu,
  MessageCircle,
  MessageSquare,
  PanelLeft,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Table2,
  Trash2,
  UserRound,
  Users,
  X,
} from "lucide-react"
import type { Dataset, Workspace, Entry, Result, Card, Thread } from "../shared/app"
import type { Session } from "../shared/session"
import type { Plan, Answer } from "../shared/model"
import { Account } from "./Account"
import { AnswerView } from "./AnswerView"
import { Builder } from "./Builder"
import { Modal } from "./Modal"
import { Ontology } from "./Ontology"
import { Sources, ImportFile } from "./Sources"
import { Plot } from "./Plot"
import { Donut } from "./Donut"
import { api, setSpace, measure } from "./client"
import "./style.css"

const pages = [
  { id: "chat", label: "智能问数", icon: MessageCircle },
  { id: "board", label: "分析看板", icon: LayoutDashboard },
  { id: "sources", label: "数据源", icon: Database },
  { id: "ontology", label: "业务本体", icon: Boxes },
] as const
type Page = (typeof pages)[number]["id"]
const samples = [
  { title: "销售额趋势与同比分析", question: "近 12 个月的销售额趋势如何？与去年同期对比" },
  { title: "各渠道销售额占比", question: "今年各渠道销售额占比" },
  { title: "地区毛利润排名", question: "今年各地区毛利润排名" },
  { title: "畅销商品 Top 10", question: "本月按商品统计销量前 10" },
]
const start = { session: await api<Session>("auth/session").catch(() => null) }
if (start.session) setSpace(start.session.space.id)
function App({ session }: { session: Session }) {
  const [work, set] = useState<Workspace>()
  const [data, select] = useState<Dataset>()
  const [page, show] = useState<Page>("chat")
  const [list, update] = useState<Entry[]>([])
  const [thread, selectThread] = useState<string | null>(null)
  const [example, mark] = useState("")
  const [dialog, open] = useState("")
  const [draft, write] = useState("")
  const [error, report] = useState("")
  const [notice, notify] = useState("")
  const [running, busy] = useState(false)
  const [search, find] = useState("")
  const [mobile, menu] = useState(false)
  const [collapsed, hide] = useState(false)
  const [pin, savePin] = useState<{ item: Entry; chart: Answer["chart"] }>()
  const [deletion, setDelete] = useState<{ path: string; id: string; label: string }>()
  const opener = useRef<HTMLButtonElement>(null)
  const dismiss = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!mobile) return
    const trigger = opener.current
    dismiss.current?.focus()
    const wide = matchMedia("(min-width:961px)")
    const resize = () => {
      if (wide.matches) menu(false)
    }
    wide.addEventListener("change", resize)
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) menu(false)
    }
    document.addEventListener("keydown", key)
    return () => {
      wide.removeEventListener("change", resize)
      document.removeEventListener("keydown", key)
      trigger?.focus()
    }
  }, [mobile])
  const input = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLElement>(null)
  const last = list.at(-1)
  const writable = session.space.role !== "viewer"
  const latest = useRef(0)

  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => notify(""), 3500)
    return () => clearTimeout(id)
  }, [notice])
  const bootstrap = useEffectEvent(async () => {
    const initial = await api<Workspace>("workspace")
    set(initial)
    const recent = initial.threads[0]
    if (recent) return loadThread(recent)
    const source = initial.sources[0]
    if (source.id === "retail" && source.version === 1) return runExample(samples[0])
    return pick(source.id, "chat")
  })
  useEffect(() => {
    bootstrap().catch((e) => report(e.message))
  }, [])
  function reset() {
    latest.current++
    busy(false)
    report("")
    write("")
    mark("")
    update([])
    selectThread(null)
  }
  function go(next: Page) {
    menu(false)
    show(next)
    open("")
    find("")
    scroll.current?.scrollTo(0, 0)
  }
  function fresh() {
    reset()
    go("chat")
    requestAnimationFrame(() => input.current?.focus())
  }
  function refresh() {
    return api<Workspace>("workspace").then(set)
  }
  async function pick(key: string, next: Page) {
    reset()
    const seq = latest.current
    const selected = await api<Dataset>(`dataset?id=${key}`)
    if (seq !== latest.current) return
    select(selected)
    go(next)
  }
  async function loadThread(item: Thread) {
    reset()
    const seq = latest.current
    const [source, entries] = await Promise.all([
      api<Dataset>(`dataset?id=${item.dataset}`),
      api<Entry[]>(`thread?id=${item.id}`),
    ])
    if (seq !== latest.current) return
    select(source)
    selectThread(item.id)
    update(entries)
    go("chat")
    toLast()
  }
  function toLast() {
    requestAnimationFrame(() => {
      const panel = scroll.current
      const answer = panel?.querySelector(".exchange:last-of-type")
      if (answer && panel)
        panel.scrollTop += answer.getBoundingClientRect().top - panel.getBoundingClientRect().top - 24
    })
  }
  async function runExample(item: (typeof samples)[number]) {
    reset()
    go("chat")
    const seq = latest.current
    const source = await api<Dataset>("dataset?id=retail")
    if (seq !== latest.current) return
    select(source)
    mark(item.title)
    await run(item.question, undefined, source)
  }
  async function run(text: string, plan?: Plan, sample?: Dataset) {
    const source = sample ?? data
    if (!text.trim() || !source || (!sample && running)) return
    const seq = ++latest.current
    busy(true)
    report("")
    open("")
    write("")
    const query = {
      id: source.id,
      version: source.version,
      question: text.trim(),
      thread: sample ? null : thread,
      plan,
      preview: !!sample,
      previous: !sample && last && last.version === source.version ? last.answer.plan : undefined,
    }
    const result = await api<Result>("ask", query).catch((e) => {
      if (seq === latest.current) {
        write(text)
        report(e.message)
        busy(false)
      }
    })
    if (!result || seq !== latest.current) return
    update(sample ? [result.item] : [...list, result.item])
    selectThread(result.thread)
    busy(false)
    if (!sample) {
      mark("")
      refresh().catch((e) => notify(e.message))
      toLast()
    }
  }

  if (!work || !data) return <Loading error={error} />
  const source = data
  const workspace = work
  const isChat = page === "chat"
  const title = pages.find((p) => p.id === page)?.label
  const retail = data.id === "retail"
  const groups = data.model.tables.flatMap((t) =>
    t.fields.filter((f) => f.type === "text" && f.id !== t.key && !f.id.endsWith("_id")),
  )
  const metric = data.model.metrics[0]
  const suggestions =
    retail && data.version === 1
      ? last
        ? ["按地区拆解", "看看各渠道销售额占比", "今年各品类毛利润排名"]
        : samples.map((s) => s.question)
      : [
          metric.label,
          ...groups.slice(0, 2).map((g) => `${metric.label}按${g.label}分组`),
          ...data.model.metrics.slice(1, 2).map((m) => m.label),
        ]
  const filtered = work.threads.filter((t) => t.title.toLowerCase().includes(search.toLowerCase()))
  function close() {
    open("")
    savePin(undefined)
    setDelete(undefined)
  }
  function fail(e: Error) {
    notify(e.message)
  }
  function persist(item: Entry, chart: Answer["chart"], name: string) {
    api("board/pin", {
      name,
      question: item.question,
      id: source.id,
      version: source.version,
      plan: item.answer.plan,
      chart,
    })
      .then(refresh)
      .then(() => {
        close()
        notify("已加入分析看板")
      })
      .catch(fail)
  }
  function askCard(card: Card) {
    pick(card.dataset, "chat")
      .then(() => {
        update([card])
        menu(false)
      })
      .catch(fail)
  }
  function remove(path: string, id: string) {
    api(path, { id })
      .then(refresh)
      .then(() => {
        if (path === "dataset/delete" && id === source.id) pick("retail", "sources").catch(fail)
        if (path === "thread/delete" && id === thread) fresh()
        notify("已移除")
        close()
      })
      .catch(fail)
  }
  return (
    <div className={`app ${mobile ? "drawer " : ""}${collapsed ? "collapsed" : ""}`}>
      {mobile && <button className="shade" aria-label="收起导航" onClick={() => menu(false)} />}
      <aside>
        <div className="spread brand-line">
          <button className="brand" onClick={() => runExample(samples[0]).catch(fail)}>
            <img src="/icon.svg" alt="" width={32} height={32} />
            ChatBI
          </button>
          <button
            ref={dismiss}
            aria-label="收起侧栏"
            className="icon-btn"
            onClick={() => {
              menu(false)
              hide(true)
            }}
          >
            <PanelLeft />
          </button>
        </div>
        <button className="new" onClick={fresh}>
          <Plus size={19} />
          新建对话
        </button>
        <nav>
          {pages.map((p) => (
            <button key={p.id} aria-current={p.id === page ? "page" : undefined} onClick={() => go(p.id)}>
              <p.icon />
              {p.label}
              {p.id === "board" && workspace.board.length > 0 && <small>{workspace.board.length}</small>}
            </button>
          ))}
        </nav>
        <div className="sidebar-list">
          {(work.threads.length > 0 || search) && (
            <>
              <div className="sidebar-heading">
                最近对话
                <button
                  className="icon-btn"
                  aria-label="搜索对话"
                  onClick={() => open(dialog === "search" ? "" : "search")}
                >
                  <Search />
                </button>
              </div>
              {dialog === "search" && (
                <input
                  className="filter"
                  value={search}
                  placeholder="搜索对话"
                  onChange={(e) => find(e.target.value)}
                />
              )}
              {filtered.map((t) => (
                <div key={t.id} className={`past ${isChat && t.id === thread ? "current" : ""}`}>
                  <button title={t.title} onClick={() => loadThread(t).catch(fail)}>
                    <MessageSquare />
                    <span>{t.title}</span>
                  </button>
                  <button
                    className="icon-btn trash"
                    aria-label="移除对话"
                    onClick={() => setDelete({ path: "thread/delete", id: t.id, label: t.title })}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
              {!filtered.length && <p className="hint">未找到匹配的对话</p>}
            </>
          )}
          <div className="sidebar-heading">示例分析</div>
          {samples.map((s) => (
            <button
              key={s.title}
              className={`sample ${isChat && s.title === example ? "current" : ""}`}
              onClick={() => runExample(s).catch(fail)}
            >
              <MessageSquare />
              {s.title}
            </button>
          ))}
        </div>
        <div className="side-end">
          <button onClick={() => open("team")}>
            <Users />
            团队协作
          </button>
          <button onClick={() => open("guide")}>
            <CircleHelp />
            使用指南
          </button>
          <button className="account" onClick={() => open("account")}>
            <span className="avatar">
              <UserRound />
            </span>
            <span>
              <b>{session.space.name}</b>
              <small>{session.user.guest ? "登录 / 注册" : session.user.name}</small>
            </span>
            <ChevronsUpDown />
          </button>
        </div>
      </aside>
      <div className="canvas" inert={mobile}>
        <header>
          <div className="row heading">
            <button
              ref={opener}
              className="icon-btn show-menu"
              aria-label="展开导航"
              onClick={() => {
                hide(false)
                menu(matchMedia("(max-width:960px)").matches)
              }}
            >
              <Menu />
            </button>
            <b>{title}</b>
            <i />
            <button className="dataset" onClick={() => open("switch")}>
              <Database />
              <span>{data.model.name}</span>
              {retail && <small>示例</small>}
              <ChevronDown />
            </button>
          </div>
          <div className="row">
            <button className="engine" title="查看查询引擎" onClick={() => open("guide")}>
              <i />
              {work.engine ? "模型增强" : "语义引擎"}
            </button>
            {writable && (
              <button className="btn upload" onClick={() => open("upload")}>
                <FileUp />
                导入数据
              </button>
            )}
          </div>
        </header>
        <main ref={scroll}>
          {isChat ? (
            <div className="conversation">
              {!list.length && !running && (
                <section className="welcome">
                  <img src="/icon.svg" alt="" width={50} />
                  <h1>今天想了解什么？</h1>
                  <p className="muted">
                    {data.model.name} · {data.model.tables.length} 个实体 · {data.model.metrics.length} 个指标
                  </p>
                  <div className="welcome-options">
                    {suggestions.map((s) => (
                      <button key={s} onClick={() => run(s)}>
                        <BarChart3 />
                        <span>{s}</span>
                        <ArrowRight />
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {list.map((entry) => (
                <AnswerView
                  key={entry.id}
                  item={entry}
                  data={source}
                  edit={() => {
                    write(entry.question)
                    input.current?.focus()
                  }}
                  pin={
                    writable && entry.version === data.version
                      ? (chart) => savePin({ item: entry, chart })
                      : undefined
                  }
                />
              ))}
              {running && (
                <p className="row thinking">
                  <LoaderCircle className="spin" />
                  正在核对指标并计算…
                </p>
              )}
              {last && !running && (
                <div className="follow">
                  {suggestions.map((t) => (
                    <button key={t} onClick={() => run(t)}>
                      {t}
                      <ArrowRight />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="content">
              <h1>{title}</h1>
              {page === "sources" && (
                <Sources
                  data={data}
                  owner={session.space.role === "owner"}
                  workspace={work}
                  ask={fresh}
                  choose={(id) => pick(id, "sources").catch(fail)}
                  remove={(id) => remove("dataset/delete", id)}
                />
              )}
              {page === "ontology" && (
                <Ontology
                  data={data}
                  workspace={work}
                  onSaved={(next) => {
                    reset()
                    select(next)
                    refresh().catch(fail)
                  }}
                  writable={writable}
                  notify={notify}
                />
              )}
              {page === "board" && (
                <section className="stack">
                  <p className="muted">保存查询时的结果快照 · {session.space.name}成员可见</p>
                  {!work.board.length && (
                    <div className="empty stack">
                      <LayoutDashboard />
                      <h2>还没有保存的图表</h2>
                      <p className="muted">
                        {writable
                          ? "在问数结果中选择「加入看板」，就能把关键指标放到这里。"
                          : "请联系编辑者添加图表。"}
                      </p>
                      <button className="btn primary" onClick={() => go("chat")}>
                        去问数
                      </button>
                    </div>
                  )}
                  <div className="board">
                    {work.board.map((c) => (
                      <article className="panel stack" key={c.id}>
                        <div className="spread">
                          <h3>{c.name}</h3>
                          {writable && (
                            <button
                              aria-label="移除卡片"
                              className="icon-btn"
                              onClick={() => setDelete({ path: "board/remove", id: c.id, label: c.name })}
                            >
                              <Trash2 />
                            </button>
                          )}
                        </div>
                        <p className="hint">
                          {work.sources.find((s) => s.id === c.dataset)?.name} v{c.version} ·{" "}
                          {new Date(c.created).toLocaleDateString("zh-CN")}
                        </p>
                        <h2>{measure(c.answer.total, c.answer.metric.unit)}</h2>
                        {c.answer.chart === "pie" ? (
                          <Donut answer={c.answer} />
                        ) : (
                          c.answer.chart !== "number" && <Plot answer={c.answer} style={c.answer.chart} small />
                        )}
                        <button className="btn" onClick={() => askCard(c)}>
                          查看依据与追问
                          <ArrowRight />
                        </button>
                      </article>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </main>
        {isChat && (
          <div className="composer-area">
            {error && (
              <div className="recovery spread" role="alert">
                <span>{error}</span>
                <button className="icon-btn" aria-label="清除提示" onClick={() => report("")}>
                  <X />
                </button>
              </div>
            )}
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault()
                run(draft)
              }}
            >
              <textarea
                ref={input}
                aria-label="问数输入框"
                rows={1}
                placeholder={
                  last ? "继续追问，或输入新的数据问题…" : `输入数据问题，例如「${metric.label}是多少？」`
                }
                maxLength={240}
                value={draft}
                onChange={(e) => write(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    run(draft)
                  }
                }}
              />
              <div className="spread">
                <div className="row">
                  <button type="button" className="subtle" onClick={() => open("builder")}>
                    <Settings2 />
                    查询条件
                  </button>
                  <button type="button" className="subtle" onClick={() => open("metrics")}>
                    <BookOpen />
                    指标字典
                  </button>
                </div>
                <button
                  className="send"
                  disabled={running}
                  aria-label="发送"
                  title="发送"
                  onClick={(e) => {
                    if (!draft.trim()) {
                      e.preventDefault()
                      input.current?.focus()
                      report("请输入问题，或通过「查询条件」选择指标。")
                    }
                  }}
                >
                  {running ? <LoaderCircle className="spin" /> : <ArrowUp />}
                </button>
              </div>
            </form>
            <p className="footnote">{retail ? "当前为模拟数据，" : ""}分析结果可在「查询依据」中核对</p>
          </div>
        )}
      </div>
      {dialog === "switch" && (
        <Modal title="切换数据源" close={close}>
          <div className="stack">
            {work.sources.map((s) => (
              <button
                className="spread btn choose"
                key={s.id}
                onClick={() => pick(s.id, page === "board" ? "chat" : page).catch(fail)}
              >
                <span className="row">
                  <Database />
                  {s.name}
                  {s.id === "retail" && <small>示例</small>}
                </span>
                <span className="hint">{s.id === data.id ? "使用中" : `${s.size} 行`}</span>
              </button>
            ))}
            {writable && (
              <button className="btn primary" onClick={() => open("upload")}>
                <FileUp />
                导入数据
              </button>
            )}
          </div>
        </Modal>
      )}
      {dialog === "builder" && (
        <Modal title="查询条件" close={close}>
          <Builder
            model={source.model}
            plan={last?.version === data.version ? last.answer.plan : undefined}
            submit={run}
          />
        </Modal>
      )}
      {dialog === "metrics" && (
        <Modal title="指标字典" close={close}>
          <div className="stack">
            {data.model.metrics.map((m) => (
              <button
                key={m.id}
                className="panel metric"
                onClick={() => {
                  write(draft + m.label)
                  close()
                  input.current?.focus()
                }}
              >
                <b>
                  {m.label} {m.unit && `(${m.unit})`}
                </b>
                <span className="hint">{m.description || `${m.agg}(${m.field})`}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {dialog === "upload" && (
        <Modal title="导入数据" close={close} wide>
          <ImportFile
            space={session.space.name}
            imported={(d) => {
              fresh()
              select(d)
              refresh().catch(fail)
              notify(`导入成功，已切换到 ${d.model.name}`)
            }}
          />
        </Modal>
      )}
      {(dialog === "team" || dialog === "account") && (
        <Modal title="工作空间" close={close}>
          <Account tab={dialog} session={session} onSession={() => location.reload()} />
        </Modal>
      )}
      {dialog === "guide" && (
        <Modal title="问数指南" close={close}>
          <div className="stack guide">
            <h3>
              <Sparkles /> {work.engine ? `模型增强 · ${work.engine}` : "语义引擎"}
            </h3>
            <p>
              每次选择一个指标，搭配时间、筛选值和一个分组，例如「近 6
              个月销售额趋势」或「今年华东各渠道毛利润排名」。相对时间以数据中最新日期为准。
            </p>
            <p>
              {work.engine
                ? "未能识别时，问题和字段名称将发送给配置的模型辅助解析。"
                : "此空间只用语义规则解析，不向大模型发送数据。"}
              如遇无法识别的问题，请用「查询条件」直接选择口径。
            </p>
            <h3>
              <History /> 连续追问
            </h3>
            <p>
              用「按地区拆解」「只看华东」「订单量呢」延续当前筛选，或输入完整的新问题。对话记录仅自己可见，看板快照和数据源由空间成员共享。
            </p>
            <h3>
              <Table2 /> 数据与隐私
            </h3>
            <p>
              导入后数据保存在服务器。访客依赖本浏览器会话，注册可保留数据。请勿上传敏感或未经授权的数据。这里的零售数据均为模拟数据。
            </p>
          </div>
        </Modal>
      )}
      {pin && (
        <Modal title="加入分析看板" close={close}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              persist(pin.item, pin.chart, String(new FormData(e.currentTarget).get("name")))
            }}
          >
            <label>
              卡片名称
              <input required name="name" maxLength={80} defaultValue={pin.item.answer.title} />
            </label>
            <p className="hint">保存当前版本的结果与查询依据，「{session.space.name}」内的成员均可查看。</p>
            {notice && (
              <p role="status" className="hint">
                {notice}
              </p>
            )}
            <button className="btn primary">保存卡片</button>
          </form>
        </Modal>
      )}
      {deletion && (
        <Modal title="确认移除" close={close}>
          <div className="stack">
            <p>确定移除「{deletion.label}」？此操作无法撤销。</p>
            <button className="btn danger" onClick={() => remove(deletion.path, deletion.id)}>
              确认移除
            </button>
          </div>
        </Modal>
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </div>
  )
}
function Loading({ error }: { error: string }) {
  return (
    <div className="empty stack">
      <img alt="ChatBI" width={42} src="/icon.svg" />
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button className="btn" onClick={() => location.reload()}>
            重新连接
          </button>
        </>
      ) : (
        <LoaderCircle className="spin" />
      )}
    </div>
  )
}
const container = document.getElementById("root")
if (container)
  createRoot(container).render(
    start.session ? <App session={start.session} /> : <Loading error="暂时无法连接 ChatBI" />,
  )
