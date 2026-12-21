// Builds dist/aviyo-acars-setup.exe, the Windows installer pilots download. Windows only. It installs (installer.iss):
//   vQFA ACARS.exe          the whole app (app/*.cs, C#): the window, the simulator connection and the crew centre calls
//   Microsoft.Web.WebView2.*.dll, WebView2Loader.dll   Microsoft's WebView2 files the window needs
//   fsuipcClient.dll        FSUIPC Client DLL for .NET by Paul Henty (free to redistribute; the app must credit it: see ui.html)
// Needs nothing beyond Node (to run this script) and Windows: the C# compiler, the DLLs and Inno Setup come from nuget.org, kept in dist/.
// Usage: npm run build. For an app pilots can use, set AVIYO_URL to the crew centre's address first, e.g.  $env:AVIYO_URL='https://crew.vqfa.example'; npm run build
//        Optional: AVIYO_API_URL, the address the app sends its API calls to (login, bookings, PIREPs, updates), e.g.
//        https://api.vqfa.co.uk. It must reach the same crew centre server (its API_URL setting). Unset = AVIYO_URL.
//        Website pages the app opens in the browser (logging in, the installer link) always use AVIYO_URL.
//        npm test   compiles and runs only the flight tests (app/FlightTest.cs)
//        Optional: VA_NAME, the airline the app is for (unset = vQFA). Its pictures: web/assets/<name>/ (see core/brand.js).
// Code signing (optional, so Windows SmartScreen doesn't warn pilots): with Azure Artifact Signing set up, set
//   AZURE_SIGNING_ENDPOINT  e.g. https://eus.codesigning.azure.net (the region of your signing account)
//   AZURE_SIGNING_ACCOUNT   the signing account's name
//   AZURE_SIGNING_PROFILE   its certificate profile's name
//   AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET   an app registration with the "Artifact Signing Certificate Profile Signer" role
// and the app, the installer and its uninstaller are signed. Without them, the build is unsigned as before.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ART, IS_VQFA, VA_NAME } from '../core/brand.js';

