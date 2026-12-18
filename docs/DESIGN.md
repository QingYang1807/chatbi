# 问数工作台

个人用户从可操作的示例进入，小团队沿用同一条提问路径，按角色开放数据与模型编辑。首屏按问题、结论、证据、追问排序。对照过相同内容的气泡式和标题式布局，保留标题式，用户可在同一视觉区域核对问题和结果。示例明确标记为模拟数据，用户真实对话单独展示。

参考 [Metabase Questions](https://www.metabase.com/docs/latest/questions/introduction) 将问题、可视化、导出和加入看板放在同一结果内。参考 [Looker Explore](https://docs.cloud.google.com/looker/docs/creating-and-editing-explores) 将字段选择与筛选组合为可复查的条件面板。

- src/style.css 用 --ink 和 --muted 表示正文与辅助说明，--line 和 --soft 划分表格、卡片与导航。--blue 用于主操作、选中项和当前数据线，上一期用灰色虚线。状态带图标或文字，不单靠颜色。
- 标题 25px，正文 14–15px，辅助文字 12–13px，采用系统中文字体。卡片和输入框使用 14–17px 圆角。桌面侧栏 244px，对话最大宽度 940px，模型和数据管理最大宽度 1080px。
- 960px 以下用抽屉导航，键盘焦点留在抽屉，Esc 关闭。760px 以下缩小操作间距，表格和追问选项可横向滚动。图表由 ResizeObserver 按容器调整，另有数据表支持精确读取。
- AnswerView 展示计算结果、参数和快照版本。Builder 保留筛选、排序和时间区间。Modal 采用原生 dialog，关闭时恢复焦点。输入错误保留问题文本，用户可编辑重试。
- 验收入口为 tests/browser.ts，使用隔离数据库和真实 Chrome。检查正常、失败、重试、导入、发布、权限、看板恢复、移动端键盘与布局。尚未进行读屏器和多浏览器兼容性验证。
