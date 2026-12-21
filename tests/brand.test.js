// VA_NAME: the same code run as another airline shows that airline's name and never vQFA's name, logo, support page or app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';

const CODE = `
const brand = await import('./core/brand.js'), config = await import('./core/config.js');
const { welcomeEmail } = await import('./core/emails.js');
const { pullFromGitHub } = await import('./core/acars-pull.js');
const pull = await pullFromGitHub(() => { throw new Error('asked GitHub'); }).catch((e) => e.message);
console.log(JSON.stringify({ name: brand.VA_NAME, slug: brand.VA_SLUG, art: Object.values(brand.ART).filter(Boolean).length,
  repo: config.ACARS_GITHUB_REPO, support: config.SUPPORT_URL, from: config.MAIL_FROM, pull, mail: JSON.stringify(welcomeEmail({ name: 'Amy Lee' }, 'AVY0001')) }));`;
const env = (VA_NAME) => ({ ...process.env, VA_NAME, BASE_URL: 'https://crew.test', MAIL_FROM: '', SUPPORT_URL: '', DISCORD_INVITE: '', ACARS_GITHUB_REPO: '' });
const run = (name) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', CODE], { env: env(name), encoding: 'utf8' }));

test('no VA_NAME: vQFA, as before', () => {
  const v = run('');
  assert.deepEqual([v.name, v.slug, v.art, v.repo, v.support, v.from, v.pull],
    ['vQFA', 'vqfa', 5, 'vqfa/acars', 'https://vqfa.co.uk/tickets', 'vQFA <noreply@crew.test>', 'asked GitHub']);
  assert.match(v.mail, /Welcome to vQFA/);
});

test('VA_NAME=Aviyo: its own name everywhere, nothing of vQFA', () => {
  const a = run('Aviyo');
  assert.deepEqual([a.name, a.slug, a.repo, a.support, a.from], ['Aviyo', 'aviyo', '', 'https://crew.test', 'Aviyo <noreply@crew.test>']);
  assert.match(a.pull, /Set ACARS_GITHUB_REPO/);
  assert.match(a.mail, /Welcome to Aviyo/);
  assert.doesNotMatch(a.mail, /vqfa/i);
});

test('a VA_NAME that could break a file name or mail header stops the start', () => {
  for (const bad of ['Avi"yo', 'Avi<yo>', '../x', 'a\nb', '-x']) {
    assert.match(spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./core/brand.js')"], { env: env(bad), encoding: 'utf8' }).stderr, /VA_NAME must be/, bad);
  }
});
