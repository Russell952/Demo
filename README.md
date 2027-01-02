# Demo

Enter an app link and the login email and password. Demo opens the app in a real
Solari cloud browser, signs in, closes the cookie banner and email-verification
prompt, starts the video at the dashboard, plans 5 to 10 steps from the dashboard,
runs the approved steps by clicking and typing like a user, verifies each step from
the page, records the run, and renders an MP4 demo video. You can edit captions,
remove steps, and trim the video, then re-render from the saved replay without
running the browser again.

## Attribution

Demo is forked from
[Russell952/solari-cookbook-challenge](https://github.com/Russell952/solari-cookbook-challenge)
(MIT, Copyright (c) 2026 Pinetree Research). It keeps the same general structure:
an Express + TypeScript server with accounts, SSE progress, rate limits, MongoDB,
and S3-compatible artifact storage; a React + Vite + TypeScript client; a shared
types package; and `@solarisdk/browser`. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Probe's investigation modules (recon, planning, hypothesis, verification, report,
evidence, profiler, dashboards) and their tests were removed.

## How it works

1. **New demo** — three fields: app link, login email, login password. Then one
   button: Start. The login details are entered at run time, held in server memory
   only, and never written to the database, files, environment, or logs.
2. **Planning** — opens the URL with Solari (recording off), closes cookie banners
   (preferring "Reject optional"), signs in, closes email-verification modals
   (preferring "Later"), reads the visible dashboard, and asks one model for 5 to
   10 steps (click, type, select, wait, scroll). Steps are shown in the UI for
   editing labels and deleting steps, then approved once.
3. **Run** — opens a fresh browser session, signs in, closes the cookie banner and
   email-verification prompt, marks the dashboard, and only then starts the video.
   It executes the approved steps for real with Playwright. Each step is verified
   from the page and gets `startedAt`/`endedAt`. The target app is never modified.
4. **Video** — after the browser closes, the server polls `downloadReplay` for the
   rrweb NDJSON replay, saves it, then plays it in a headless browser, captures
   frames, and pipes them to ffmpeg: landscape 1920x1080, 30 fps, H.264 MP4. All
   replay frames before the dashboard marker are cut, so the login page, cookie
   banner, and email prompt are not in the video. It adds a caption per step, a
   soft click highlight, a simple title card, and trims dead waits from the step
   timestamps. Output stays under 140 seconds when possible. Solari has no
   mid-session recording switch, so its session records from launch and the
   dashboard cut removes everything before the marker.
5. **Edit and re-render** — edits are stored as JSON on the demo (caption text per
   step, removed steps, trim start/end). Re-rendering uses the saved replay and
   edits; the browser is not started again.

## Data

MongoDB collection `demos`: `_id`, `ownerId`, `url`, `goal`, `status` (`queued`,
`planning`, `awaiting_approval`, `running`, `rendering`, `done`, `failed`),
`dismissPopups`, `steps` (`id`, `label`, `action`, `target`, `value`, `verify`,
`ok`, `note`, `startedAt`, `endedAt`), `video` (`key`, `duration`, `edits`,
`replayKey`, `replayDurationMs`, `recordFromMs`, `updatedAt`), `error`,
`createdAt`, `updatedAt`. Accounts live in `users`. Target-app login email and
password are held in server memory only, and are cleared when the run ends or
fails.

Replays and MP4 files go to the S3-compatible bucket when configured, otherwise to
`server/data/`.

## Setup

```bash
npm run setup   # also installs the Chromium build for video rendering
# server dev + client dev (two terminals)
npm run dev:server   # http://localhost:3001
npm run dev:client   # http://localhost:5173
```

Create a `.env` in the repo root (or `server/.env`). See `.env.example`.

## Browser for video rendering

Video rendering and the local test driver use the Chromium builds and ffmpeg
that `patchright-core` (version 1.62.2) expects: the full Chromium build, the
Chromium headless shell, and ffmpeg. A headless launch uses the headless shell.
The `chromium.executablePath()` helper returns the full Chromium path, not the
headless shell path, so both builds are installed and checked.

The builds live in `<repo>/.playwright-browsers` by default. This folder is
inside the repo checkout, so the builds are still there when the server runs
(Render keeps only the repo directory between the build step and runtime). The
folder is in `.gitignore`. If `PLAYWRIGHT_BROWSERS_PATH` is set, it is used
instead. `loadEnv.ts` sets the default at server startup before
`patchright-core` loads; the scripts below use the same default.

`patchright-core` does not download a browser on `npm install`, so
`npm run setup` also installs the builds and checks that they start:

