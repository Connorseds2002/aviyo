// Exposure tests: nothing secret is reachable from the public website. Boots the real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useServer } from './helpers.js';

const { ready, get } = useServer(3995);

// Files that must never be served: keys, the database, backups, source code, git data.
const hidden = [
  '/.env', '/.env.local', '/.git/config', '/.git/HEAD', '/.gitignore', '/vqfa.db', '/t.db', '/backups/', '/server.js',
  '/package.json', '/core/auth.js', '/core/db.js', '/core/config.js', '/api/index.js', '/api/acars.js', '/web/index.js', '/web/views.js', '/tests/helpers.js', '/node_modules/',
  '/%2e%2e/server.js', '/..%2fserver.js', '/web/assets/../../server.js', '/..\\server.js',
];

test('files with keys, data or source code are not served', async () => {
  await ready;
  for (const path of hidden) {
    const res = await get(path);
    const body = await res.text();
    assert.notEqual(res.status, 200, `${path} was served`);
    assert.doesNotMatch(body, /SESSION_SECRET|DISCORD_BOT_TOKEN|SQLite format|import \{|DB_PATH=|\[git\]/, `${path} leaked content`);
  }
});

test('public JSON API shows no pilot email addresses', async () => {
  await ready;
  for (const path of ['/api/routes', '/api/events']) {
    const res = await get(path);
    if (res.status !== 200) continue; // empty site: nothing to leak
    assert.doesNotMatch(await res.text(), /[\w.+-]+@[\w-]+\.[\w.]+/, `${path} shows an email`);
  }
});

test('members and admin pages send visitors to log in', async () => {
  await ready;
  for (const path of ['/dashboard', '/admin', '/admin/review']) {
    const res = await get(path);
    assert.ok([301, 302, 303, 401, 403].includes(res.status), `${path} answered ${res.status} to a visitor`);
  }
});
