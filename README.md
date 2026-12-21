# Aviyo Crew Centre

**Setup:** this is the vQFA crew centre code running as Aviyo. Do "Running another airline" below first.

Website, bookings, SimBrief, VATSIM/IVAO, METARs, live map, tours, events, Discord login and roles,
staff admin panel, and the in-house vQFA ACARS app.
The server needs Node 22.13+ and a MySQL 8 database. Data lives in MySQL; `npm install` fetches its one package, the driver `mysql2`.

```
npm install            # the MySQL driver
cp .env.example .env   # then fill it in: DB_* and DB_PASSWORD point at your MySQL 8 server
npm start              # http://localhost:3000
npm test               # every server and website test in tests/ (the ACARS app has its own, below)
```

**The first account registered becomes admin.** Register yourself before you share the link.

The privacy policy (`/privacy`) and terms (`/terms`) are in `web/pages/public/legal.js`. Set `CONTACT_EMAIL` and `LEGAL_COUNTRY` in `.env`. `CONTACT_EMAIL` fills the footer's Contact link and the policy's contact line; without it the server warns at startup. `LEGAL_COUNTRY` (default Australia) names where the volunteers are based and whose law governs the terms. Update the pages whenever you add a new outside service or store new data.
After a significant change, run `UPDATE users SET terms_accepted = NULL` so every pilot is asked to agree again on their dashboard.

Local MySQL for development: `docker run -d --name vqfa-mysql -p 3306:3306 -e MYSQL_ROOT_PASSWORD=<password> -e MYSQL_DATABASE=vqfa -e MYSQL_USER=vqfa -e MYSQL_PASSWORD=<password> mysql:8.4`,
then set `DB_PASSWORD=<password>` in `.env` for the site. The tests need the root account to create their throwaway databases, so run them with
`DB_USER=root DB_PASSWORD=<password> npm test`; they never touch the site's own database.

## Where things are

The code is in four folders: the app, the API, the website, and the code the API and website share. One server (`server.js`) runs both the API and the website.

