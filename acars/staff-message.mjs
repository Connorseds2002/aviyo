// After a successful build (.github/workflows/acars-build.yml): tells staff on Discord which version was built and what changed.
// Needs the DISCORD_STAFF_WEBHOOK repository secret (Discord: staff channel > Edit channel > Integrations > Webhooks).
// Changes: commits to acars/ in this push; a manual run lists the last 15.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { VA_NAME } from '../core/brand.js';

const { DISCORD_STAFF_WEBHOOK: hook, BEFORE, GITHUB_SHA: sha, RUN_URL, AVIYO_URL } = process.env;
if (!hook) {
  console.log('DISCORD_STAFF_WEBHOOK is not set: no staff message.');
  process.exit(0);
}
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
// shortcut: a build cancelled by a newer push leaves its commits out of every message; tag each version and log between tags if staff miss changes.
const pushed = BEFORE && !/^0+$/.test(BEFORE);
const range = pushed ? [`${BEFORE}..${sha}`] : ['-15', sha];
const changes = execFileSync('git', ['log', '--no-merges', '--format=• %s (%an, %h)', ...range, '--', '.'], { encoding: 'utf8' }).trim();

const description = [
  `**Changes**\n${changes || 'No app changes in this push (rebuilt by hand, or only the build settings changed).'}`.slice(0, 3500),
  `**Release it:** download the artifact from the build, put \`aviyo-acars-setup.exe\` and then \`version.txt\` in \`acars/dist/\` on the server,`
    + ' then press **Announce to members** in the crew centre at Admin › Overview.',
].join('\n\n');

const res = await fetch(hook, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    username: `${VA_NAME} ACARS builds`,
    allowed_mentions: { parse: [] }, // a commit message saying @everyone mustn't ping anyone
    embeds: [{
      title: `🛠️ ${VA_NAME} ACARS ${version} built`, url: RUN_URL, description, color: 0x3b6fd8,
      fields: [
        { name: 'Version', value: version, inline: true },
        { name: 'Commit', value: sha.slice(0, 7), inline: true },
        { name: 'Crew centre', value: AVIYO_URL || 'not set (AVIYO_URL)', inline: true },
      ],
      footer: { text: 'Build artifacts are kept for 30 days' }, timestamp: new Date().toISOString(),
    }],
  }),
});
if (!res.ok) throw new Error(`Discord webhook replied ${res.status}: ${await res.text()}`);
console.log(`Told staff about ${version}.`);
