// Consistent snapshot of the live SQLite database (safe while the hub is running).
// usage: node backup-db.mjs <source.db> <target.db>
import { DatabaseSync } from 'node:sqlite';
const [src, dst] = process.argv.slice(2);
const db = new DatabaseSync(src, { readOnly: true });
db.prepare('VACUUM INTO ?').run(dst);
db.close();