| Path | What's in it |
|---|---|
| `acars/` | **The app**: the vQFA ACARS desktop app (its own package, built on Windows) |
| `api/` | **The API**: JSON under `/api/` for the ACARS app (`acars.js`, `connect.js` for logging the app in), the Discord bot (`bot.js`), the GitHub release upload (`release.js`), the booking globe (`booking.js`), passkeys (`passkeys.js`), the public lists and live map (`public.js`); the installer download (`downloads.js`). `index.js` lists them |
| `web/` | **The website (front end)**. `index.js` lists every page and the files browsers load |
| `web/pages/public/` | Pages for visitors who are not logged in: home, map, routes, tours, events, joining, logging in, privacy, terms |
| `web/pages/members/` | Logged-in pilots: dashboard, booking, claims, profile, connecting the ACARS app |
| `web/pages/admin/` | Staff admin panel. Add a simple section by adding an entry to `TABLES` in `sections.js` |
| `web/views.js` | Page layout and shared page pieces |
| `web/assets/` | `style.css`, `site.js` (confirm prompts, back links, the double-submit guard, 2FA QR code on every page), the live map and booking globe scripts, images |
| `core/` | **Shared by the API and the website** |
| `core/config.js` | Settings read from `.env` |
| `core/db.js` | Database tables |
| `core/data.js` | Lists used in several places (routes, tours, events, fleet, airports, a pilot's bookings) |
| `core/lib.js` | Shared helpers: errors, safe HTML, input checks |
| `core/auth.js` | Passwords, sessions, API keys, staff permissions |
| `core/external.js` | VATSIM, IVAO, METARs, SimBrief, Discord roles |
| `core/pireps.js` | Checking and saving flight reports; tour progress |
| `core/messages.js` | Discord messages: staff alerts, landing posts, arrival briefings. Discord markdown in their text is escaped |
| `server.js` | Starts the server that runs the API and the website; decides which pages need a login |
| `tests/` | Tests run by `npm test`, against a MySQL server. `helpers.js` is the shared setup |
| `scripts/migrate-sqlite.mjs` | One-time copy of an old SQLite database into MySQL (see Docker, below) |
| `Dockerfile`, `docker-compose.yml`, `docker/` | Running the website and the API as two Docker containers, with Portainer or plain Docker (see below) |

## Running another airline

The same code runs other airlines, each as its own copy with its own database, pilots and app. Nothing is shared with vQFA.
For example, Aviyo:

1. **Settings.** In the new copy's `.env` (or Portainer stack) set `VA_NAME=Aviyo`, plus its own `CALLSIGN_PREFIX`, `HUBS`, `BASE_URL`, `API_URL`,
   `SUPPORT_URL`, `CONTACT_EMAIL`, `LEGAL_COUNTRY`, `MAIL_FROM`, `DISCORD_*` and passwords. Never reuse vQFA's keys or database.
2. **On the same server as vQFA**, also set `STACK_NAME=aviyo` and different `HOST_PORT` and `API_HOST_PORT`, and give the stack its own name
   (Portainer's stack name, or `docker compose -p aviyo up -d`). With vQFA's stack name it would replace vQFA's containers.
3. **Pictures** (optional) go in `web/assets/aviyo/` (the name in lower case, spaces as hyphens): `logo-tail.png` (256x256), `logo-wordmark.png` (530x79),
   `email-logo.png` (320x105), `og.png` (1200x630) and `icon.ico`. Without one, the name shows as text; vQFA's logo is never used.
4. **The app.** Build it with `VA_NAME=Aviyo` and `AVIYO_URL` set to Aviyo's address (`cd acars && npm run build`), and put `aviyo-acars-setup.exe` and
   `version.txt` in its `ACARS_DIR`. It installs beside vQFA ACARS. To build on GitHub, use a separate repository with the Actions variables
   `VA_NAME` and `AVIYO_URL`, and set `ACARS_GITHUB_REPO` to it. Without `AVIYO_URL` it is a test build, released as a pre-release that the site never offers to pilots.

This copy's colours are Aviyo's logo blue, #0033bd (`web/assets/style.css`, `core/emails.js`, `acars/ui.html`).

## Running with Docker

For a VPS or home server. The website and the API run as **two containers** from the same image (`SERVE=web` and `SERVE=api`),
each at its own address: e.g. `https://crew.vqfa.co.uk` (BASE_URL) and `https://api.vqfa.co.uk` (API_URL). They share one MySQL database (its own `db` container). The `/data` volume keeps the daily SQL backups and the ACARS installer, so updating the image keeps everything.

`docker-compose.yml` runs the image GitHub publishes and takes every setting from the environment, so the same file works in
Portainer (with the stack's Environment variables) and with plain Docker (with a `.env` beside it):

```
cp .env.example .env      # fill it in, including API_URL
docker compose up -d      # website on 127.0.0.1:3000, API on 127.0.0.1:3001 (HOST_PORT / API_HOST_PORT change them)
docker compose logs -f    # both servers' logs
```

**What runs where.** The API container answers everything under `/api/` and `/download/` (the ACARS app, the Discord bot, the
GitHub release upload, the public lists) and sends anything else to the website. The website container has the pages, plus the
few `/api/` calls its own pages make with the pilot's login (passkeys, the booking globe, the live map), the public lists, the
app's version check and the installer download. Backups and clean-ups run in the website container.

**Switching an existing site to a separate API address.** Apps only learn the API's address when they are built:
1. Set up the API address (DNS and your reverse proxy → the `api` container) and set `API_URL`. Check that `<API_URL>/api/acars-version` shows JSON.
2. On GitHub, set the Actions variable `AVIYO_API_URL` to the same address, bump the version in `acars/package.json` and let the
   ACARS build publish it. Apps from 1.1.0 find the new version through the website address and install it themselves.
3. Set `ACARS_MIN_VERSION` to that version. Until then, an older app still talking to the website address is told
   "The vQFA API has moved... Update vQFA ACARS" (only the version check and the download still answer there).
4. Point the Discord bot at the API address too (its crew centre address setting).

To update by hand: `docker compose pull && docker compose up -d`. To run your own build: `docker build -t ghcr.io/connorseds2002/aviyo:latest .` first.

**Moving an existing SQLite site to MySQL (once).** A site that ran the earlier version keeps its data in `/data/vqfa.db` on the `vqfa-data` volume.
After the new stack is up (`aviyo-acars-db` healthy, `aviyo-acars-web` running), copy it across with:
```
docker exec -it aviyo-acars-web node scripts/migrate-sqlite.mjs /data/vqfa.db --replace
```
In Portainer, run the same command from the `aviyo-acars-web` container's Console. It empties the MySQL database, copies every table, checks that the row counts match, and fails if they don't.
Do it before anyone uses the new site: anything changed after the copy is not copied. Keep `vqfa.db` on the volume afterwards, and don't delete it until you've checked the site.

- **Ready-made image.** [Docker image](.github/workflows/docker.yml) builds the image (for amd64 and arm64 servers) on every push to `main` and publishes it as
  `ghcr.io/connorseds2002/aviyo:latest` (and `:sha-<commit>`; a `v1.2.3` tag also publishes `:1.2.3` and `:1.2`), which `docker-compose.yml` runs.
  The package is private while the repository is: `docker login ghcr.io` with a GitHub token that can read packages, or make the package public
  on GitHub (the repository's Packages → Package settings). Pull requests that change the Docker files only build the image, to check it.
- **Portainer (automatic updates).** Add the stack from this repository (Repository, Compose path `docker-compose.yml`, the default).
  Add the `.env.example` variables in the stack's Environment variables (or "Load variables from .env file"; `DB_PASSWORD` and `DB_ROOT_PASSWORD` are required), and
  (while the repository is private) ghcr.io under Registries.
  Turn on the stack's webhook with "Re-pull image", and save its URL on GitHub as the Actions secret `PORTAINER_WEBHOOK_URL`
  (Settings → Secrets and variables → Actions). Every push to `main` then runs the tests, publishes the image and calls the webhook,
  and Portainer restarts both containers on the new version. The data stays on the stack's `vqfa-mysql` (database) and `vqfa-data` (backups, installer) volumes.
- **Email.** The image includes `msmtp` as `/usr/sbin/sendmail`. Set `SMTP_HOST` (and `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`) in `.env`
  and it sends through that mail relay; `SENDMAIL` is then set for you. Or leave `SMTP_HOST` empty and mount your own msmtp settings at `/etc/msmtprc`.
- **HTTPS.** The containers speak plain http. Put a reverse proxy in front (Caddy, nginx, Traefik, Cloudflare Tunnel) that adds
  `X-Forwarded-For` and `X-Forwarded-Proto`, with two addresses: BASE_URL → `web`, API_URL → `api`. The ports only listen on the
  server itself (`127.0.0.1:3000` and `127.0.0.1:3001`): point a proxy on the same server there, or a proxy running in Docker at
  `aviyo-acars-web:3000` and `aviyo-acars-api:3000` once it joins the `aviyo-acars` network (Portainer → Containers → your proxy → Join network). Don't open them to the internet (`HOST_BIND=0.0.0.0`): anyone could then fake
  `X-Forwarded-For` and get around the login limits (see the next section).
- **The data.** The database lives in the `db` container's `vqfa-mysql` volume. `ACARS_DIR` and `BACKUP_DIR` point at `/data` on the `vqfa-data` volume, so the SQL backups and the installer survive updates. To copy the backups out:
  `docker cp aviyo-acars-web:/data/backups ./backups`. Mounting a folder instead of the named volume? It must be writable by user 1000
  (`sudo chown -R 1000:1000 <folder>`).

## Hosting and automatic updates (Railway or Render)

Both deploy automatically on every push to GitHub. There is no webhook to write.
Static hosts (GitHub Pages, Netlify) won't work: this needs a server and a disk for the database.
Run it behind the host's proxy (Railway and Render always do this). The per-network limits (password checks when logging in, joining
or resetting a password, and the ACARS app login) read the visitor's IP from the `X-Forwarded-For` header the proxy adds;
exposed directly to the internet, anyone could fake that header and get around them.

1. Push this folder to a GitHub repository. [CI](.github/workflows/ci.yml) tests every push. It lists the changed files in the run summary
   and runs only the test sets they affect: logic (`npm run test:unit`), API (`test:api`), website (`test:web`), and a syntax check of `web/assets/`.
   Doc-only pushes don't run at all, and a newer push cancels the older run. The Windows [ACARS build](.github/workflows/acars-build.yml)
   (2x minutes) runs when `acars/` changes: its flight tests on pull requests, and the build, checks and publish on `main` or when started by hand from the Actions tab. Run the server's tests locally with `npm test`, and the ACARS app's on Windows with `cd acars && npm test`.
2. Create the service from that repo. Start command: `npm start`. Add the variables from `.env.example` in the host's dashboard.
3. **Add a MySQL 8 database, and attach a persistent disk/volume mounted at `/data`.** Set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` and `DB_PASSWORD` from the database, and `BACKUP_DIR=/data/backups`.
   Without a persistent database, every deploy starts from an empty one: all pilots, routes and PIREPs are lost.
   (Railway: Volumes. Render: Disks, which needs a paid instance.)
4. Only deploy code that passed CI. Railway: Settings → "Wait for CI". Render: Auto-Deploy → "After CI Checks Pass".
5. Set `BASE_URL` to the host's public `https://` URL and add `<BASE_URL>/auth/discord/callback` as the Discord redirect.
   With an https address the site sends `http://` visitors to it (using the proxy's `X-Forwarded-Proto` header),
   tells browsers to use only https for a year (HSTS) and marks the login cookies Secure.
6. **Email.** Login codes are sent with the server's `sendmail` program: set `SENDMAIL` (usually `/usr/sbin/sendmail`) and `MAIL_FROM`.
   Railway and Render containers don't include sendmail, so install one (e.g. msmtp-mta pointed at your mail relay) or host where it exists.
   Without `SENDMAIL`, codes are only printed in the server log and nobody can finish joining.

**Google login.** In https://console.cloud.google.com → APIs & Services → Credentials, create an OAuth client ID (Web application),
add the redirect `<BASE_URL>/auth/google/callback`, and copy the ID and secret into `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.

**Logging in.** People join with email + password, Discord or Google. Every account must confirm its email with a 6-digit code
(existing members are asked at their next visit; Google addresses Google already confirmed are accepted as is).
Two-factor login with an authenticator app is optional for pilots and **required for staff**: anyone with a staff permission
is sent to set it up before they can use the site. If someone loses their phone, Admin → Pilots → Edit → "Turn off 2FA".
Pilots can also add **passkeys** on their dashboard and then "Log in with a passkey" (fingerprint, face or PIN). A passkey login
counts as two-factor, so staff using one aren't asked for the app code. Passkeys only work on the exact `BASE_URL` site name.

To add a captcha to the Join form, set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` (Cloudflare dashboard → Turnstile).

**Hours from vAMSYS.** There is no bulk import (pilots' personal data can't be exported from vAMSYS). Each pilot joins as normal, then
asks for their old hours and points on their dashboard with a link to a screenshot of their vAMSYS profile. Staff with the Pilots
permission check it at Admin → vAMSYS transfers: approve (correcting the numbers if needed), ask the pilot to change something, or reject,
each with a note the pilot sees. The pilot is told on the dashboard, by Discord DM and by email. The account works as normal throughout.
Approved hours and points count towards rank and the bot's /mystats, but not the leaderboard (that only counts flights). Rejecting an approved transfer takes it back.

**Emails to pilots** (`core/emails.js`, sent by `core/notify.js`, to confirmed addresses only): a welcome email with their pilot ID when they
confirm their email, PIREP sent for review and its outcome (accepted, not accepted, appeal accepted), vAMSYS transfer decisions, and
inactivity reminders. The header loads the logo from `<BASE_URL>/logo.png` (`web/assets/email-logo.png`, the vQANTAS banner), so set `BASE_URL` to the real address.

**Staff structure.** Admin → Staff structure (full admins, CEO, DCEO): departments (optionally with a Discord role the bot gives their position holders) and positions
with a level (1 = top), held by a pilot. Members see the hierarchy at `/staff`. Only **Flight Operations** departments review flights
and claims and see the review rules and airspaces; the old "pireps" permission tick no longer grants that on its own. The positions marked
CEO and DCEO are the only ones who see Admin → Settings (inactivity emails: on/off and the number of days). While neither is filled,
full admins stand in for them.

**Backups.** The server saves a SQL copy of the database every day into `BACKUP_DIR` (`backups/` by default, `/data/backups` in Docker; the last 14 are kept).
Those copies sit on the same disk, so they protect against mistakes and corruption but not against losing the disk.
Full admins can download a fresh copy from Admin → Overview → "Download a backup now". Do that regularly and keep the file somewhere else.
To restore, run the `.sql` file against the database with the site stopped. It drops and recreates the tables. With Docker: `docker cp aviyo-acars-web:/data/backups/<file>.sql .`, then `docker exec -i aviyo-acars-db sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" vqfa' < <file>.sql`.
Backups hold no logins, so after a restore everyone logs in again and pilots generate a new API key on their dashboard (only a hash of each key is stored, so it is shown once, when made).

**When something breaks.** Pilots and staff never see technical errors. They see "Something went wrong (error code 7F3A2C)"
on the page or in the ACARS app. Full admins open Admin → Errors and search for that code to see when it happened, who hit it,
on which page, and the technical details. Failed emails and failed backups are listed there too. Entries are kept 30 days.
The same lines also go to the server log, starting with `[error 7F3A2C]`.

## Security

What protects the site, and what to keep in mind when changing it:

- **No inline scripts.** Every response carries a Content Security Policy (`server.js`): the browser runs only this site's own
  scripts plus, by exact address, Cloudflare Turnstile, Leaflet (`/map`) and globe.gl (`/book`). Put page behaviour in a file
  in `web/assets/` (shared bits are in `web/assets/site.js`), never `<script>...</script>` or `onclick="..."`; for an "are you sure?"
  use `postButton`'s last argument. Changing a CDN version in `web/assets/map.js` or `web/assets/book.js`? Change the policy too.
  `npm run test:web` checks both.
- **Text is escaped.** Pages are built with ``html`...` `` (`core/lib.js`), which escapes every value. Browser scripts use `textContent`. Discord messages escape Discord's markdown in names and other text (`core/messages.js`).
- **CSRF.** The session cookie is `SameSite=Strict`, and any form another website submits is refused (`Sec-Fetch-Site`), the login form included.
- **Logins.** Passwords are scrypt hashes; session tokens, email codes and reset links are stored only as sha256 hashes;
  wrong passwords and codes are rate-limited per email, and password hashing (log in, join, reset) per network;
  staff must use 2FA; changing an email needs the current password.
- **Other headers.** No framing (`frame-ancestors`, `X-Frame-Options`), no MIME sniffing, `same-origin` referrers,
  camera/microphone/location turned off (`Permissions-Policy`), `Cross-Origin-Opener-Policy`, and HSTS on an https `BASE_URL`.
  Logged-in pages are sent `Cache-Control: no-store`.
- **Secrets** live only in `.env` (and the host's variables). `.gitignore` keeps every `.env*` file except `.env.example` out of git.
- **CI** runs with a read-only GitHub token, and Dependabot proposes updates for the GitHub Actions it uses (`.github/dependabot.yml`).

## Staff permissions

Permissions: `pireps` (approve flights and claims), `routes`, `fleet`, `airports`, `tours`, `events`, `partners`, `users` (edit pilot profiles, suspend, email a password reset link, turn off a lost 2FA). Nobody can set another person's password, email or 2FA; staff can't clear their own 2FA.
Full admins get everything and are the only ones who can change other staff.

**The owner** is the first account (ID 1, pilot ID 0001): always a full admin, in Flight Operations and able to change Admin › Settings,
may decide their own flights, and only they can change their own account. Only the owner assigns the CEO and DCEO roles. Nobody else can
change a staff position they hold, put themselves in one, or change a position at or above their own level (level 1 is the top).

**Discord nicknames:** the bot sets "Name - QFA0007". In Admin › Settings the CEO/DCEO can make staff show "First name - position"
(e.g. "Alex - CEO"); each pilot can choose their own style on their Profile.

**The website decides who is staff; Discord follows.** Staff access comes only from the website: tick permissions (or Full admin) at
Admin → Pilots → Edit, or give someone a position in Admin → Staff structure. Discord roles never grant access to the site.
With `DISCORD_BOT_TOKEN` set, the bot gives each position holder their position's and their department's Discord roles (if set), and takes them
away when they leave the position, the department's role changes, the department is deleted, or the account is suspended.

Discord setup: create an app at https://discord.com/developers/applications, add the redirect `<BASE_URL>/auth/discord/callback` under OAuth2,
and copy the client ID, secret and your server ID into `.env`. For the bot, add a Bot to the same app, copy its token, and invite it to your server with the Manage Roles permission, its role placed above the Pilot, rank and department roles it hands out.

## Ranks, leaderboard and staff alerts

**Ranks.** Staff with the `users` permission set them at Admin → Ranks: a name, the hours and points needed, and an optional Discord role ID.
A pilot holds the highest rank whose hours and points (from accepted flights) they have; the dashboard shows it and what the next rank needs.
With the bot set up (as for the Pilot role), a pilot gets their rank's role and loses the other ranks' roles. Other roles are never touched.
This runs whenever the Pilot role is synced (login, profile, staff edits) and after every review decision, and only calls Discord when the rank changed.

**Leaderboard.** `/leaderboard` (members only): top 20 by hours and by points, this month (UTC) and all time.

**Staff alerts.** Set `DISCORD_STAFF_WEBHOOK` to a staff channel's webhook to get a message each time an ACARS flight or claim waits for review
or is auto-rejected by a review rule. It can be the same channel as the ACARS build messages (the repository secret with the same name).

**Landing posts.** Set `DISCORD_FLIGHTS_WEBHOOK` to a members' channel's webhook to post each ACARS landing (pilot, route, time, aircraft, landing rate, network). Manual claims and auto-rejected flights aren't posted.

## vQFA ACARS

Source is in `acars/`, written in C#. It reads MSFS 2020/2024, Prepar3D and FSX (SimConnect) and X-Plane 11/12 (UDP, no plugin),
sends positions to the live map every 20 s and files the PIREP (block time, fuel used, landing rate) after landing.
If filing fails, the flight is kept so the pilot can retry. An in-progress flight survives an app restart.

```
cd acars
npm test           # flight logic tests (app/FlightTest.cs)
npm run build      # -> acars/dist/aviyo-acars-setup.exe (Windows only), using AVIYO_URL from ../.env; runs the tests first
```

It's one Windows program, `vQFA ACARS.exe`: a WebView2 window ([app/Program.cs](acars/app/Program.cs)) showing the screen
([ui.html](acars/ui.html)), which it answers itself ([app/Engine.cs](acars/app/Engine.cs)), so there is no local web server.
MSFS, P3D and FSX are read through FSUIPC when the pilot has it ([app/Fsuipc.cs](acars/app/Fsuipc.cs), using the
FSUIPC Client DLL for .NET by Paul Henty, which must stay credited in the app), and otherwise through SimConnect spoken directly
([app/SimConnect.cs](acars/app/SimConnect.cs)), so pilots need neither FSUIPC nor Microsoft's SimConnect files.
The pin button keeps the window on top of the simulator, and crew-centre links open in the pilot's normal browser. The build needs
nothing beyond Node (to run `build.mjs`) and Windows: it downloads the C# compiler, WebView2 and the FSUIPC client from NuGet
(kept in `acars/dist/`) and builds for the .NET Framework 4.8 that comes with Windows 10/11. Windows 10/11 also include the
WebView2 runtime; on a PC without it, the app offers to install it (Microsoft's installer, signature checked).

The website's ACARS page serves the installer `acars/dist/aviyo-acars-setup.exe` (about 2 MB, made with Inno Setup from [acars/installer.iss](acars/installer.iss)) once it is built. Pilots run it: no admin rights, Start menu shortcut, uninstall from Windows Apps.
**Releasing an update:** raise `version` in `acars/package.json`, build, and put both `aviyo-acars-setup.exe` and `version.txt` in `acars/dist/` on the server.
Apps older than `version.txt` show "Version X is out" when they open. Upload the installer first: the notice follows `version.txt`.

**Discord.** Each successful build posts the version and its changes to the staff channel (repository secret `DISCORD_STAFF_WEBHOOK`).
Once the new version is live on the server, a full admin presses **Announce to members** in Admin › Overview: a short
"vQFA ACARS X is out, see the website" post in the members channel (`DISCORD_MEMBERS_WEBHOOK`), once per version.
Unless the Azure Artifact Signing variables are set, the app is unsigned and Windows SmartScreen warns pilots. See [acars/RELEASING.md](acars/RELEASING.md) for signing.

**API address:** build with `AVIYO_API_URL` (e.g. `https://api.vqfa.co.uk`) and the app sends every API call there, while pages it opens in the browser (logging in, the installer link) stay on `AVIYO_URL`. Point that hostname at this same server and set `API_URL` to it: there only `/api/...` and `/download/...` answer, and anything else redirects to `BASE_URL`.

**Discord status:** while the app is open, the pilot's Discord shows they're using vQFA ACARS and, during a flight, its number, route, aircraft and phase ([app/Presence.cs](acars/app/Presence.cs), sent to the Discord app on the same PC through its local pipe by [app/DiscordIpc.cs](acars/app/DiscordIpc.cs)). It uses the Discord application `DISCORD_CLIENT_ID`, which the app reads from `/api/acars-version`, and the picture `/acars-logo.png`. If Discord isn't running, the app looks again every 2 minutes in the background without telling the pilot. Pilots turn it off in the app's Settings.

## Public API (no login, read-only)

For Discord bots or other sites. Contains no pilot data and no hidden rows.

| Call | Returns |
|---|---|
| `GET /api/routes` | Active routes, with airport names |
| `GET /api/airports` | All airports (hubs first) |
| `GET /api/fleet` | Active aircraft: type, registration, name |
| `GET /api/events` | Upcoming events (and ones that started under 6 h ago) |
| `GET /api/tours` | Active tours with their legs |
| `GET /api/live` | vQFA flights online now (ACARS, VATSIM, IVAO) |

## Discord bot API

The vQFA Discord bot's `/check_user` looks pilots up here. Set `BOT_API_KEY` (32+ random characters) on the crew centre and the same value as `CREW_CENTRE_BOT_KEY` in the bot's `.env`. Unset, the endpoint answers 404. Read-only; code in `api/bot.js`.

| Call | Returns |
|---|---|
| `GET /api/bot/pilots?q=` with `Authorization: Bearer <BOT_API_KEY>` | `{ pilots: [{pilot_id, name, rank, hours, points, flights, location, discord_id, status, staff, joined}], more }`. `q` is a pilot ID (`QFA0007`, `7`), a Discord user ID, or part of a name; up to 10 results. Never emails, passwords, API keys or 2FA. |
| `GET /api/bot/linked` | `{ pilots: [{pilot_id, discord_id, suspended}] }`: every pilot who linked Discord (the bot's weekly "Pilot role but not linked" report to HR). |
| `GET /api/bot/top?days=7` | `{ days, top: [{pilot_id, name, discord_id, hours, flights}], totals: {flights, hours, pilots} }`: top 5 by accepted hours over the last 1 to 31 days (the bot's weekly post). |

## ACARS API

For the ACARS app, or any other client. The app gets the pilot's API key by logging in (below). Other clients get one with "Generate new key" on the dashboard: it is shown once, because the database keeps only its sha256. Send it as `Authorization: Bearer <key>`. Bodies are JSON.

| Call | Body | Returns |
|---|---|---|
| `GET /api/acars/bookings` | – | `{ pilot: {name, simbrief, vatsim, ivao}, bookings: [{id, flight, dep, arr, aircraft}] }` |
| `POST /api/acars/position` | `{callsign, lat, lon, alt, gs, hdg, dep?, arr?}` | `{ok: true}` |
| `POST /api/acars/pirep` | `{flight, dep, arr, flight_time_min, booking_id?, aircraft?, aircraft_title?, fuel_kg?, landing_rate?, landing_lat?, landing_lon?}` plus optional telemetry (below) | `201 {id, network, status: "accepted" \| "pending" \| "rejected"}`, or `409` if that booking was already filed |

Optional telemetry (blank = not recorded; a value out of range is stored as not recorded, so a wild sim reading never blocks filing): `landing_g` (0–10), `landing_pitch`, `landing_roll` (degrees), `touchdowns` (whole number ≥ 1),
`sim_rate_max` (1 = normal), `paused_s` (whole seconds), `slew`, `refuelled`, `crashed`, `gear_up` (true/false), `fuel_out_kg` (at blocks-off), `fuel_in_kg` (at touchdown).

**Logging the app in** (no key needed; see `core/app-connect.js`): `POST /api/connect/start` returns `{token, code, expiresIn}`.
The app shows the code and opens `/acars/connect`, where the pilot logs in and types it. The app polls `POST /api/connect/poll {token}`
→ `{status: "waiting" | "expired" | "connected", key?, name?}`. The key is handed over once; codes last 10 minutes.

On filing, the server records whether the pilot was online on VATSIM or IVAO (matched by CID/VID), or `Offline`.
Pilots can also submit a manual **claim** with a proof link from their dashboard. Claims go to the same review queue.

**Review rules** (Admin → Review rules, code in `core/review.js`) decide what happens to an ACARS flight: accepted, sent to the review queue,
or rejected straight away when a matching rule's action is Reject (the pilot gets the reason on Discord and appeals with a support ticket;
another staff member can accept it from Admin → Overview). Each rule has an on/off switch, a percentage (chance it's applied) and, for some, a limit:
hard landing, landing G, bounces, sim rate, pause, slew, in-air refuel, crash, gear-up, diversion (nm from the arrival; also used to place
the pilot at the nearest airport within 30 nm), flight time vs the route's average, fuel vs the pilot's SimBrief plan, and more.
A rule whose data the app didn't send never matches. Claims are always reviewed.