- `server/scripts/install-browser.mjs` runs `patchright-core install chromium`,
  `chromium-headless-shell`, and `ffmpeg` into the folder above. No extra
  environment variable is needed. `npm run browser:install` runs just this step.
- `server/scripts/check-browser.mjs` checks that all three executables exist and
  then launches the headless shell. If an executable is missing, the command
  fails and prints the exact missing path. If the browser cannot start because a
  system library is missing, the command also fails with a clear error.
  `npm run browser:check` runs just this step.

At startup the server logs the resolved browsers folder and the headless shell
path. If the shell is missing, the server stops with a clear error. Video
rendering uses the ffmpeg from the same browsers folder when `FFMPEG_PATH` is
not set; if no ffmpeg is found, the render fails with one clear error that
names the missing binary.

On Render, set the Build Command to `npm install && npm run build` (or keep
`npm run setup && npm run build`). `npm install` triggers `npm run setup` through
`postinstall`, so the server dev and runtime packages and Chromium are installed
during the build. `NODE_ENV=production` does not skip this: `patchright-core` is
in `dependencies`, and the installs use `--include=dev`.

The scripts do not use `--with-deps`, because Render native builds cannot run
apt as root. If the browser cannot start on a Linux host, the system libraries
that Chromium needs are: `libnss3`, `libnspr4`, `libatk1.0-0`, `libatk-bridge2.0-0`,
`libcups2`, `libdrm2`, `libdbus-1-3`, `libxkbcommon0`, `libxcomposite1`,
`libxdamage1`, `libxfixes3`, `libxrandr2`, `libgbm1`, `libpango-1.0-0`,
`libcairo2`, `libasound2t64` (or `libasound2`), `libatspi2.0-0`, `libx11-6`,
`libxcb1`, `libxext6`, and `libexpat1`. Install these with apt in a custom
Docker image when the host does not have them.

## Tests and checks

```bash
npm run typecheck
npm test
npm run e2e:local   # local test site + headless Chromium + rrweb → MP4 (no Solari/AI key)
```

`e2e:local` starts a local test page with forms and popups, runs real steps in a
local headless Chromium with rrweb recording, renders an MP4, then re-renders with
edits. It proves the runner and video pipeline without Solari or a model key; it is
not a test of the Solari service itself.

## Environment variables

| Name | Purpose |
| --- | --- |
| `PORT` | Server port (default 3001) |
| `CORS_ORIGIN` | Allowed frontend origin(s), comma-separated |
| `SOLARI_API_KEY` | Solari API key (cloud browser + replays) |
| `AI_API_KEY` | Model key used for step planning |
| `AI_BASE_URL` | OpenAI-compatible base URL (default `https://api.openai.com/v1`) |
| `AI_MODEL` | Model name (default `gpt-4o`) |
| `AI_MAX_OUTPUT_TOKENS` | Optional output cap sent with the planning request |
| `MONGODB_URI` | MongoDB connection string (required in production) |
| `MONGODB_DB_NAME` | Database name (default `demo`) |
| `B2_KEY_ID`, `B2_APPLICATION_KEY`, `B2_BUCKET_NAME`, `B2_ENDPOINT`, `B2_REGION` | S3-compatible artifact storage (B2, R2, AWS S3) |
| `DEMO_DATA_DIR` | Local artifact directory when S3-compatible storage is not set |
| `PLAYWRIGHT_BROWSERS_PATH` | Optional: browsers folder (default `<repo>/.playwright-browsers`) |
| `FFMPEG_PATH` | Optional: ffmpeg binary (default: ffmpeg from the browsers folder, else `ffmpeg`) |
| `DEMO_SESSION_SECRET` | Session cookie signing secret (required in production) |
| `DEMO_SESSION_TTL_HOURS` | Session lifetime (default 720) |
| `DEMO_API_TOKEN` / `DEMO_API_TOKENS` | Optional bearer tokens for API access |
| `DEMO_ALLOW_ANONYMOUS` | Dev only: disable auth (`true`) |
| `DEMO_MAX_CONCURRENT` | Concurrent planning/running/rendering demos (default 3) |
| `DEMO_MAX_SSE_CONNECTIONS`, `DEMO_MAX_SSE_PER_DEMO` | SSE connection caps |
| `DEMO_RATE_MAX_GENERAL`, `DEMO_RATE_MAX_CREATE`, `DEMO_RATE_MAX_RUN`, `DEMO_RATE_MAX_AUTH` | Rate limits |
| `DEMO_TRUST_PROXY` | Express trust proxy setting (`false`, hops, or list) |
| `DEMO_AI_CALL_TIMEOUT_MS` | Planning model request timeout (default 60000) |
| `DEMO_LOCAL_BROWSER` | Dev/test only: use local Chromium with rrweb recorder instead of Solari |
