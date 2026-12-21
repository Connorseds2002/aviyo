# Building and releasing vQFA ACARS

## GitHub Actions configuration

The Windows build workflow runs on pushes to `main` that change `acars/`, and can also be started manually from **Actions → ACARS build → Run workflow**.

Add this repository variable under **Settings → Secrets and variables → Actions → Variables**:

- `AVIYO_URL` (only needed to release): the public base URL of the live vQFA crew centre, including `https://` and with no trailing slash (for example, `https://crew.your-domain.example`). This URL is compiled into the app as its default server.
- `AVIYO_API_URL` (optional): the address the app sends its API calls to (logging in, bookings, PIREPs, the live map, updates), for example `https://api.vqfa.co.uk`. It must reach the same crew centre server, which needs `API_URL` set to the same address. Unset, the app uses `AVIYO_URL` for everything. Only set it once that address answers (`https://api.vqfa.co.uk/api/acars-version` shows JSON), or every pilot's app built with it can't reach the crew centre.

Optionally add this repository secret under **Settings → Secrets and variables → Actions → Secrets**:

- `DISCORD_STAFF_WEBHOOK`: a Discord webhook URL for the staff build-notification channel. If it is absent, the build still succeeds but no build notification is sent.

Do not put webhook URLs or other credentials in repository variables or commit them to the repository.

### Code signing (optional)

Unsigned, Windows SmartScreen warns pilots when they install. To sign the app, the installer and its uninstaller with Azure Artifact Signing:

1. In Azure, create an Artifact Signing account, complete identity validation, and create a Public Trust certificate profile.
2. Create an app registration (Microsoft Entra ID) with a client secret, and give it the **Artifact Signing Certificate Profile Signer** role on the signing account.
3. Add repository **variables** `AZURE_SIGNING_ENDPOINT` (the account's region endpoint, e.g. `https://eus.codesigning.azure.net`), `AZURE_SIGNING_ACCOUNT` and `AZURE_SIGNING_PROFILE`, and repository **secrets** `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET`.

The next build is signed, and `npm run verify` fails if a signature is missing. Once pilots have a signed app, it only installs updates signed by the same publisher, so keep signing every release with the same identity.

## What the workflow produces

After a successful push build, download the `aviyo-acars` artifact from the workflow run. It contains:

- `aviyo-acars-setup.exe`: the Windows installer (the app and its required runtime DLLs).
- `version.txt`: the version from `acars/package.json`.

The workflow runs `npm run verify` before uploading. This checks that the installer is a Windows program of a sensible size, that `version.txt` matches the package version, and that the executable and required runtime files are present.

The artifact is retained by GitHub Actions for 30 days. Download and deploy it before it expires.

## Deploying an update

From 1.1.0 the app updates itself when pilots open it: it downloads the installer, checks it against the SHA-256 that `/api/acars-version` reports, and runs it silently (never mid-flight).

### From GitHub (simplest)

1. Bump `version` in `acars/package.json` and push to `main`. The ACARS build creates a GitHub Release `acars-v<version>` with the installer and `version.txt`.
2. In the crew centre, a full admin opens **Admin → Overview → ACARS release** and presses **Update from GitHub**. The server downloads the newest release, checks it (a Windows program, not older than the live version) and publishes it.

No key or upload is needed. For a fork, set `ACARS_GITHUB_REPO` (default `vqfa/acars`). Only a private repository needs `ACARS_GITHUB_TOKEN`.

### Automatically with a key (older way)

1. Generate a long random key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
2. Put it on the server as `ACARS_RELEASE_KEY`, and on GitHub as the Actions secret `ACARS_RELEASE_KEY` (**Settings → Secrets and variables → Actions → Secrets**).
3. On a host that wipes the app folder on deploy (Railway, Render), also set `ACARS_DIR` to a folder on the persistent volume, e.g. `/data/acars`.

To release, bump `version` in `acars/package.json` and push to `main`. The workflow builds, verifies, then `publish.mjs` uploads the installer to `POST /api/release/acars`. The server checks the key, the SHA-256 and that it's a Windows program, refuses a version older than the live one, and writes `version.txt` only after the installer is in place. A push that doesn't change the version builds but doesn't publish.

### By hand

1. Upload `aviyo-acars-setup.exe` to the server's `acars/dist/` directory (or `ACARS_DIR`).
2. Upload `version.txt` only after the installer is in place. Uploading it first would make apps download the old installer as the new version; they'd install it, still be behind, and stop auto-updating after two tries.

### After releasing

1. Check the public ACARS download page and `/api/acars-version`.
2. Pilots on 1.0.0 have to download 1.1.0 once by hand; after that, updates install automatically. To make them, set `ACARS_MIN_VERSION=1.1.0` on the server: older apps can still file a flight already in the air, but are told to update before they can see bookings or start a flight.
3. In the crew centre, a full admin can use **Admin → Overview → Announce to members** to notify pilots.

Keep the release key in the host's secret store and GitHub Actions secrets, never in source control.

## Tests

- The Windows workflow runs `npm test` for pull requests, compiling and running the C# flight-logic tests.
- The main CI workflow runs the server's ACARS API integration tests when files under `acars/` change. These cover app login-code handoff, API-key authentication, bookings, positions, flight filing, retries, and related server behaviour.
- A push build additionally verifies the packaged ZIP and version file.
