// Sends every admin an in-app notification from the server shell (used by deploy/release.sh after a rollback).
// Usage: node deploy/notice.mjs "message"
import Database from 'better-sqlite3';

const text = (process.argv[2] ?? '').trim().slice(0, 200);
if (!text) process.exit(0);
const db = new Database(process.env.DB_PATH || '/data/lightbox.db');
const ins = db.prepare(
  "INSERT INTO notifications (user_id, kind, title, body, href, created_at) VALUES (?, 'alert', ?, ?, '/admin?tab=health', ?)",
);
db.transaction(() => {
  for (const { id } of db.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled = 0").all())
    ins.run(
      id,
      text,
      'The site is running the previous version. The deploy log on GitHub says what failed.',
      Date.now(),
    );
})();
db.close();
