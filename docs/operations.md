# 部署和恢复

## Linux x64 单机版

从仓库根目录执行 `bash ops/package.sh`，得到 artifacts/chatbi-linux-x64.tar.gz 与 SHA256SUMS。包内有自带 Bun 运行时的服务和 dist 目录。在解压位置执行 `./chatbi`，默认只监听本机回环地址。自托管建议用独立低权限账号，并把 CHATBI_DB 指向发布目录之外的持久卷。

仓库内 ops 配置专用于 chatbi.qingyang.ai，有现成的 HTTPS 源站证书和 Cloudflare 代理。其他环境需先替换主机名、证书路径与端口。部署主机须提供 systemd、Nginx 和 Python 3。CHATBI_ORIGIN 必须等于浏览器访问的协议和域名，公网 HTTPS 设 CHATBI_SECURE_COOKIE=1。

本机完成检查和打包后，`bash ops/deploy.sh vps` 将压缩包和校验文件上传到独立发布目录并核验。install.sh 安装专用账号、站点配置、服务和备份定时器，检查 Nginx 后切换 /opt/chatbi/current。检查失败将尝试恢复上一个版本和配置。脚本不操作 DNS。只在对应子域名代理到本机且证书有效时开放访问。可选的模型环境变量单独写入 /etc/chatbi/runtime.env，文件归 root 且权限 0600，切勿写入前端或发布包。

## 日常核验

```sh
systemctl is-active chatbi chatbi-backup.timer
curl -fsS http://127.0.0.1:45197/healthz
curl -fsS https://chatbi.qingyang.ai/healthz
systemctl show chatbi -p MemoryCurrent -p NRestarts
df -h /var/lib/chatbi
```

健康检查只代表进程可响应。还需从外网打开首页，检查示例、SQL、CSV、空间隔离。Nginx 对 API 与注册登录设不同请求上限。服务运行上限 640 MiB 内存、一个 CPU 配额和 1 GiB SQLite 主库。达到限制前应排查用量、扩容或清理已获准删除的数据，不要直接删除数据库或 WAL 文件。

## 备份和回滚

数据库路径 /var/lib/chatbi/chatbi.sqlite。chatbi-backup.timer 每日 UTC 03:14 运行，部署已有实例前也会备份。SQLite 在线备份后做完整性和外键检查，在同机 backups 下保留最新三份。备份包含用户上传内容、会话摘要和账号凭证哈希，按生产敏感数据管理。未做跨机复制。

- 代码回滚可进入上一个 /opt/chatbi/releases 子目录，执行 `bash ops/install.sh`，复测 HTTPS 和登录。保留当前数据库，先核对版本间数据兼容性。
- 验证备份时将副本恢复到单独的临时目录，指定独立 CHATBI_DB 和 PORT，使用回环地址检查。生产数据恢复必须先停写、保存当前主库和 WAL、确认恢复点及可能丢失的时间段，并明确获准后切换。切勿在运行中的目录覆盖主库。
- GitHub 的源码和发布附件不含用户数据、生产证书、账号和配置。服务器整机损坏时，同机备份无法保障恢复。
