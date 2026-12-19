# ChatBI 开发交接

## v0.5.0 联网问数

在现有 `ossie-workspace` 接入公开数据与 TradeScope 名录发现。公开计划和检索在 `server/public/search.ts`，适配器保留口径与来源，历史快照由 `server/public/snapshot.ts` 转为可查询的模型。独立发现代理在 `ops/chatbi-directory.*`，要求服务端显式开启。见[使用与部署](public-data.md)与[当前状态](STATUS.md)。

## v0.4.0 接手入口

新版在 `ossie-workspace`，发布基线为同名版本标签。先核对当前 Git 工作树与远端，不覆盖本机未提交内容。先读 [运行说明](../README.md)、[问数口径](query.md)、[本体关系](ossie.md)、[模型与分析](assistant.md) 和 [部署说明](operations.md)。线上接入清扬统一登录、Codex CLI 及 API，个人账号的真实登录后验收仍需使用获授权身份。

- 二维透视从 `server/query.ts` 编译字段与筛选，`server/pivot.ts` 计算各层汇总。交叉表使用 `src/Pivot.tsx`，图表资格在 `shared/visual.ts`，层级证据在 `server/dependency.ts`。
- `server/brief.ts` 核验结构化事实引用。前端 `src/Narrative.tsx` 中可以逐项定位。历史 Markdown 继续可读。
- 本机执行 `bun run check`、`bun run typecheck:tsc`、`bun run build`、`bun run test:unit`、`bun run test:eval` 和 `bun run test:browser`。六套合成数据共 262 题。模型实测单独运行，见模型说明。
- 仍处在受控试点。后续优先用获准的独立客户题和实际数据验证，核对真实登录和不同网络下的延迟。多源权限、持续同步、真实支付与异地恢复仍未验收。

## 历史版本记录

下文只描述早期版本，当时的认证、模型和测试状态已经过时。

基线为 ossie-workspace 的 50bdd69。远端 main 仍是旧演示。基线在隔离内存数据库和 Chrome 1440×960、390×844 通过全部 28 项原测试与浏览器流程。桌面与手机由智能问数页直接进入示例，底部可追问，图表顶栏打开查询依据，左侧栏底部进入个人空间，手机使用左上角展开菜单。

复查用 bun run check、bun run typecheck:tsc、bun run build，然后从 tests 目录运行 bun test 与 node --experimental-strip-types browser.ts。固定样例用订单逐笔按分相加核对，近十二个月 5739492.31 元，上年同期 4558569.52 元。不得将模拟数据作为真实业务效果。

## v0.2.0 试点

本轮从 P0 到 P8 的实现放在同一交付分支中，按发布标签定位最终提交。对话支持歧义澄清、局部条件、回退与分支，数据源和口径走预览及版本审核。多指标、毛利率和差额贡献可以从经营概览切换或点选图表。看板有快照、动态查询、个人站内订阅。成员数据范围在服务端查询前生效。规则优先，可选模型提案受预算和条件校验约束。

2026-12-18 本地运行两套类型检查、lint、生产构建、63 项测试和三个 Chrome 脚本均通过。含临时 PostgreSQL、Ossie 三文档交换、六轮追问、手机撤销、跨会话撤权和 CSV 下载测试。4 个会话并发共 48 问通过。旧版合成库迁移两次保持完整，恢复演练验证 450 和 50 的授权差异。见 [试点记录](pilot.md)、[问数与评测](query.md)、[模型交换与更新](ossie.md) 和 [看板与订阅](reports.md)。

部署预检使用最新备份的独立副本。不要在已有行列权限时直接回退到 50bdd69。套餐变更仅做本地沙箱。未配置生产模型、企业 SSO、商户、客户数据库、异地备份或生产容量承诺。下一步应使用获授权的脱敏业务问题复核歧义、留出题和多源权限，再决定扩大试点范围。
