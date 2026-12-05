# 汇率转换 · FX Dynamic

自托管的实时汇率服务：Node.js 单进程提供 SSR 页面、REST 接口与 SSE 推送，SQLite 存储日线与盘中快照，前端零构建、运行时不依赖任何 npm 包。

- 线上实例：<https://fx.deepdarkfantastic.top>
- 代码仓库：<https://github.com/MinaMiKune/fx-dynamic>
- 静态版（姊妹仓库）：[汇率转换 · 静态版（fx-static）](https://github.com/MinaMiKune/fx-static)
- 完整部署 runbook（Nginx 全文、证书续期、排错表）：[docs/部署手册.md](docs/部署手册.md)
- 币种覆盖与可信度说明：[docs/币种清单.md](docs/币种清单.md)

两版怎么选先看下面第 4 节「与静态版的区别 / 如何选择」；除该节外，本文只覆盖部署与运维，架构说明、接口清单看代码。

## 界面预览

<p align="center">
  <img src="docs/assets/preview-desktop.jpg" width="68%" alt="桌面端：SSE 连接状态、实时牌价与走势图">
  &nbsp;&nbsp;
  <img src="docs/assets/preview-mobile.jpg" width="19%" alt="移动端：转换器、行情板与提醒">
</p>
<p align="center">
  <sub>桌面端：连接状态 · 实时牌价 · 走势图　｜　移动端：转换器 · 行情板 · 提醒</sub>
</p>

## 1. 运行环境要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Linux（Debian 13 实测）；Windows / macOS 可用于本地验证 |
| Node.js | **≥ 22.5.0**（使用内置 `node:sqlite` 与全局 `fetch`） |
| 容器方案 | Docker + Compose v2（`docker compose` 子命令） |
| 内存 | ≥ 1 GB |
| 磁盘 | 稳态 1–3 MB（WAL checkpoint 前峰值实测约 2.5 MB；256 天日线实测 200 KB，另加 3 天盘中快照与 WAL） |
| 出网 | 443 可达 `open.er-api.com`（主源）、`api.frankfurter.dev`（兜底与历史） |
| 入网端口 | 8787（默认只绑 `127.0.0.1`，对外由 Nginx 反代） |
| 外部依赖 | 无数据库、无 Redis、无消息队列、无需任何 API Key |

## 2. 依赖与版本约束

- **npm 依赖：0 个**。`package.json` 的 `dependencies` 为空，不需要 `npm install`。
- **运行使用的内置模块**：`node:http`、`node:sqlite`、`node:crypto`、全局 `fetch`。
- **Node 下限 22.5.0**（`engines` 字段）；`node:sqlite` 在 22.x 仍标记 experimental，启动命令已加
  `--disable-warning=ExperimentalWarning` 静默该告警。
- **容器镜像**：`node:22-alpine`；容器内以 **uid/gid 10001** 运行，宿主数据目录需按此属主授权。
- **前端**：原生 HTML/CSS/JS，无构建步骤、无 CDN 依赖。
- **上游数据源**：免费且无需密钥；上游返回 166 个货币代码，本站上线 163 个（3 个因数据不可信下架，
  见 [docs/币种清单.md](docs/币种清单.md)）。

## 3. 配置项

全部通过环境变量配置，**没有任何密钥/Token 类参数**（上游免鉴权）。不要往 compose 或镜像里写凭据。

| 变量 | 默认值 | 生产建议 | 说明 |
| --- | --- | --- | --- |
| `PORT` | `8787` | `8787` | 容器内监听端口 |
| `HOST` | `0.0.0.0` | `0.0.0.0` | 容器内必须 `0.0.0.0`，对外暴露范围由端口映射/反代控制 |
| `FX_DATA_DIR` | `./data` | `/data` | 镜像内数据目录，靠 volume 映射到宿主 |
| `FX_DB` | `$FX_DATA_DIR/fx.db` | 不设 | 仅在需要自定义库文件路径时使用 |
| `FX_POLL_MS` | `900000` | `900000` | 上游采集间隔（毫秒）；上游按交易日更新，不建议小于 `300000` |
| `FX_UPSTREAM_TIMEOUT` | `12000` | `12000` | 单次上游请求超时（毫秒） |
| `FX_BACKUP_DIR` | `<data>/backups` | 不设 | 备份输出目录 |
| `FX_BACKUP_KEEP_DAYS` | `14` | `14` | 备份保留天数 |
| `TZ` | 系统时区 | `Asia/Shanghai` | 影响日志与页面时间显示 |

部署相关的固定约定：

- 容器内数据目录固定为 `/data`，**改 `FX_DATA_DIR` 时必须同步改 volume 映射**，否则数据写丢。
- `docker-compose.yml` 默认 `ports: 127.0.0.1:8787:8787`，不要改成 `0.0.0.0` 除非明确要做无域名直连。
- SSE 连接数上限 500（`src/config.js` 的 `maxClients`），单实例内存态。

## 4. 与静态版的区别 / 如何选择

同一系列有两个独立仓库，**上游数据源相同，定位不同**：

- 本仓库（动态版）：**需要服务器**，Node.js 单进程自己抓汇率、存 SQLite、对外提供页面与 SSE 推送。
- [静态版 fx-static](https://github.com/MinaMiKune/fx-static)：**纯静态托管**，零构建、零后端依赖，可放 Cloudflare Pages / GitHub Pages。

### 4.1 维度对比

| 维度 | 本仓库（动态版） | [静态版 fx-static](https://github.com/MinaMiKune/fx-static) |
| --- | --- | --- |
| 架构 | Node.js ≥ 22.5 单进程，`node:http` + `node:sqlite` + 全局 `fetch`，SSR 直出 + 客户端原生 JS 增强，零 npm 依赖、无构建 | 纯静态 SPA，原生 JS，无框架无构建 |
| 部署 | Dockerfile + docker-compose，只绑 `127.0.0.1:8787`，需 Nginx 反代与 HTTPS | 静态托管：Cloudflare Pages / GitHub Pages / 任意静态服务器 |
| 后端依赖 | 必需（常驻进程） | 无（Cloudflare Pages Functions 仅为可选上游代理） |
| 数据存储 | 服务端 SQLite（WAL）：`latest`、`daily`（400 天）、`ticks`（3 天盘中点）、`watchlist`、`alerts`、`events` | 浏览器 `localStorage`，汇率缓存 3 天 |
| 币种 | 163（上游 166，下架数据不可信的 ZWG / ZWL / SDG） | 上游全部有效代码（约 166，含这 3 个未下架） |
| 历史 | 1D（`ticks`，每 15 分钟一点，攒够 2 点才出图）/ 7D / 30D / 90D / 1Y；ECB 首启回填约 255 天；非 ECB 货币对靠本站运行后逐日积累；SSR 内联 SVG sparkline | 7 / 30 / 90 / 365 天，仅 ECB 30 种；Canvas 手绘折线 |
| 提醒 | 服务端判定：创建时立即判定一次，之后每轮采集（默认 15 分钟）比对；命中经 SSE 推给**当前已连接的页面** + 浏览器通知；按设备 cookie 隔离；上限 20 | 纯前端：页面打开时检查 + 每 5 分钟轮询；页内 toast + 浏览器通知；上限 20 |
| 实时性 | SSE 推送（非 WebSocket），25 秒心跳，`/api/stream`；连接上限 500，单实例内存态 | 页面打开时拉取，之后 5 分钟轮询 |
| 多端 | 自选/提醒存服务端、按设备 cookie 隔离，**仍非账号体系，不支持跨设备同步** | 各端各自独立，无同步 |
| 离线 | **不支持**：SSR 依赖服务器，无 Service Worker，断网即不可用 | 支持：断网读缓存并提示「离线」 |
| 运维成本 | 服务器 + Docker + Nginx（SSE 必须 `proxy_buffering off`）+ 证书续期 + 在线备份 + 日志巡检；**多副本不支持** | 接近零：传文件即上线 |
| 附加能力 | 统一行情板（固定 8 个货币对）、写操作频控 30 次/分钟/设备、请求体 64 KB 上限、`scripts/backup.mjs` 在线备份 | — |

### 4.2 两版的共同点（避免误会）

- **上游完全相同**：实时 `open.er-api.com`，历史与兜底 Frankfurter / ECB。两版数值可能因抓取时点不同有细微差异，不是两套独立报价。
- **都不提供分钟级行情**：上游按日更新；本仓库默认 15 分钟轮询只是「保鲜」，不是实时 tick。
- **都没有账号系统、没有跨设备同步**。
- **提醒都只在页面/连接存在时送达**：本仓库靠 SSE 连接，静态版靠页面轮询。关页即停止；`events` 表有写入但**没有断线补发、没有离线收件箱**，也**没有邮件/Webhook**。两版都不适合关机、关页后的值守告警。
- 两个仓库**彼此独立**：不共享数据库或配置，也不支持互相同步数据。

### 4.3 如何选择

**选本仓库（动态版）**，如果你：要自托管；希望自选与提醒持久化在自己的服务器上；需要统一行情板与 163 币种实时牌价（约 30 种 ECB 货币有近一年日线，其余随运行逐日积累）；需要把自选/提醒存在服务端，并在命中时通过 SSE 推送到已打开的页面（推送时机为每轮采集，默认 15 分钟，不是秒级报价）；有服务器，且愿意承担 Docker、Nginx/HTTPS、备份与单实例约束的运维成本。

**选静态版**，如果你：要一个可公开分享的链接、零服务器、零运维、低成本；只需要「打开页面能查、能换、能看走势」；能接受提醒仅在页面打开时生效、历史只覆盖 30 种货币。

**不要为了「功能更全」盲目选本仓库**：它需要持续运维（反代、证书、备份、日志），单实例部署，且离线不可用。若只是想要一个能发出去的汇率小工具，静态版更合适。

---

## 5. 部署步骤

### 5.1 获取代码

```bash
sudo git clone https://github.com/MinaMiKune/fx-dynamic.git /srv/fx-dynamic
# 已有目录时改用增量同步（不要覆盖 data/）
# rsync -av --delete --exclude 'data/**' --exclude '.shots/**' ./fx-dynamic/ user@host:/srv/fx-dynamic/
```

### 5.2 建数据目录并授权

```bash
sudo mkdir -p /srv/fx-dynamic/data
sudo chown -R 10001:10001 /srv/fx-dynamic/data
```

> 必须先 clone 再建 `data/`：`git clone` 要求目标目录为空。

### 5.3 调整 compose

编辑 `/srv/fx-dynamic/docker-compose.yml`，生产环境只需确认三处：

```yaml
    volumes:
      - /srv/fx-dynamic/data:/data   # 1. 指向宿主数据盘
    ports:
      - "127.0.0.1:8787:8787"        # 2. 只绑本机，由 Nginx 对外
    environment:
      TZ: Asia/Shanghai              # 3. 时区
      FX_POLL_MS: "900000"           #    采集间隔
```

镜像已固定 `uid/gid 10001`，升级重建不会改变属主。

### 5.4 启动

```bash
cd /srv/fx-dynamic
docker compose up -d --build
docker compose ps
```

### 5.5 首启检查

首次启动会回填 ECB 近一年日线（约 250 条），随后立即抓取一次实时汇率，之后按 `FX_POLL_MS` 轮询。

```bash
docker logs --tail 30 fx-dynamic
```

正常日志：

```
[fx] 动态汇率服务已启动 → http://0.0.0.0:8787
[fx] 数据库 /data/fx.db
[fx] 已下架 3 个币种：ZWG, ZWL, SDG
[backfill] 回填 ECB 日线 255 天
```

### 5.6 接入 Nginx 与 HTTPS

80/443 已被现有 Nginx 占用时**复用它**，只新增一个站点配置；完整配置见
[`deploy/nginx.conf`](deploy/nginx.conf) 与 [部署手册第 3 节](docs/部署手册.md)。

```bash
cd /srv/fx-dynamic
sudo cp deploy/nginx.conf /etc/nginx/conf.d/fx-dynamic.conf
# 改 server_name 与证书路径后
sudo nginx -t && sudo systemctl reload nginx
```

反代必须保留下面几条——尤其是关闭缓冲，否则页面看着“不推送”：

```nginx
location = /api/stream {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_buffering off;          # SSE 关键
    proxy_read_timeout 1h;
    add_header X-Accel-Buffering no always;
}
```

证书可用 certbot 的 webroot 方式，续期后必须 reload Nginx：

```bash
sudo certbot certonly --webroot -w /var/www/html -d fx.example.com \
  --deploy-hook 'systemctl reload nginx'   # -w 必须与站点根目录一致
```

### 5.7 无域名临时方案

仅用于验证，没有 HTTPS，不要长期使用：

```yaml
    ports:
      - "0.0.0.0:8787:8787"
```

放行安全组/防火墙 8787 后访问 `http://<服务器IP>:8787`。

## 6. 启动与停止

| 场景 | 命令 |
| --- | --- |
| 直接运行（需 Node ≥ 22.5） | `npm start` |
| 等价命令 | `node --disable-warning=ExperimentalWarning server.js` |
| 容器启动/重建 | `docker compose up -d --build` |
| 查看状态 | `docker compose ps` |
| 跟随日志 | `docker logs -f --tail 100 fx-dynamic` |
| 重启 | `docker compose restart fx` |
| 停止 | `docker compose stop fx` |
| 查看版本 | `curl -s http://127.0.0.1:8787/healthz` 中的 `version` |

## 7. 健康检查与验证

### 7.1 健康检查

```bash
curl -s http://127.0.0.1:8787/healthz
```

```json
{"ok":true,"uptime":15830,"source":"er-api","polls":1,"clients":1,
 "db":{"path":"/data/fx.db","bytes":200000,"daily":256,"ticks":6,"alerts":0,"watch":0,"events":0},
 "version":"1.0.0"}
```

判读：`ok:true`、`db.daily ≥ 250`（回填完成）、`source` 为 `er-api` 或降级后的 `ecb`。
容器自身的健康状态看 `docker compose ps` 是否为 `healthy`（compose 内置 healthcheck 调的就是该接口）。

### 7.2 页面与接口

```bash
curl -s http://127.0.0.1:8787/ | grep -o '<title>[^<]*'   # <title>汇率转换 · FX Live
curl -s http://127.0.0.1:8787/api/rates | head -c 200
```

### 7.3 SSE 推送

```bash
curl -N --max-time 4 http://127.0.0.1:8787/api/stream | head -3
# retry: 4000
# event: hello
```

经 Nginx 再验一次：`curl -N --max-time 4 https://fx.example.com/api/stream`，同样应立刻出现 `hello`；
卡住无输出说明缓冲没关。

### 7.4 回归与数据校验（可选）

```bash
npm run smoke                                  # 37 项接口/页面断言（默认打 127.0.0.1:8787）
docker exec fx-dynamic node scripts/verify-rates.mjs   # 三家独立源交叉核对 163 个币种，退出码 0 为通过
```

## 8. 运维注意事项

### 8.1 日志

```bash
docker logs -f --tail 100 fx-dynamic       # 应用日志（[poll] / [alert] / [backfill]）
sudo tail -f /var/log/nginx/fx.error.log    # 反代错误
```

### 8.2 备份与恢复

在线备份（SQLite backup API，不停服务），输出单文件快照：

```bash
docker exec fx-dynamic node scripts/backup.mjs
# [backup] /data/backups/fx-20261204-121000.db (200.0 KB) integrity=ok daily=256 alerts=0
```

每日定时（`crontab -e`，默认保留 14 天）：

```cron
10 4 * * * docker exec fx-dynamic node scripts/backup.mjs >> /var/log/fx-backup.log 2>&1
```

恢复：

```bash
cd /srv/fx-dynamic
docker compose stop fx
sudo cp data/backups/fx-20261204-121000.db data/fx.db
sudo rm -f data/fx.db-wal data/fx.db-shm
sudo chown 10001:10001 data/fx.db
docker compose start fx
```

### 8.3 升级与回滚

```bash
# 升级：保留旧镜像再重建
docker image tag fx-dynamic:1.0.0 fx-dynamic:rollback
cd /srv/fx-dynamic && git pull
docker compose up -d --build
curl -s http://127.0.0.1:8787/healthz
```

```bash
# 回滚
cd /srv/fx-dynamic
docker image tag fx-dynamic:rollback fx-dynamic:1.0.0
docker compose up -d --no-build --force-recreate
```

表结构使用 `CREATE TABLE IF NOT EXISTS`，升级不清数据；`data/` 在宿主目录，`git pull` 不会覆盖。

### 8.4 端口与网络

- 应用只监听 8787，默认绑定 `127.0.0.1`；对外统一走 Nginx 的 80/443。
- 服务器需能出网访问 `open.er-api.com`、`api.frankfurter.dev`（HTTPS 443）。
- 若前置 CDN/WAF，需放行 `text/event-stream` 且关闭响应缓冲，否则 SSE 会被拦截或延迟。
- 反向代理的 `proxy_read_timeout` 要大于心跳间隔（心跳 25 秒，示例配 1 小时）。

### 8.5 数据与持久化

- 数据全部在 `/data`：`fx.db`（主库，WAL 模式）、`fx.db-wal`、`fx.db-shm`、`backups/`。
- 备份/迁移必须连同 `-wal` 一起考虑；用 `scripts/backup.mjs` 生成的一致性快照可单文件拷走。
- 单实例部署；SSE 连接与采集状态保存在进程内存，多副本需要额外的广播机制（当前未实现）。

### 8.6 常见故障

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 502 Bad Gateway | 容器未起或端口不符 | `docker compose ps`；`curl 127.0.0.1:8787/healthz` |
| 页面数字不动、状态灯常亮“连接中” | SSE 被代理缓冲 | 确认 `/api/stream` 有 `proxy_buffering off` 与 `X-Accel-Buffering no` |
| 启动即退出，日志 `SQLITE_CANTOPEN` | `/data` 属主不是 10001 | `chown -R 10001:10001 /srv/fx-dynamic/data` |
| 币种只剩 30 个 | 主源超时，已降级 ECB | 查日志 `er-api:` 报错；检查服务器出网 |
| `nginx -t` 报 `cannot load certificate` | 证书路径不对 | 按实际证书路径修改站点配置 |
| 证书 90 天后失效 | 续期未 reload | 补 `--deploy-hook`，`certbot renew --dry-run` 验证 |
| 页面时间差 8 小时 | 未设时区 | compose 中 `TZ: Asia/Shanghai` 后 `up -d` |
| `port is already allocated` | 8787 被占用 | `ss -ltnp \| grep 8787` |
| 磁盘占用异常 | 数据写在系统盘 | volume 改到数据盘并迁移 `fx.db` |

## 9. 关键路径

| 路径 | 说明 |
| --- | --- |
| `/srv/fx-dynamic` | 代码目录（`git pull` 更新） |
| `/srv/fx-dynamic/data/fx.db` | SQLite 主库 |
| `/srv/fx-dynamic/data/backups/` | 备份快照 |
| `/srv/fx-dynamic/scripts/backup.mjs` | 在线备份脚本 |
| `/srv/fx-dynamic/deploy/nginx.conf` | 反代示例（含 SSE 配置） |
| `/srv/fx-dynamic/docs/部署手册.md` | 完整部署 runbook |

## 10. 许可证

[MIT](LICENSE) © 2026 MinaMiKune