const TAR = join(process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe'); // Windows' own tar reads and writes zip files
const APP = 'dist/app';
// The crew centre's address is optional. Without it this is a test build that only talks to a crew centre on this computer:
// it runs, but pilots can't log in with it, so GitHub only releases it as a pre-release.
const SITE = process.env.AVIYO_URL || 'http://localhost:3000';
if (process.argv[2] !== 'test' && !process.env.AVIYO_URL) console.warn('AVIYO_URL is not set: test build, for a crew centre on this computer only.');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
mkdirSync('dist', { recursive: true });

// Downloads a nuget.org package once into dist/ and returns its folder.
async function nuget(id, ver) {
  const dir = `dist/${id}-${ver}`;
  if (existsSync(`${dir}/.done`)) return dir;
  const res = await fetch(`https://api.nuget.org/v3-flatcontainer/${id}/${ver}/${id}.${ver}.nupkg`);
  if (!res.ok) throw new Error(`Downloading ${id} failed: ${res.status}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}.zip`, Buffer.from(await res.arrayBuffer()));
  execFileSync(TAR, ['-xf', `${dir}.zip`, '-C', dir]);
  writeFileSync(`${dir}/.done`, '');
  return dir;
}

// Current C# (Roslyn), building for the .NET Framework 4.8 that is part of Windows 10/11.
const CSC = `${await nuget('microsoft.net.compilers.toolset', '4.12.0')}/tasks/net472/csc.exe`;
const csc = (args) => execFileSync(CSC, ['-nologo', '-optimize', '-platform:x64', '-r:System.Web.Extensions.dll', '-r:System.Security.dll', ...args], { stdio: 'inherit' });

// Signing with Azure Artifact Signing: Microsoft's signtool plus its plug-in, both from nuget.org. null = not set up.
const SIGNING = ['AZURE_SIGNING_ENDPOINT', 'AZURE_SIGNING_ACCOUNT', 'AZURE_SIGNING_PROFILE'].map((k) => process.env[k]);
async function signCommand() {
  if (process.argv[2] === 'test' || SIGNING.some((v) => !v)) return null;
  const signtool = resolve(`${await nuget('microsoft.windows.sdk.buildtools', '10.0.28000.2705')}/bin/10.0.28000.0/x64/signtool.exe`);
  const dlib = resolve(`${await nuget('microsoft.artifactsigning.client', '1.0.146')}/bin/x64/Azure.CodeSigning.Dlib.dll`);
  const metadata = resolve('dist/signing.json');
  writeFileSync(metadata, JSON.stringify({ Endpoint: SIGNING[0], CodeSigningAccountName: SIGNING[1], CertificateProfileName: SIGNING[2] }));
  // Timestamped, so the signature stays valid after the short-lived signing certificate expires.
  return [signtool, 'sign', '/fd', 'SHA256', '/tr', 'http://timestamp.acs.microsoft.com', '/td', 'SHA256', '/dlib', dlib, '/dmdf', metadata];
}
const SIGN = await signCommand();
if (SIGNING.some(Boolean) && !SIGN && process.argv[2] !== 'test') throw new Error('Code signing is half set up: set all of AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT and AZURE_SIGNING_PROFILE, or none.');

// The airline's name, for both the tests and the app.
writeFileSync('dist/Brand.cs', `static class Brand { public const string Name = ${JSON.stringify(VA_NAME)}; }\n`);

// 1. Flight tests first: no point building an app that fails them.
csc(['-target:exe', '-nowarn:649', '-out:dist/flight-test.exe', 'dist\\Brand.cs', 'app\\Flight.cs', 'app\\Checks.cs', 'app\\Presence.cs', 'app\\FlightTest.cs']);
execFileSync('dist/flight-test.exe', { stdio: 'inherit' });

// The crew centre address built into the app. The pilot's key goes to it in every request, so https only
// (plain http just for testing on this computer), and no spaces or quotes: it's also opened in the browser.
function crewUrl(value) {
  const url = value.trim().replace(/\/+$/, '');
  if (/^https:\/\/[^\s"'<>^&|]+$/.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) return url;
  throw new Error(`AVIYO_URL must be the crew centre's https:// address, not "${value}"`);
}
assert.equal(crewUrl(' https://crew.vqfa.co.uk/ '), 'https://crew.vqfa.co.uk');
assert.equal(crewUrl('http://localhost:3000'), 'http://localhost:3000');
for (const bad of ['http://crew.vqfa.co.uk', 'https://a.com" & calc', 'ftp://x', '']) assert.throws(() => crewUrl(bad), `allowed ${bad}`);
if (process.argv[2] === 'test') process.exit(0);

// 2. The DLLs the app uses, next to it.
rmSync(APP, { recursive: true, force: true });
mkdirSync(APP, { recursive: true });
const webview2 = await nuget('microsoft.web.webview2', '1.0.4314.35');
const lib = `${webview2}/lib/net462`;
for (const dll of ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll']) copyFileSync(`${lib}/${dll}`, `${APP}/${dll}`);
copyFileSync(`${webview2}/runtimes/win-x64/native/WebView2Loader.dll`, `${APP}/WebView2Loader.dll`);
const fsuipc = `${await nuget('fsuipcclientdll', '3.3.16')}/lib/net462/fsuipcClient.dll`;
copyFileSync(fsuipc, `${APP}/fsuipcClient.dll`);

// 3. The app. The version and crew centre address are baked in; ui.html is packed inside the .exe, with the
//    logo pictures it names ("logo-tail.png", made by make-logo.ps1) put inside it, so the window needs no other files.
//    A picture the airline doesn't have is left out, with its name in place of an <img>.
const pictures = { 'logo-tail.png': ART.square, 'logo-wordmark.png': ART.wordmark };
writeFileSync('dist/ui.html', readFileSync('ui.html', 'utf8')
  .replace(/<(img|link)\b[^>]*"(logo[\w-]*\.png)"[^>]*>/g, (tag, kind, file) => (pictures[file]
    ? tag.replace(file, () => `data:image/png;base64,${readFileSync(pictures[file]).toString('base64')}`)
    : kind === 'img' ? `<b>${VA_NAME}</b>` : ''))
  .replaceAll('vQFA', VA_NAME));
writeFileSync('dist/AppInfo.cs', `static class AppInfo { public const string Version = ${JSON.stringify(version)};
  public const string DefaultServer = ${JSON.stringify(crewUrl(SITE))};
  public const string ApiServer = ${JSON.stringify(crewUrl(process.env.AVIYO_API_URL || SITE))}; }\n`);
const ICON = ART.icon && fileURLToPath(ART.icon);
csc(['-target:winexe', `-out:${APP}/${VA_NAME} ACARS.exe`, ...(ICON ? [`-win32icon:${ICON}`] : []), '-resource:dist\\ui.html,ui.html',
  `-r:${lib}/Microsoft.Web.WebView2.Core.dll`, `-r:${lib}/Microsoft.Web.WebView2.WinForms.dll`, `-r:${fsuipc}`,
  '-r:System.Windows.Forms.dll', '-r:System.Drawing.dll', '-r:System.Net.Http.dll',
  'dist\\AppInfo.cs', 'dist\\Brand.cs', ...readdirSync('app').filter((f) => f.endsWith('.cs') && f !== 'FlightTest.cs').map((f) => `app\\${f}`)]);
if (SIGN) execFileSync(SIGN[0], [...SIGN.slice(1), `${APP}/${VA_NAME} ACARS.exe`], { stdio: 'inherit' }); // before Inno packs it

// 4. One installer to download: Inno Setup packs dist/app into dist/aviyo-acars-setup.exe (see installer.iss).
// How Windows knows a new setup is an update of the installed app: never change vQFA's. Every other airline gets its own, always the
// same for its name, so its app installs beside vQFA's instead of replacing it.
const hash = createHash('sha256').update(VA_NAME.toLowerCase()).digest('hex').toUpperCase();
const APP_GUID = IS_VQFA ? 'ED7D07C4-7C62-4E2E-8B32-AD8F18B6BCF9' : hash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
const ISCC = `${await nuget('tools.innosetup', '6.4.3')}/tools/ISCC.exe`;
rmSync('dist/aviyo-acars-setup.exe', { force: true });
// Signed: Inno runs the sign command ($f = the file, $q = a quote) on the setup and on the uninstaller it puts in the app folder.
const innoSign = SIGN && ['/DSign', `/Ssigntool=$q${SIGN[0]}$q ${SIGN.slice(1).map((a) => (a.includes(' ') ? `$q${a}$q` : a)).join(' ')} $f`];
execFileSync(ISCC, ['/Q', `/DVersion=${version}`, `/DNumericVersion=${version.replace(/[A-Za-z]$/, '')}`, `/DName=${VA_NAME}`, `/DAppGuid=${APP_GUID}`, ...(ICON ? [`/DIcon=${ICON}`] : []), ...(innoSign || []), 'installer.iss'], { stdio: 'inherit' });
// The crew centre reads this to tell older apps an update is out. Upload it together with the installer.
writeFileSync('dist/version.txt', version);
console.log('Built dist/aviyo-acars-setup.exe and dist/version.txt (upload both to the server): pilots run the setup to install or update' + (SIGN ? ' (signed)' : ' (unsigned: Windows SmartScreen warns until you set up code signing, see the top of build.mjs)'));
