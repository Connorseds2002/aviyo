// The admin pages build SQL from table, column and order names in TABLES. Those names must stay plain
// identifiers from the code, so a value typed by a user can never reach the SQL text.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb, dropTestDb } from './helpers.js';

// The admin section definitions load the database module, so this file gets a database of its own first.
const dbName = `vqfa_names_${randomBytes(4).toString('hex')}`;
process.env.DB_NAME = dbName;
await createTestDb(dbName);
const { TABLES } = await import('../web/pages/admin/sections.js');
after(async () => { await (await import('../core/db.js')).pool.end(); await dropTestDb(dbName); });

const name = /^[a-z_]+$/;

test('admin table, column and order names are plain identifiers', () => {
  for (const [key, t] of Object.entries(TABLES)) {
    assert.match(t.table, name, `${key}: table`);
    for (const f of t.fields) assert.match(f.name, name, `${key}: field ${f.name}`);
    for (const part of t.order.split(',').map((p) => p.trim())) {
      assert.match(part, /^[a-z_]+( DESC| ASC)?$/i, `${key}: order "${part}"`);
    }
  }
});
