# syntax=docker/dockerfile:1
# 单阶段即可：零依赖，无需 npm install
FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    FX_DATA_DIR=/data \
    TZ=Asia/Shanghai

COPY package.json ./
COPY server.js ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts

# 固定 uid/gid=10001：bind mount 数据目录时按这个属主 chown，避免容器内不可写
RUN mkdir -p /data \
    && addgroup -g 10001 -S fx \
    && adduser -u 10001 -S fx -G fx \
    && chown -R fx:fx /data /app

# 构建期就验证内置 SQLite 可用（Node 22 早期版本需要 --experimental-sqlite，早点暴露别等到运行）
RUN node --disable-warning=ExperimentalWarning -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE t (x INTEGER)'); db.close(); console.log('node:sqlite ok');"

USER 10001:10001
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
