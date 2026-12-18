# ChatBI 接入清扬账号

## 登录边界

开启 `CHATBI_AUTH_MODE=oidc_only` 后，页面和静态资源先检查 ChatBI 服务端会话。未登录访问首页将跳转至清扬身份中心，API 返回 401。只有健康探针、授权流程、登录错误及退出确认页可匿名访问。关闭本地密码、找回密码、注册与访客入口。缺少必要的身份配置时服务拒绝启动，身份服务故障时不切回访客模式。

每个通过验证的身份按签发者与 subject 绑定一个持久本地用户。首次登录创建独立个人空间，后续登录沿用之前的空间和角色。清扬账号与本地角色分开管理。团队所有者通过邀请分配角色和数据范围。可设置 `QINGYANG_OIDC_SUBJECT` 限制为单个已核实的 subject。未设置时允许签发者验证的用户各自登录。

历史访客与本地密码账号的数据保留，原 Cookie 在统一认证模式下无效。系统不会凭访客 Cookie 或相同邮箱自动关联。已验证邮箱与旧密码账号冲突时停止登录，由管理员先独立核验两侧账号归属，再制定迁移方案。仅有联系方式不构成身份绑定证据。

## 唯一客户端与回调

使用独立的 Keycloak 服务端客户端。参考[清扬身份中心接入规范](https://github.com/qingyangAI/qingyang-identity/blob/main/docs/integration-guide.md)和[客户端模板](https://github.com/qingyangAI/qingyang-identity/blob/main/realms/client.mjs)。由授权管理员创建并核对下表，现存客户端需先比对配置，不覆盖其他应用凭证。

| 项目 | 生产值 |
| --- | --- |
| Issuer | `https://auth.qingyang.ai/realms/qingyang` |
| Client ID | `qingyang-chatbi` |
| 客户端认证 | 机密客户端，client_secret_basic |
| 登录回调 | `https://chatbi.qingyang.ai/auth/callback` |
| 退出返回 | `https://chatbi.qingyang.ai/auth/logged-out` |
| 授权类型 | 标准授权码流程，PKCE S256 |
| 授权范围 | openid profile email |
| 关闭项 | 隐式授权、密码授权、服务账号、全范围授权、通配回调 |

服务端配置示例如下。另通过受限环境文件或密钥管理服务注入 `QINGYANG_OIDC_CLIENT_SECRET`。不要将其写进代码、浏览器变量或构建产物。反向代理将 `/auth/`、`/api/` 和网页转发给同一实例，回调路径关闭查询参数日志，代理及 CDN 禁止缓存授权跳转、页面和受保护内容。

```sh
CHATBI_AUTH_MODE=oidc_only
CHATBI_ORIGIN=https://chatbi.qingyang.ai
CHATBI_SECURE_COOKIE=1
QINGYANG_OIDC_ISSUER=https://auth.qingyang.ai/realms/qingyang
QINGYANG_OIDC_CLIENT_ID=qingyang-chatbi
```

通过发现文档取得端点与公钥。登录请求创建仅 5 分钟有效的 state、nonce、PKCE verifier 和绑定浏览器的 HttpOnly Cookie。回调在交换授权码前一次性消费流程，使用 [openid-client 的签名验证](https://github.com/panva/openid-client/blob/main/docs/functions/enableNonRepudiationChecks.md)校验 ID Token，检查 issuer、audience、过期时间与 nonce。业务 API 只接受当前应用的有效会话。应用不保存 ID Token、访问令牌或刷新令牌。

「退出 ChatBI」通过同源 POST 立即删除当前应用会话。「同时退出清扬账号」再跳转至发现文档的退出端点，携带已登记返回地址和客户端标识，身份服务可能要求确认。按照 [OpenID Connect RP-Initiated Logout](https://openid.net/specs/openid-connect-rpinitiated-1_0.html)发起请求，其他应用仍需管理各自会话。未配置后端单点注销，身份中心侧停用账号或登出不会即时撤销其他设备已取得的 ChatBI 会话。当前统一身份应用会话最长 8 小时。

## 自测与回退

在根目录构建，再到 tests 目录运行下列命令。测试使用回环签发者、临时签名密钥、内存数据库和本机 Chrome，无需真实账号、网络模型或线上令牌。测试覆盖重放、错误签发者、错误受众、过期令牌、nonce、签名、未登录门禁、账号复用、团队隔离、两种登出路径和本地模式。

```sh
bun run build
cd tests
bun --no-env-file test identity.test.ts tenancy.test.ts access.test.ts api.test.ts
bun --no-env-file identity-browser.ts
```

仅隔离开发环境允许 `QINGYANG_LOCAL_HTTP=1`，同时要求应用和签发者都使用 HTTP 回环地址。未配置任何统一身份变量时继续支持本地模式，可显式设 `CHATBI_AUTH_MODE=local`。线上故障优先回退到可工作的统一身份版本。若必须切回本地登录，应先隔离公网入口、核验备份并验证仅允许预期访问者，防止重新开放访客功能。新增身份表可保留，回退无需清空数据库。
