const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { getBaseDataPath } = require('../config');

let db = null;

function getDb() {
  if (db) return db;
  const dbPath = path.join(getBaseDataPath(), 'EmailCache.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      accountId TEXT NOT NULL,
      folder TEXT NOT NULL,
      uid TEXT NOT NULL,
      subject TEXT DEFAULT '',
      sender TEXT DEFAULT '',
      date TEXT DEFAULT '',
      received INTEGER DEFAULT 0,
      PRIMARY KEY (accountId, folder, uid)
    );
    CREATE INDEX IF NOT EXISTS idx_messages_acc_folder_received
      ON messages(accountId, folder, received DESC);
  `);
  return db;
}

// 批量写入/更新邮件元数据
function saveMessages(accountId, folder, messages) {
  if (!Array.isArray(messages) || messages.length === 0) return;
  const database = getDb();
  const stmt = database.prepare(`
    INSERT INTO messages
      (accountId, folder, uid, subject, sender, date, received)
    VALUES
      (@accountId, @folder, @uid, @subject, @sender, @date, @received)
    ON CONFLICT(accountId, folder, uid) DO UPDATE SET
      subject = excluded.subject,
      sender = excluded.sender,
      date = excluded.date,
      received = excluded.received
  `);
  const insertAll = database.transaction((msgs) => {
    for (const m of msgs) {
      stmt.run({
        accountId,
        folder,
        uid: String(m.uid),
        subject: m.subject || '',
        sender: m.from || '',
        date: m.date || '',
        received: typeof m.received === 'number' ? m.received : 0
      });
    }
  });
  insertAll(messages);
}

// 读取缓存元数据，按时间倒序返回最新在前；offset 支持分页
function getCachedMessages(accountId, folder, limit = 50, offset = 0) {
  const database = getDb();
  const stmt = database.prepare(`
    SELECT uid, subject, sender AS "from", date
    FROM messages
    WHERE accountId = ? AND folder = ?
    ORDER BY received DESC
    LIMIT ? OFFSET ?
  `);
  return stmt.all(accountId, folder, limit, offset);
}

// 统计缓存条目数与数据库文件大小
function getCacheStats() {
  const dbPath = path.join(getBaseDataPath(), 'EmailCache.db');
  let size = 0;
  try {
    size = fs.statSync(dbPath).size;
  } catch (err) {
    // 数据库尚未创建
    return { count: 0, size: 0 };
  }
  const database = getDb();
  const row = database.prepare('SELECT COUNT(*) AS count FROM messages').get();
  return { count: row ? row.count : 0, size };
}

// 删除单封邮件的缓存（按账户 + uid，跨文件夹清除）
function removeMessage(accountId, uid) {
  if (accountId == null || uid == null) return;
  const database = getDb();
  database.prepare('DELETE FROM messages WHERE accountId = ? AND uid = ?')
    .run(String(accountId), String(uid));
}

// 删除某个账户的全部缓存（移除账户时调用）
function clearAccount(accountId) {
  if (accountId == null) return;
  const database = getDb();
  database.prepare('DELETE FROM messages WHERE accountId = ?').run(String(accountId));
}

// 重置缓存：关闭连接并删除数据库文件（含 WAL/SHM）
function clearCache() {
  if (db) {
    try { db.close(); } catch (err) {}
    db = null;
  }
  const dbPath = path.join(getBaseDataPath(), 'EmailCache.db');
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix); } catch (err) {}
  }
}

module.exports = {
  saveMessages,
  getCachedMessages,
  getCacheStats,
  removeMessage,
  clearAccount,
  clearCache
};