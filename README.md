# 汇率转换 · FX Dynamic

静态版之后的重做版：**不再是"浏览器自己去拉 API"的静态页**，而是一个带后端、带数据库、能主动推送的服务。

<p align="center">
  <img src="docs/assets/preview-desktop.jpg" width="72%" alt="桌面端：SSE 连接状态、实时牌价与走势图">
  <img src="docs/assets/preview-mobile.jpg" width="20%" alt="移动端">
</p>

```
浏览器                         Node 22 单进程                       上游
  │  ① SSR 直出首屏（含汇率表）        │                                │
  │ ───────────────────────────────▶ │  RateService 每 15 分钟抓取 ──▶ er-api / ECB
  │  ② SSE 长连接订阅变更               │        │                       │
  │ ◀─────────────────────────────── │        ▼                       │
  │      rates / alert 事件            │   SQLite（日线 + 盘中快照）      │
  │  ③ 转换、走势、自选、提醒通过 API   │        │                       │
  │ ◀──────────────────────────────▶ │  提醒判定 / 历史查询             │
```

## 与静态版的关键差异

| 能力 | 静态版 | 本项目 |
| --- | --- | --- |
| 首屏 | HTML 空壳，JS 拉到数据才有内容 | **服务端渲染**，关掉 JS 也能看到当日牌价 |
| 数据链路 | 浏览器直连上游 / Edge Function 代理 | 后端聚合 + 服务端缓存 + 定时采集入库，前端只读同源接口 |
| 历史走势 | 仅 ECB 的 30 种货币 | **自有 SQLite 时序库**（首启回填 ECB 一年，之后逐日累积），并补充盘中快照 |
| 更新方式 | 打开页面才请求 | **SSE 服务端主动推送**，右上角状态灯 + 下次采集倒计时 |
| 到价提醒 | 页面开着才轮询，关掉就失效 | **服务端判定**，命中即落库并推送（页面刷新/多标签一致） |
| 自选 | localStorage，单浏览器 | 服务端按设备 cookie 存储，多标签同步 |
| 部署 | 纯静态托管（Pages） | 任意能跑 Node 的机器 / Docker，带数据库文件 |

## 技术选型（为什么零依赖）

- **运行时**：Node.js ≥ 22.5，只用内置模块 `node:http`、`node:sqlite`、`node:fetch`。
- **存储**：SQLite（WAL 模式），单文件 `data/fx.db`，备份就是拷文件。
- **渲染**：手写模板字符串做 SSR，首屏直出 8 组牌价 + 内联 SVG 迷你走势，无需等 JS。
- **推送**：SSE（`text/event-stream`）而不是 WebSocket——汇率是单向广播，SSE 更轻、断线自动重连、穿透代理更省心。
- **图表**：Canvas 手绘（DPR 适配、渐变面积、悬停十字线），不引 Chart.js。
- **零 `npm install`**：没有供应链风险，没有 `node_modules`，容器镜像小、启动快，`node server.js` 就是全部。

## 快速开始

```bash
cd fx-dynamic
node --version          # 需要 ≥ 22.5.0
npm start               # 或 node --disable-warning=ExperimentalWarning server.js
# → http://localhost:8787
```

首次启动会做两件事：回填 ECB 近一年日线（约 250 条，几秒），然后立即抓一次实时汇率。之后每 15 分钟一轮。

