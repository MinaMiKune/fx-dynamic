/**
 * 在线备份：node scripts/backup.mjs
 * 使用 SQLite backup API 拷贝一致性快照，不需要停服务。
 * 环境变量：FX_DB / FX_DATA_DIR（与 server.js 一致）、FX_BACKUP_DIR、FX_BACKUP_KEEP_DAYS（默认 14）
 */
import fs from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { config } from '../src/config.js';

const dbPath = config.dbPath;
const outDir = process.env.FX_BACKUP_DIR || path.join(path.dirname(dbPath), 'backups');
const keepDays = Number(process.env.FX_BACKUP_KEEP_DAYS || 14);

if (!fs.existsSync(dbPath)) {
  console.error(`[backup] 数据库不存在：${dbPath}`);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const target = path.join(outDir, `fx-${stamp}.db`);

const source = new DatabaseSync(dbPath, { readOnly: true });
await backup(source, target);
source.close();

// 校验 + 把备份切回 DELETE 日志模式：checkpoint 后不带 -wal/-shm，单文件即可拷走
const verify = new DatabaseSync(target);
verify.exec('PRAGMA journal_mode = DELETE');
const integrity = verify.prepare('PRAGMA integrity_check').get();
const counts = verify
  .prepare('SELECT (SELECT COUNT(*) FROM daily) AS daily, (SELECT COUNT(*) FROM alerts) AS alerts')
  .get();
verify.close();
for (const suffix of ['-wal', '-shm']) fs.rmSync(target + suffix, { force: true });

const bytes = fs.statSync(target).size;
console.log(
  `[backup] ${target} (${(bytes / 1024).toFixed(1)} KB) integrity=${integrity?.integrity_check} daily=${counts?.daily} alerts=${counts?.alerts}`,
);

const cutoff = Date.now() - keepDays * 86400_000;
let removed = 0;
for (const file of fs.readdirSync(outDir)) {
  if (!/^fx-.*\.db$/.test(file)) continue;
  const full = path.join(outDir, file);
  if (fs.statSync(full).mtimeMs < cutoff) {
    fs.rmSync(full, { force: true });
    removed += 1;
  }
}
if (removed) console.log(`[backup] 清理 ${removed} 个超过 ${keepDays} 天的旧备份`);
