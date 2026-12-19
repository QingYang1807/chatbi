# 联网问数与数据源发现

打开「智能问数」，可以直接输入「中美近十年人均 GDP 对比」「2023 年苹果和微软营收」「2024 年 1 月 2 日至 1 月 5 日 WTI 原油现货价格」。选择「联网问数」可限定为公开数据。切回「问数」继续查工作区数据。

- **追问**。输入「改看近五年」「只看美国」「加上日本」。已覆盖的时间和对象可以从同一份回答重新计算。点击「刷新」读取来源的最新发布并生成一条新回答。缺报留空，跨对象比较标注共同观测期。
- **核对**。切换折线、柱状或同基期指数，点击图中数据点查看原值。明细表、原始来源、口径及抓取时间随答案保留，支持下载 CSV 和图表 PNG。指数使用共同基期，基期须有正值。
- **沉淀**。点击「保存为数据源」，确认后把服务器上的观测快照保存到当前空间。数值快照包含「公开观测」和「公开序列」两表，可按对象、日期查询观测均值、峰值、谷值和记录数，再加入看板。年频观测用该年年末作日期标签。团队数据源对获授权团队成员可见。
- **解读**。Codex CLI 或 API 可引用计算事实提出待验证假设。问题无法核对、模型不可用或预算不足时保留可复查的数字和来源。

| 来源 | 范围 | 口径核查 |
| --- | --- | --- |
| [世界银行 WDI](https://datahelpdesk.worldbank.org/knowledgebase/articles/898581-api-basic-call-structures) | GDP、人口、通胀、贸易、寿命等年度指标，也可检索 WDI 官方目录 | 核对指标代码、经济体、年份、页数，保留真实零值 |
| [Our World in Data](https://ourworldindata.org/how-to-use-our-data) | 电动汽车、能源、农业等单一年度数值序列 | 从官方目录定位序列，核对元数据、列与对象 |
| [SEC EDGAR](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) | 已收录的美股公司合并年报 | 核对公司标识、美元、本期完整财年与最近披露，各公司财年日历可能不同 |
| [欧洲央行参考汇率](https://frankfurter.dev/) | 经 Frankfurter 获取 ECB 日度参考价 | 核对报价方向及币对，只取发布日 |
| [FRED](https://fred.stlouisfed.org/series/DCOILWTICO) 与 [EIA](https://www.eia.gov/dnav/pet/hist/RWTCd.htm) | WTI、布伦特日度现货价格 | 校验序列、单位及观测日期，EIA 发布页可在 FRED 不可用时提供同口径数据 |
| [npm 下载统计](https://github.com/npm/registry/blob/main/docs/download-counts.md) | 已结束 UTC 日的公开无作用域包下载数 | 核对包名、日期及计数。下载请求可能包含自动化构建与重复下载 |

公开指标目前限于已接入的年度和日度来源。动态目录可能返回近似候选，多个可能口径时可选定指标后再算。未知地区、未发表数据、通用网页正文和不能核对的统计口径可能需要换一个问题。公开序列不承诺实时价格、预测或跨来源任意合并。

## TradeScope 名录

有权限的空间所有者在「联网问数」输入「找德国露营装备经销商名录」。TradeScope 接收本次名录问题，通过公开检索返回其打开过的候选来源。ChatBI 以链接去重，核对问题中指定的协会、展会等来源类别，再按实际结果统计和筛选，显示覆盖市场、访问条件、匹配依据及示例，并能导出或保存为固定数据源。统计分母是本次通过核验的入口，企业总数、市场规模和采购意愿需要另行验证。

源码中的发现代理独立于 TradeScope 网站。代理持有连接检索套接字所需的补充组，ChatBI 本身不需要加入 TradeScope 的组。只转发有固定结构的名录任务，不接触任务数据库。空间所有者可在数据源页关闭联网，也可通过现有模型策略关闭远端模型。名录每次最多五个入口，部署每日最多十次，另受空间模型调用和主动问数配额限制。TradeScope 的 token 和成本由其自身服务管理，此处仅统计调用，不估算金额。

部署默认可查公开指标。管理员可设置 `CHATBI_PUBLIC_SEARCH=0` 全局停用。启用名录需要在 VPS 安装 `ops/chatbi-directory.service` 与 `ops/chatbi-directory.socket`，启动套接字，并在 ChatBI 服务端配置 `CHATBI_DIRECTORY_SOCKET=/run/chatbi-directory.sock`。现有 TradeScope 检索服务为依赖项。更新已启用的代理时应重启代理以载入新代码，关闭时移除变量并停用 ChatBI 的代理和套接字。

## 开发验证

`bun run test:public` 在隔离内存库运行冻结的 28 道问句，访问真实公开来源。不调用模型，不覆盖历史成绩。`bun run test:public:browser` 使用本机 Chrome，另可进入 tests 运行 `bun --no-env-file public-browser.ts --ollama` 核对已安装模型生成的事实引用。检查名录协议及授权用 `bun run test:unit`，使用临时 Unix 套接字，无需 TradeScope 账号或真实额度。