```bash
npm run smoke           # 37 项端到端断言：SSR / 行情 / 历史 / 自选 / 提醒 / SSE / 错误路由
npm run test:sse        # SSE 推送链路确定性验证（4 秒轮询的临时实例，验证 rates→alert 时序）
node scripts/backup.mjs # 在线备份：SQLite backup API 出单文件快照，不停服务
npm run verify:rates    # 三家独立源交叉核对 163 个币种，>5% 偏离会以退出码 1 报出来
```

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `FX_DATA_DIR` | `./data` | 数据目录 |
| `FX_DB` | `$FX_DATA_DIR/fx.db` | 数据库路径（优先级高于 `FX_DATA_DIR`） |
| `FX_POLL_MS` | `900000` | 采集间隔（毫秒），最小建议 60s |
| `FX_UPSTREAM_TIMEOUT` | `12000` | 单次上游请求超时 |

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/` | SSR 首页（含首屏数据与 bootstrap JSON） |
| GET | `/healthz` | 健康检查：上游状态、采集轮次、SSE 连接数、库统计 |
| GET | `/api/rates` | 当前全量汇率（USD 基准）+ 行情板 |
| GET | `/api/history?base=USD&quote=CNY&range=30D` | 走势；`range` ∈ `1D/7D/30D/90D/1Y` |
| GET | `/api/watch` | 自选列表（带实时价与日涨跌） |
| POST | `/api/watch` | `{base, quote}`，最多 12 组，幂等 |
| DELETE | `/api/watch` | `{base, quote}` |
| GET | `/api/alerts` | 提醒列表 |
| POST | `/api/alerts` | `{base, quote, dir: above\|below, target}`；**创建即判定**，条件已满足会立刻返回 `triggered: true` |
| POST | `/api/alerts/:id/rearm` | 已触发的提醒重新挂回监控 |
| DELETE | `/api/alerts/:id` | 删除提醒 |
| GET | `/api/stream` | SSE：`hello`（全量快照）、`rates`（采集后推送）、`alert`（本人提醒命中）、`status`（上游异常） |

写接口按设备限流 30 次/分钟；货币码、方向、目标值均做白名单/正数校验；SQL 全部参数绑定；SSR 输出统一 HTML 转义。

## 数据模型

| 表 | 用途 | 关键点 |
| --- | --- | --- |
| `latest` | 最近一次全量汇率 | 单行表，冷启动时先渲染它，避免白屏 |
| `daily(day, base, rates)` | 日线（USD 基准，JSON） | 每轮 upsert 当天，任意币种对由交叉汇率算出，保留 400 天 |
| `ticks(ts, rates)` | 盘中快照 | 支撑 1D 视图，保留 3 天 |
| `watchlist(device, base, quote)` | 自选 | 设备 cookie `fx_did` 隔离 |
| `alerts(...)` | 提醒 | `triggered_at` 非空即已触发，`last_rate` 记录最近一次判定值 |
| `events` | 提醒/系统事件流水 | 只留最近 500 条 |

降级策略：主源 `open.er-api.com`（上游 166 个代码，本站下架 3 个后 **163 种**）失败时自动切 ECB/Frankfurter（30 币种），并用上一轮全量数据补齐缺失币种，界面不会突然少一大半选项。

## 部署

完整的服务器落地步骤（通用版：任意 Linux + Docker 主机可照做，含 Nginx 全文、证书、备份恢复、排错表）见
**[docs/部署手册.md](docs/部署手册.md)**。文档不含任何具体主机/面板/厂商信息，可直接随仓库公开。
下面是精简版。

### Docker Compose（推荐）

```bash
docker compose up -d --build
curl -s http://127.0.0.1:8787/healthz
```

`docker-compose.yml` 只把 8787 绑到 `127.0.0.1`，公网访问走 Nginx 反代：

```bash
sudo cp deploy/nginx.conf /etc/nginx/conf.d/fx.conf
sudo nginx -t && sudo systemctl reload nginx
```

**SSE 必配**：`proxy_buffering off; proxy_read_timeout 1h;`（示例里已写好），否则事件会被 Nginx 缓存住，页面看着"不推送"。

### systemd（不用容器）

```ini
# /etc/systemd/system/fx-dynamic.service
[Unit]
Description=FX Dynamic
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=/opt/fx-dynamic
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server.js
Environment=PORT=8787 FX_DATA_DIR=/var/lib/fx-dynamic
Restart=always
RestartSec=3
User=www-data

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now fx-dynamic
```

## 目录结构

```
fx-dynamic/
├─ server.js              # HTTP 入口、路由、静态资源、cookie/限流
├─ src/
│  ├─ config.js           # 端口、采集间隔、行情板货币对、时间范围
│  ├─ db.js               # node:sqlite schema 与全部查询
│  ├─ provider.js         # er-api / Frankfurter 抓取与归一化
│  ├─ service.js          # 采集循环、降级合并、提醒判定、SSE 广播、历史
│  ├─ currency.js         # 币种元数据、交叉汇率、格式化
│  └─ views.js            # SSR 模板（首屏直出 + 内联 sparkline）
├─ public/assets/         # app.css / app.js（原生 JS，无构建）
├─ scripts/smoke.mjs      # 端到端验收（37 项）
├─ scripts/sse-check.mjs   # SSE 推送链路验证
├─ scripts/backup.mjs      # 在线备份（sqlite backup API）
├─ scripts/verify-rates.mjs # 多源交叉核对（覆盖率 + 偏差 + 异常币种）
├─ docs/部署手册.md         # 生产部署 runbook（通用版，可直接公开）
├─ docs/assets/            # README 预览图
├─ docs/币种清单.md         # 163 种清单 + 下架原因与判定规则
├─ deploy/nginx.conf      # 反代示例（含 SSE 配置）
├─ Dockerfile / docker-compose.yml
└─ data/fx.db             # 运行时生成，记得备份/挂卷
```

## 已知限制

1. **上游粒度是天**。`open.er-api.com` 与 ECB 都按交易日更新，所以"实时"指的是本站每 15 分钟去取一次；一天之内数字通常不变，1D 图是一条阶梯线，这是数据源决定的，不是推送坏了。
2. **ECB 只有 30 种货币有历史**。超出范围的货币对（如 AED）走势需本站自行积累，页面会提示"需由本站采集逐步积累"。
3. **提醒是服务端判定 + SSE 下发**，页面关闭也能在服务端命中并落库，但要收到浏览器通知仍需页面打开（或用 `events` 表接企业微信/邮件网关）。
4. **单进程内存态**。SSE 连接、采集状态都在进程内；多副本部署需要把广播换成 Redis Pub/Sub，当前规模（单机）不需要。
5. **上游个别币种数据不可靠，已做下架处理**。`npm run verify:rates` 会用 ECB / fawazahmed0 / floatrates
   三家交叉核对 163 个币种：`ZWG`、`ZWL` 上游返回占位值 `2.0`（实际 ZWG ≈ 26.7）、`SDG` 与独立源长期
   偏离约 15%，这三个已在 `src/provider.js` 的 `QUARANTINE` 清单里统一过滤（加一行即可增删）。
   剩余 `IRR` 属官方价 vs 市场价双轨（−5%），保留官方口径并在核对脚本里标为"已知差异"。
   其余币种偏差中位数 0.1% 量级。完整清单与逐条原因见 [docs/币种清单.md](docs/币种清单.md)。
6. `node:sqlite` 在 Node 22 仍标记 experimental，启动脚本已用 `--disable-warning` 静音；接口稳定，官方承诺在 24 转正。

## 许可证

[MIT](LICENSE) © 2026 MinaMiKune
