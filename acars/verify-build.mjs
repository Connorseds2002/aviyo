// Check the Windows release before GitHub uploads it. Run after `npm run build` on Windows.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { VA_NAME } from '../core/brand.js';

const packageInfo = JSON.parse(readFileSync('package.json', 'utf8'));
const setup = 'dist/aviyo-acars-setup.exe';
const versionFile = 'dist/version.txt';

assert.ok(existsSync(setup), `Build did not create ${setup}`);
assert.ok(statSync(setup).size > 500_000, 'The ACARS installer is too small to hold the app');
assert.equal(readFileSync(setup).subarray(0, 2).toString(), 'MZ', 'The ACARS installer is not a Windows program');
assert.ok(existsSync(versionFile), 'Build did not create dist/version.txt');
assert.equal(readFileSync(versionFile, 'utf8').trim(), packageInfo.version,
  'version.txt must match acars/package.json');

// installer.iss packs everything in dist/app, so these must be there.
for (const required of [
  `${VA_NAME} ACARS.exe`,
  'Microsoft.Web.WebView2.Core.dll',
  'Microsoft.Web.WebView2.WinForms.dll',
  'WebView2Loader.dll',
  'fsuipcClient.dll',
]) {
  assert.ok(existsSync(`dist/app/${required}`), `The installer would be missing ${required}`);
}

// With code signing set up (see build.mjs), the app, the setup and its uninstaller must carry a valid signature: a signed app
// refuses updates that aren't signed by the same publisher, so shipping an unsigned one would stop automatic updates.
if (process.env.AZURE_SIGNING_ACCOUNT) {
  for (const file of [`dist/app/${VA_NAME} ACARS.exe`, setup]) {
    const status = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-AuthenticodeSignature -LiteralPath '${file}').Status`], { encoding: 'utf8' }).trim();
    assert.equal(status, 'Valid', `${file} is not validly signed`);
  }
}

console.log(`Verified ACARS ${packageInfo.version}: installer, version and required runtime files are present.`);
