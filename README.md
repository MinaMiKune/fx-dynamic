# 汇率转换 · FX Dynamic

自托管的实时汇率服务：Node.js 单进程提供 SSR 页面、REST 接口与 SSE 推送，SQLite 存储日线与盘中快照，前端零构建、运行时不依赖任何 npm 包。

- 线上实例：<https://fx.deepdarkfantastic.top>
- 代码仓库：<https://github.com/MinaMiKune/fx-dynamic>
- 完整部署 runbook（Nginx 全文、证书续期、排错表）：[docs/部署手册.md](docs/部署手册.md)
- 币种覆盖与可信度说明：[docs/币种清单.md](docs/币种清单.md)

本文只覆盖部署与运维。架构说明、接口清单看代码。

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
| 磁盘 | 稳态 1–2 MB（256 天日线实测 200 KB，另加 3 天盘中快照与 WAL） |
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

## 4. 部署步骤

### 4.1 获取代码

```bash
sudo git clone https://github.com/MinaMiKune/fx-dynamic.git /srv/fx-dynamic
# 已有目录时改用增量同步（不要覆盖 data/）
# rsync -av --delete --exclude 'data/**' --exclude '.shots/**' ./fx-dynamic/ user@host:/srv/fx-dynamic/
```

### 4.2 建数据目录并授权

```bash
sudo mkdir -p /srv/fx-dynamic/data
sudo chown -R 10001:10001 /srv/fx-dynamic/data
```

> 必须先 clone 再建 `data/`：`git clone` 要求目标目录为空。

### 4.3 调整 compose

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

### 4.4 启动

```bash
cd /srv/fx-dynamic
docker compose up -d --build
docker compose ps
```

### 4.5 首启检查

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

### 4.6 接入 Nginx 与 HTTPS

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

### 4.7 无域名临时方案

仅用于验证，没有 HTTPS，不要长期使用：

```yaml
    ports:
      - "0.0.0.0:8787:8787"
```

放行安全组/防火墙 8787 后访问 `http://<服务器IP>:8787`。

## 5. 启动与停止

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

## 6. 健康检查与验证

### 6.1 健康检查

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

### 6.2 页面与接口

```bash
curl -s http://127.0.0.1:8787/ | grep -o '<title>[^<]*'   # <title>汇率转换 · FX Live
curl -s http://127.0.0.1:8787/api/rates | head -c 200
```

### 6.3 SSE 推送

```bash
curl -N --max-time 4 http://127.0.0.1:8787/api/stream | head -3
# retry: 4000
# event: hello
```

经 Nginx 再验一次：`curl -N --max-time 4 https://fx.example.com/api/stream`，同样应立刻出现 `hello`；
卡住无输出说明缓冲没关。

### 6.4 回归与数据校验（可选）

```bash
npm run smoke                                  # 37 项接口/页面断言（默认打 127.0.0.1:8787）
docker exec fx-dynamic node scripts/verify-rates.mjs   # 三家独立源交叉核对 163 个币种，退出码 0 为通过
```

## 7. 运维注意事项

### 7.1 日志

```bash
docker logs -f --tail 100 fx-dynamic       # 应用日志（[poll] / [alert] / [backfill]）
sudo tail -f /var/log/nginx/fx.error.log    # 反代错误
```

### 7.2 备份与恢复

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

### 7.3 升级与回滚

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

### 7.4 端口与网络

- 应用只监听 8787，默认绑定 `127.0.0.1`；对外统一走 Nginx 的 80/443。
- 服务器需能出网访问 `open.er-api.com`、`api.frankfurter.dev`（HTTPS 443）。
- 若前置 CDN/WAF，需放行 `text/event-stream` 且关闭响应缓冲，否则 SSE 会被拦截或延迟。
- 反向代理的 `proxy_read_timeout` 要大于心跳间隔（心跳 25 秒，示例配 1 小时）。

### 7.5 数据与持久化

- 数据全部在 `/data`：`fx.db`（主库，WAL 模式）、`fx.db-wal`、`fx.db-shm`、`backups/`。
- 备份/迁移必须连同 `-wal` 一起考虑；用 `scripts/backup.mjs` 生成的一致性快照可单文件拷走。
- 单实例部署；SSE 连接与采集状态保存在进程内存，多副本需要额外的广播机制（当前未实现）。

### 7.6 常见故障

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

## 8. 关键路径

| 路径 | 说明 |
| --- | --- |
| `/srv/fx-dynamic` | 代码目录（`git pull` 更新） |
| `/srv/fx-dynamic/data/fx.db` | SQLite 主库 |
| `/srv/fx-dynamic/data/backups/` | 备份快照 |
| `/srv/fx-dynamic/scripts/backup.mjs` | 在线备份脚本 |
| `/srv/fx-dynamic/deploy/nginx.conf` | 反代示例（含 SSE 配置） |
| `/srv/fx-dynamic/docs/部署手册.md` | 完整部署 runbook |

## 9. 许可证

[MIT](LICENSE) © 2026 MinaMiKune
