# 部署和恢复

## Linux x64 单机版

从仓库根目录执行 `bash ops/package.sh`，得到 artifacts/chatbi-linux-x64.tar.gz 与 SHA256SUMS。包内有自带 Bun 运行时的服务和 dist 目录。在解压位置执行 `./chatbi`，默认只监听本机回环地址。自托管建议用独立低权限账号，并把 CHATBI_DB 指向发布目录之外的持久卷。

仓库内 ops 配置专用于 chatbi.qingyang.ai，有现成的 HTTPS 源站证书和 Cloudflare 代理。其他环境需先替换主机名、证书路径与端口。部署主机须提供 systemd、Nginx 和 Python 3。CHATBI_ORIGIN 必须等于浏览器访问的协议和域名，公网 HTTPS 设 CHATBI_SECURE_COOKIE=1。

本机完成检查和打包后，`bash ops/deploy.sh vps` 将压缩包和校验文件上传到独立发布目录并核验。install.sh 安装专用账号、站点配置、服务和备份定时器，检查 Nginx 后切换 /opt/chatbi/current。检查失败将尝试恢复上一个版本和配置。脚本不操作 DNS。只在对应子域名代理到本机且证书有效时开放访问。生产 systemd 必须预先配置 [清扬统一登录](identity.md)，身份信息和可选的[模型设置](assistant.md)单独写入 /etc/chatbi/runtime.env，文件归 root 且权限 0600，切勿写入前端或发布包。

## 日常核验

```sh
systemctl is-active chatbi chatbi-backup.timer
curl -fsS http://127.0.0.1:45197/healthz
curl -fsS https://chatbi.qingyang.ai/healthz
systemctl show chatbi -p MemoryCurrent -p NRestarts
df -h /var/lib/chatbi
```

从仓库或 Linux 发布包目录运行 `python3 ops/public-check.py`，对公开地址执行一次严格 HTTPS 检查。验证健康探针、匿名 API、首页跳转、客户标识、回调地址、PKCE、登录表单和缓存指令。脚本只显示检查步骤、证书到期和各段耗时，不打印 Cookie、重定向参数或页面内容。成功仅覆盖登录前流程。若遇到证书错误，保留校验和失败信息，分别从客户端及服务端复查。

线上匿名访问首页预期 302 至 /auth/login，授权服务跳转使用 PKCE S256，匿名访问 /api/auth/session 和 /api/workspace 应返回 401。健康检查只代表进程可响应。还需从外网打开首页，检查示例、SQL、CSV、空间隔离。Nginx 对 API 与注册登录设不同请求上限。服务运行上限 640 MiB 内存、一个 CPU 配额和 1 GiB SQLite 主库。达到限制前应排查用量、扩容或清理已获准删除的数据，不要直接删除数据库或 WAL 文件。

## 备份和回滚

数据库路径 /var/lib/chatbi/chatbi.sqlite。chatbi-backup.timer 每日 UTC 03:14 运行，部署已有实例前也会备份。SQLite 在线备份后做完整性和外键检查，在同机 backups 下保留最新三份。备份包含用户上传内容、会话摘要和账号凭证哈希，按生产敏感数据管理。未做跨机复制。

- 启用统一登录后，禁止把 v0.2 或更早的访客版本重新接回公网。代码回滚可进入上一个兼容认证的 /opt/chatbi/releases 子目录，执行 `bash ops/install.sh`，复测 HTTPS 和登录。保留当前数据库，先核对版本间数据兼容性。
- 验证备份时将副本恢复到单独的临时目录，指定独立 CHATBI_DB 和 PORT，使用回环地址检查。生产数据恢复必须先停写、保存当前主库和 WAL、确认恢复点及可能丢失的时间段，并明确获准后切换。切勿在运行中的目录覆盖主库。
- GitHub 的源码和发布附件不含用户数据、生产证书、账号和配置。服务器整机损坏时，同机备份无法保障恢复。

## v0.2 升级

已有数据库部署前，安装脚本先生成一致性备份，再以低权限用户在临时目录运行两次候选二进制的迁移，检查完整性、外键和原有账号、空间、数据源、问答、看板的行数。预检不启用网络监听、模型或定时报告。通过后才切换服务。旧版线性对话按原顺序读取，旧版看板保持固定快照。首次迁移会为已存在的每个数据源复制一份版本记录，预留所需磁盘和数据库余量。

一旦开始配置行列授权，不能将不识别这些授权的旧二进制直接接回公网。优先恢复到兼容权限表的版本，遇到不兼容时先隔离访问，核对备份与业务写入差异再制定回切方案。单机备份不能防范整机损毁。

从源码验证可执行文件时，用隔离的已关闭快照运行 `python3 ops/rehearse.py /path/to/backup.sqlite /path/to/chatbi`。用 `python3 ops/restore-check.py` 做完整的合成账号恢复演练需要源码、Bun 和依赖。Linux x64 附件可直接运行服务。
