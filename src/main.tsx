import { useEffect, useEffectEvent, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import {
  ArrowRight,
  ArrowUp,
  Square,
  BarChart3,
  BookOpen,
  Boxes,
  ChevronDown,
  ChevronsUpDown,
  CircleHelp,
  Database,
  FileUp,
  Globe,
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
} from "lucide-react"
import type {
  Dataset,
  Workspace,
  Entry,
  Result,
  Card,
  Thread,
  Conversation,
  ConversationNode,
} from "../shared/app"
import type { Session } from "../shared/session"
import type { Kind } from "../shared/visual"
import type { Plan, Mode, Provider } from "../shared/model"
import { Account } from "./Account"
import { AnswerView } from "./AnswerView"
import { PublicSave } from "./PublicSave"
import { Builder } from "./Builder"
import { Modal } from "./Modal"
import { Ontology } from "./Ontology"
import { Sources, ImportFile } from "./Sources"
import { Board } from "./Board"
import { ContextBar, Branches, difference } from "./ContextBar"
import { Clarification } from "./Clarification"
import { api, setSpace, ApiError, exportCsv } from "./client"
import "./style.css"
import "./dialogue.css"
import "./assistant.css"
import "./public.css"

const publicExamples = [
  "中国近十年GDP趋势",
  "中美近十年人均GDP对比",
  "近30天美元兑人民币汇率走势",
  "苹果和微软近五年营收对比",
]
const directoryExample = "找德国露营装备经销商名录"
const pages = [
  { id: "chat", label: "智能问数", icon: MessageCircle },
  { id: "board", label: "分析看板", icon: LayoutDashboard },
  { id: "sources", label: "数据源", icon: Database },
  { id: "ontology", label: "业务本体", icon: Boxes },
] as const
type Page = (typeof pages)[number]["id"]
import { samples } from "../shared/examples"
const start = { session: await api<Session>("auth/session").catch(() => null) }
if (start.session) setSpace(start.session.space.id, start.session.space.revision)
function App({ session }: { session: Session }) {
  const [work, set] = useState<Workspace>()
  const [data, select] = useState<Dataset>()
  const [page, show] = useState<Page>("chat")
  const [list, update] = useState<Entry[]>([])
  const [thread, selectThread] = useState<string | null>(null)
  const [example, mark] = useState("")
  const [nodes, tree] = useState<ConversationNode[]>([])
  const [mode, selectMode] = useState<Mode>("auto")
  const [provider, selectProvider] = useState<Provider>()
  const [editing, edit] = useState<Entry>()
  const [choices, clarify] = useState<string[]>([])
  const [pending, setPending] = useState("")
  const retry = useRef<(() => void) | undefined>(undefined)
  const abort = useRef<AbortController | null>(null)
  const [dialog, open] = useState("")
  const [draft, write] = useState("")
  const [error, report] = useState("")
  const [notice, notify] = useState("")
  const [running, busy] = useState(false)
  const [search, find] = useState("")
  const [dropped, drop] = useState<File>()
  const [mobile, menu] = useState(false)
  const [collapsed, hide] = useState(false)
  const [pin, savePin] = useState<{ item: Entry; chart: Kind }>()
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
  const base = editing ? list.find((e) => e.id === nodes.find((n) => n.id === editing.id)?.parent) : last
  const context = base?.version === data?.version ? base : undefined
  const restricted = session.space.restricted
  const writable = session.space.role !== "viewer"
  useEffect(() => {
    function dragging(event: DragEvent) {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
    }
    function importDrop(event: DragEvent) {
      const files = event.dataTransfer?.files
      if (!files?.length) return
      event.preventDefault()
      if (!writable || dialog) return
      if (files.length > 1) return notify("请逐个导入文件，之后可以在业务本体中关联。")
      drop(files[0])
      open("upload")
    }
    window.addEventListener("dragover", dragging)
    window.addEventListener("drop", importDrop)
    return () => {
      window.removeEventListener("dragover", dragging)
      window.removeEventListener("drop", importDrop)
    }
  }, [dialog, writable])
  const latest = useRef(0)

  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => notify(""), 3500)
    return () => clearTimeout(id)
  }, [notice])
  const draftKey =
    data && !editing && !example
      ? [session.user.id, session.space.id, session.space.revision, data.id, data.version, thread ?? "draft"].join(
          ".",
        )
      : ""
  useEffect(() => {
    if (draftKey) write(sessionStorage.getItem(draftKey) ?? "")
  }, [draftKey])
  function compose(text: string) {
    write(text)
    if (draftKey) sessionStorage.setItem(draftKey, text)
  }
  async function validateSession() {
    const now = await api<Session>("auth/session")
    if (
      now.user.id === session.user.id &&
      now.space.id === session.space.id &&
      now.space.revision === session.space.revision &&
      now.space.role === session.space.role
    )
      return true
    abort.current?.abort()
    latest.current++
    select(undefined)
    set(undefined)
    location.reload()
    return false
  }
  const recheck = useEffectEvent(() => {
    if (!document.hidden) validateSession().catch(() => notify("连接中断，请重新连接后继续。"))
  })
  useEffect(() => {
    const changed = () => recheck()
    window.addEventListener("focus", changed)
    document.addEventListener("visibilitychange", changed)
    const timer = setInterval(changed, 30000)
    return () => {
      clearInterval(timer)
      window.removeEventListener("focus", changed)
      document.removeEventListener("visibilitychange", changed)
    }
  }, [])
  const bootstrap = useEffectEvent(async () => {
    const initial = await api<Workspace>("workspace")
    set(initial)
    const recent = initial.threads[0]
    if (recent) return loadThread(recent)
    const source = initial.sources[0]
    if (!source) return
    if (!restricted && source.id === "retail" && source.version === 1) return runExample(samples[0])
    return pick(source.id, "chat")
  })
  useEffect(() => {
    bootstrap().catch((e) => report(e.message))
  }, [])
  function reset() {
    latest.current++
    abort.current?.abort()
    abort.current = null
    retry.current = undefined
    edit(undefined)
    tree([])
    selectMode("auto")
    clarify([])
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
      api<Conversation>(`conversation?id=${item.id}`),
    ])
    if (seq !== latest.current) return
    select(source)
    selectThread(item.id)
    update(entries.trail)
    tree(entries.nodes)
    if (entries.trail.at(-1)?.answer.narrative?.kind === "chat") selectMode("chat")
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
  async function activate(id: string) {
    if (!thread || running) return
    const seq = ++latest.current
    const result = await api<Conversation>("thread/activate", { id: thread, entry: id }).catch(fail)
    if (!result || seq !== latest.current) return
    edit(undefined)
    open("")
    report("")
    update(result.trail)
    tree(result.nodes)
    if (mode === "web" || result.trail.at(-1)?.answer.publicData) selectMode("auto")
    toLast()
    input.current?.focus()
  }
  function stop() {
    ++latest.current
    abort.current?.abort()
    abort.current = null
    busy(false)
    compose(pending)
    notify("已停止等待，可修改问题后再发送")
  }
  async function run(
    text: string,
    plan?: Plan,
    sample?: Dataset,
    requestId = crypto.randomUUID(),
    intent: Mode = mode,
  ) {
    const source = sample ?? data
    if (!text.trim() || !source || (!sample && running)) return
    const move = text.trim().replace(/[。！!?？]/g, "")
    if (!sample && !plan && !editing && /^(撤销|撤回|退回上一问|回到上一问|上一步)$/.test(move)) {
      if (!thread || list.length < 2) return report("还没有可以返回的上一问。")
      compose("")
      return activate(list[list.length - 2].id)
    }
    if (!sample && !plan && !editing && thread && /^回到.+(?:版|问)$/.test(move)) {
      const term = move.replace(/^回到(刚才|之前)?/, "").replace(/(那一?|这)?(版|问)$/, "")
      const matches = nodes.filter((n) => n.question.includes(term))
      if (matches.length === 1) {
        compose("")
        return activate(matches[0].id)
      }
      open("branches")
      return
    }
    const seq = ++latest.current
    const controller = new AbortController()
    abort.current = controller
    busy(true)
    setPending(text)
    report("")
    clarify([])
    retry.current = undefined
    open("")
    write("")
    const parent = !sample && (thread || (intent !== "chat" && intent !== "web")) ? context : undefined
    if (!sample)
      requestAnimationFrame(() => scroll.current?.querySelector(".thinking")?.scrollIntoView({ block: "end" }))
    const query = {
      id: source.id,
      version: source.version,
      question: text.trim(),
      thread: sample ? null : thread,
      requestId,
      mode: sample || plan ? "data" : intent,
      provider: provider ?? work?.providers?.[0],
      plan,
      preview: !!sample,
      parent: thread && !sample ? (parent?.id ?? null) : undefined,
      previous: !thread && !parent?.answer.publicData ? parent?.answer.plan : undefined,
      startQuestion: !thread ? parent?.question : undefined,
    }
    const result = await api<Result & { carry?: Entry }>("ask", query, controller.signal).catch((e) => {
      if (seq === latest.current) {
        compose(text)
        report(e.message)
        if (e instanceof ApiError) clarify(e.choices)
        retry.current = () => run(text, plan, sample, requestId, intent)
        busy(false)
      }
    })
    if (!result || seq !== latest.current) return
    const prefix = parent && thread ? list.slice(0, list.indexOf(parent) + 1) : result.carry ? [result.carry] : []
    update([...prefix, result.item])
    if (result.item.answer.narrative?.kind === "insight" || (plan && mode === "web")) selectMode("auto")
    if (result.item.answer.publicData && intent === "web") selectMode("web")
    if (result.thread) {
      const next = [
        ...(thread ? nodes : []),
        ...[result.carry, result.item].flatMap((entry) =>
          entry
            ? [{ id: entry.id, parent: entry.parent ?? null, question: entry.question, version: entry.version }]
            : [],
        ),
      ]
      tree(next)
    }
    if (draftKey && !sample) sessionStorage.removeItem(draftKey)
    edit(undefined)
    selectThread(result.thread)
    busy(false)
    if (!sample) {
      mark("")
      refresh().catch((e) => notify(e.message))
      toLast()
    }
  }
  if (work && !work.sources.length)
    return (
      <div className="empty stack">
        <h2>当前没有可用的数据源</h2>
        <p>数据已更新或权限已变更，请联系空间所有者重新授权。</p>
        <button className="btn" onClick={() => open("account")}>
          切换工作空间
        </button>
        {dialog === "account" && (
          <Modal title="工作空间" close={() => open("")}>
            <Account tab="account" session={session} onSession={() => location.reload()} />
          </Modal>
        )}
      </div>
    )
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
  const catalog = [...data.model.metrics, ...(data.derived ?? [])]
  const online = !!work.publicSearch
  const previousPublic = context?.answer.publicData
  const directory = previousPublic?.query.provider === "tradescope"
  const directories = work.directorySearch && mode === "web"
  const examples = directories ? [...publicExamples, directoryExample] : publicExamples
  const web = isChat && online && (mode === "web" || (mode === "auto" && !!previousPublic))
  const previewHidden = !!example && web
  const localSuggestions =
    mode === "chat"
      ? last?.answer.narrative?.kind === "chat"
        ? ["换个角度解释", "举一个实际例子", "整理成表格"]
        : ["如何验证促销带来的增量？", "帮我设计一份用户留存分析框架", "用例子解释辛普森悖论"]
      : !restricted && retail && data.version === 1
        ? last
          ? [
              "按地区拆解",
              "今年按地区和渠道交叉看销售额同比",
              "今年各地区销售额同比增长率排名",
              "今年销售额同比量价分解",
              "毛利率怎么算",
            ]
          : samples.map((s) => s.question)
        : [
            metric.label,
            ...groups.slice(0, 2).map((g) => `${metric.label}按${g.label}分组`),
            ...data.model.metrics.slice(1, 2).map((m) => m.label),
          ]
  const suggestions = web
    ? previousPublic && !directory
      ? [
          previousPublic.series[0]?.points[0]?.date.length === 4
            ? previousPublic.query.recent === 5
              ? "改看近10年"
              : "改看近5年"
            : last?.question.includes("近7天")
              ? "改看近30天"
              : "改看近7天",
          ...publicExamples.filter((q) => q !== last?.question).slice(0, 2),
        ]
      : examples
    : online && mode === "auto"
      ? [...localSuggestions.slice(0, last ? 2 : 3), ...(last ? [publicExamples[1]] : publicExamples.slice(1))]
      : localSuggestions
  const filtered = work.threads.filter((t) => t.title.toLowerCase().includes(search.toLowerCase()))
  function close() {
    drop(undefined)
    open("")
    savePin(undefined)
    setDelete(undefined)
  }
  function fail(e: Error) {
    notify(e.message)
  }
  function changeMode(next: Mode) {
    report("")
    selectMode(next)
    if (example) scroll.current?.scrollTo(0, 0)
    requestAnimationFrame(() => input.current?.focus())
  }
  function suggest(question: string) {
    if (question !== directoryExample) return run(question)
    close()
    compose(question)
    input.current?.focus()
  }
  function persist(item: Entry, chart: Kind, name: string, live: boolean) {
    api("board/pin", {
      live,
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
          <button className="brand" onClick={() => (restricted ? fresh() : runExample(samples[0]).catch(fail))}>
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
          {!restricted && (
            <>
              {" "}
              <div className="sidebar-heading">示例分析</div>
              {samples.map((s) => (
                <button
                  key={s.title}
                  className={`sample ${isChat && !previewHidden && s.title === example ? "current" : ""}`}
                  onClick={() => runExample(s).catch(fail)}
                >
                  <MessageSquare />
                  {s.title}
                </button>
              ))}
            </>
          )}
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
              {web ? <Globe /> : <Database />}
              <span>{web ? "联网 · 公开数据" : data.model.name}</span>
              {!web && retail && <small>示例</small>}
              <ChevronDown />
            </button>
            <span className="source-meta">
              {web
                ? "自动匹配数据来源"
                : `v${data.version}${data.through ? ` · 数据截至 ${data.through}` : ""}${restricted ? " · 限定范围" : ""}`}
            </span>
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
              {(!list.length || previewHidden) && !running && (
                <section className="welcome">
                  <img src="/icon.svg" alt="" width={50} />
                  <h1>{web ? "想查哪些公开数据？" : "今天想了解什么？"}</h1>
                  <p className="muted">
                    {web
                      ? "直接提问，ChatBI 会查找公开数据并生成带来源的分析图表。"
                      : mode === "auto" && online
                        ? `可以问「${data.model.name}」里的问题，也可以直接查公开数据。`
                        : `${data.model.name} · ${data.model.tables.length} 个实体 · ${data.model.metrics.length} 个指标`}
                  </p>
                  <div className="welcome-options">
                    {suggestions.map((s) => (
                      <button key={s} onClick={() => suggest(s)}>
                        {online && examples.includes(s) ? <Globe /> : <BarChart3 />}
                        <span>{s}</span>
                        <ArrowRight />
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {!previewHidden &&
                list.map((entry, i) => (
                  <AnswerView
                    key={entry.id}
                    item={entry}
                    data={source}
                    interpret={
                      entry === last &&
                      work.engine &&
                      !running &&
                      !editing &&
                      entry.version === source.version &&
                      (!entry.answer.publicData || (online && !directory))
                        ? () =>
                            run(
                              entry.answer.publicData
                                ? "深度解读这份结果"
                                : "深度分析这份结果，指出关键变化、业务假设和验证建议",
                              undefined,
                              undefined,
                              undefined,
                              "insight",
                            )
                        : undefined
                    }
                    delta={
                      i > 0 &&
                      !entry.answer.publicData &&
                      !list[i - 1].answer.publicData &&
                      !entry.answer.narrative &&
                      !list[i - 1].answer.narrative &&
                      entry.answer.ontology?.kind !== "explanation"
                        ? difference(source, list[i - 1], entry)
                        : ""
                    }
                    ask={
                      entry === last && entry.version === data.version && !running && !editing
                        ? entry.answer.publicData
                          ? online
                            ? (q) => run(q, undefined, undefined, undefined, "web")
                            : undefined
                          : (q, plan) => run(q, plan)
                        : undefined
                    }
                    restore={thread && entry !== last ? () => activate(entry.id) : undefined}
                    save={
                      entry.answer.publicData && thread && writable && !restricted && !running && !editing ? (
                        <PublicSave
                          thread={thread}
                          entry={entry}
                          space={session.space.name}
                          onSaved={(next) => {
                            fresh()
                            select(next)
                            selectMode("data")
                            refresh().catch(fail)
                            notify("已保存固定快照，可继续问数或加入看板")
                          }}
                        />
                      ) : undefined
                    }
                    csv={() =>
                      validateSession()
                        .then((ok) => {
                          if (ok) exportCsv(entry.answer)
                        })
                        .catch(fail)
                    }
                    edit={() => {
                      if (running) return
                      if (thread) edit(entry)
                      if (entry.answer.publicData && online) changeMode("web")
                      if (!entry.answer.publicData && mode === "web") changeMode("auto")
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
                <p className="row thinking" role="status">
                  <LoaderCircle className="spin" />
                  {web
                    ? "正在匹配公开来源并核对数据"
                    : work.engine || (online && mode === "auto")
                      ? "正在分析"
                      : "正在核对指标并计算"}
                  「{pending.slice(0, 70)}
                  {pending.length > 70 ? "…" : ""}」…
                </p>
              )}
              {last && !running && !previewHidden && (
                <div className="follow">
                  {suggestions.map((t) => (
                    <button key={t} onClick={() => suggest(t)}>
                      {online && examples.includes(t) && <Globe />}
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
                  writable={writable}
                  notify={notify}
                  onSaved={(next: Dataset) => {
                    reset()
                    select(next)
                    refresh().catch(fail)
                  }}
                  data={data}
                  owner={session.space.role === "owner"}
                  workspace={work}
                  ask={fresh}
                  onPolicy={async (enabled) => {
                    await api("public-policy", { enabled })
                    if (!enabled && mode === "web") selectMode("data")
                    await refresh()
                    notify(enabled ? "本空间已开启联网问数" : "本空间已关闭联网问数")
                  }}
                  online={
                    online
                      ? () => {
                          fresh()
                          selectMode("web")
                        }
                      : undefined
                  }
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
                <Board
                  work={work}
                  writable={writable}
                  restricted={restricted}
                  ask={askCard}
                  go={() => go("chat")}
                  refresh={refresh}
                  notify={notify}
                  remove={(c) => setDelete({ path: "board/remove", id: c.id, label: c.name })}
                />
              )}
            </div>
          )}
        </main>
        {isChat && (
          <div className="composer-area">
            {error && (
              <Clarification
                message={error}
                choices={choices}
                select={(q) => run(q)}
                dismiss={() => report("")}
                retry={retry.current}
              />
            )}
            {!example && !running && (last || editing) && (
              <ContextBar
                data={source}
                base={web === !!previousPublic ? context : undefined}
                editing={editing}
                submit={run}
                cancel={() => {
                  edit(undefined)
                  write("")
                }}
                history={thread && nodes.length > 1 ? () => open("branches") : undefined}
                undo={thread && !editing && list.length > 1 ? () => activate(list[list.length - 2].id) : undefined}
              />
            )}
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault()
                run(draft)
              }}
            >
              {(online || !!work.providers?.length) && (
                <div className="assistant-modes">
                  <div className="mode-set">
                    {(
                      [
                        ["auto", "自动"],
                        ["data", "问数"],
                        ["web", "联网问数"],
                        ["insight", "深度分析"],
                        ["chat", "通用问答"],
                      ] as const
                    )
                      .filter(([k]) =>
                        k === "web" ? online : !!work.providers?.length || k === "auto" || k === "data",
                      )
                      .map(([k, name]) => (
                        <button
                          key={k}
                          type="button"
                          className={k === "web" ? "mode-web" : undefined}
                          disabled={running}
                          aria-label={name}
                          aria-pressed={mode === k}
                          onClick={() => changeMode(k)}
                        >
                          {k === "web" && <Globe />}
                          {k === "web" || k === "chat" || k === "insight" ? (
                            <>
                              <span className="mode-full">{name}</span>
                              <span className="mode-short">
                                {{ web: "联网", chat: "问答", insight: "解读" }[k]}
                              </span>
                            </>
                          ) : (
                            name
                          )}
                        </button>
                      ))}
                  </div>
                  {!!work.providers?.length && (
                    <select
                      aria-label="分析引擎"
                      value={provider ?? work.providers[0]}
                      disabled={running}
                      onChange={(e) => selectProvider(e.target.value as Provider)}
                    >
                      {work.providers.map((k) => (
                        <option key={k} value={k}>
                          {k === "codex" ? "Codex CLI" : "模型 API"}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
              <textarea
                ref={input}
                aria-label="问数输入框"
                rows={1}
                placeholder={
                  web
                    ? previousPublic
                      ? "追问或查新的公开数据…"
                      : "例如，中美近十年人均 GDP 对比"
                    : mode === "chat"
                      ? "和我聊聊任何问题…"
                      : mode === "insight"
                        ? "输入指标与问题，或说「解读上一次结果」…"
                        : mode === "auto" && online
                          ? "问工作区数据，或直接查公开数据…"
                          : last
                            ? "继续追问，或输入新的数据问题…"
                            : `输入数据问题，例如「${metric.label}是多少？」`
                }
                maxLength={mode === "data" ? 500 : 4000}
                value={draft}
                onChange={(e) => compose(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    run(draft)
                  }
                }}
              />
              <div className="spread">
                {web ? (
                  <div className="row">
                    <button type="button" className="subtle" disabled={running} onClick={() => open("public")}>
                      <Globe />
                      公开数据示例
                    </button>
                    <button type="button" className="subtle" disabled={running} onClick={() => changeMode("data")}>
                      <Database />
                      问工作区
                    </button>
                  </div>
                ) : (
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
                )}
                {running ? (
                  <button type="button" className="send" aria-label="停止" onClick={stop}>
                    <Square size={15} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="send"
                    disabled={running}
                    aria-label="发送"
                    title="发送"
                    onClick={(e) => {
                      if (!draft.trim()) {
                        e.preventDefault()
                        input.current?.focus()
                        report(
                          web
                            ? "请输入问题，或试试「公开数据示例」。"
                            : "请输入问题，或通过「查询条件」选择指标。",
                        )
                      }
                    }}
                  >
                    <ArrowUp />
                  </button>
                )}
              </div>
            </form>
            <p className="footnote">
              {web
                ? directories
                  ? "整条名录问题会发给 TradeScope，每次提交启动新检索。请勿输入敏感信息。"
                  : "查找公开数据并注明来源，请勿输入敏感信息。"
                : mode === "chat"
                  ? "仅发送问题与最近的通用问答，不读取工作区数据"
                  : mode === "insight"
                    ? "深度分析将发送问题、指标口径与汇总结果，模型建议请核实"
                    : mode === "auto" && online
                      ? (retail ? "零售为模拟数据，" : "") +
                        "公开问题会自动联网查找来源" +
                        (work.engine ? "。按需发送问题与字段名至模型" : "")
                      : (retail ? "当前为模拟数据，" : "") +
                        (work.engine
                          ? "问数按需发送问题与字段名，深度解读会发送汇总结果"
                          : "分析结果可在「查询依据」中核对")}
            </p>
          </div>
        )}
      </div>
      {dialog === "branches" && (
        <Modal title="对话分支" close={close}>
          <Branches nodes={nodes} active={last?.id} select={activate} />
        </Modal>
      )}
      {dialog === "switch" && (
        <Modal title="切换数据源" close={close}>
          <div className="stack">
            {online && (
              <button
                className="spread btn choose"
                disabled={running}
                onClick={() => {
                  go("chat")
                  changeMode("web")
                }}
              >
                <span className="row">
                  <Globe />
                  联网问数
                </span>
                <span className="hint">{web ? "使用中" : "自动查找公开数据"}</span>
              </button>
            )}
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
                <span className="hint">{!web && s.id === data.id ? "使用中" : `${s.size} 行`}</span>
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
      {dialog === "public" && online && (
        <Modal title="公开数据示例" close={close}>
          <div className="stack">
            <p>说明想比较的对象、指标和时间。ChatBI 会匹配公开数据源，获取实际观测，标出覆盖期并附上原始链接。</p>
            {examples.map((s) => (
              <button
                key={s}
                className="spread btn"
                disabled={running}
                onClick={() =>
                  s === directoryExample ? suggest(s) : run(s, undefined, undefined, undefined, "web")
                }
              >
                {s}
                <ArrowRight />
              </button>
            ))}
            <p className="hint">公开数据按来源的发布进度更新，最新观测可能早于今天。请核对单位、口径和时间。</p>
            {directories && (
              <p className="hint">
                名录示例只填入问题。发送后将交给 TradeScope 检索公开名录，每次重新提交都将启动新检索。
              </p>
            )}
          </div>
        </Modal>
      )}
      {dialog === "builder" && (
        <Modal title="查询条件" close={close}>
          <Builder
            model={{ ...source.model, metrics: catalog }}
            plan={previousPublic ? undefined : context?.answer.plan}
            submit={run}
          />
        </Modal>
      )}
      {dialog === "metrics" && (
        <Modal title="指标字典" close={close}>
          <div className="stack">
            {catalog.map((m) => (
              <button
                key={m.id}
                className="panel metric"
                onClick={() => {
                  compose(draft + m.label)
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
            initialFile={dropped}
            space={session.space.name}
            imported={(d) => {
              drop(undefined)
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
              可以直接问「近 6
              个月销售额趋势」「今年毛利率」或「今年各品类销售额同比增长贡献」。相对时间以数据中最新日期为准。也可以问「今年按地区和渠道交叉看销售额同比」，点选单元格继续分析。
            </p>
            <p>
              {work.engine
                ? "自动模式会区分通用问答与业务问题。问数按需使用模型解析问题和字段名。深度分析还会发送汇总结果、分组标签和指标公式，用于解释已计算的事实。模型建议可能出错，请核对事实编号。"
                : "此空间只用语义规则解析，不向大模型发送数据。"}
              如遇无法识别的问题，请用「查询条件」直接选择口径。
            </p>
            {online && (
              <>
                <h3>
                  <Globe /> 联网问数
                </h3>
                <p>
                  在自动模式直接问「中国近十年 GDP 趋势」，也可以选择「联网问数」限定为公开数据。
                  回答保留来源链接、实际覆盖期与抓取时间。可以更改时间继续追问，点击刷新获取新的数据，原回答会保留。
                  需要分析本地业务时请选择「问数」。
                </p>
              </>
            )}
            <h3>
              <History /> 连续追问
            </h3>
            <p>
              用「按地区拆解」「只看华东」「订单量呢」延续当前筛选，或输入完整的新问题。点击条件标签可以取消单个筛选。输入「撤销」回到上一问，编辑历史问题会保留原分支。对话仅自己可见，共享看板受空间权限控制。
            </p>
            <h3>
              <Table2 /> 数据与隐私
            </h3>
            <p>
              导入后数据保存在服务器。
              {session.provider === "qingyang"
                ? "清扬账号登录后可在其他设备继续工作。"
                : "访客依赖本浏览器会话，注册可保留数据。"}
              请勿上传敏感或未经授权的数据。这里的零售数据均为模拟数据。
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
              const form = new FormData(e.currentTarget)
              persist(pin.item, pin.chart, String(form.get("name")), form.get("mode") === "live")
            }}
          >
            <label>
              卡片名称
              <input required name="name" maxLength={80} defaultValue={pin.item.answer.title} />
            </label>
            <label>
              保存方式
              <select name="mode" aria-label="保存方式">
                <option value="fixed">固定快照 · 保留当前结果</option>
                <option value="live">动态查询 · 可刷新和订阅</option>
              </select>
            </label>
            <p className="hint">
              「{session.space.name}」内拥有完整数据权限的成员可查看。动态查询会使用新版本和更新后的相对日期。
            </p>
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
            <p>
              确定移除「{deletion.label}」？{deletion.path === "board/remove" && "关联订阅和站内报告也会被移除。"}
              此操作无法撤销。
            </p>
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
