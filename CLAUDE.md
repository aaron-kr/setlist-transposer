# CLAUDE.md: Setlist Transposer

YouTube-like setlist player for a worship band: search YouTube, watch the video (with
lyrics/subtitles), and hear it in a saved transposed key. Playlists and keys are stored in
Firebase and edited only by a few worship leaders.

## Hard rules

### Update AI_LOG.md on every change

A standing requirement from the project owner. Every code change or fix gets an entry
appended to `AI_LOG.md`, without being asked. Never rewrite past entries. If an old entry was
wrong, correct it in a new one.

Entry format (keep it exactly):

```
## [Milestone name] — [Date]

**Tool(s) used:**
**What I asked for:**
**What I kept as-is:**
**What I changed or rejected, and why:**
**Something the AI got wrong that I had to catch:**
```

The last field is the most valuable. Fill it honestly, including bugs the AI's own checks
caught. An empty "nothing went wrong" entry is a smell. Say plainly what was **not** verified.

Also update `README.md` when setup, commands or behaviour change.

## Architecture (short)

- `server.js`: zero-dependency Node server. Serves `public/`, plus `/api/search` (yt-dlp
  `ytsearch`), `/api/playlist`, `/api/info`, `/api/resolve` (look up and cache the direct
  audio URL), `/api/stream` (original audio: from `cache/src/` if saved, else proxied from
  YouTube with ranges while a copy downloads in the background). `/api/prepare` + `/media/*`
  (offline rubberband MP3 render) are legacy, not used by the UI since v0.3.
- yt-dlp calls (`url`, `search`, `playlist`) go to `scripts/ytdlp_worker.py`, a long-running
  Python process importing `bin/yt-dlp.pyz` (JSON lines over stdin/stdout). If it's missing,
  they fall back to running `bin/yt-dlp.exe`. Lookups run **without** a JS runtime (2-3 s,
  streams fine); `--js-runtimes node` makes lookups 7-9 s but is needed for yt-dlp's own
  *downloads* (403 without). So the server saves songs itself from the looked-up URL in
  1 MB range requests (`downloadViaUrl`), with yt-dlp + node runtime as the fallback.
- `public/js/analyze.js` + `/api/analyze`: key detection (spectral peaks → tuning-corrected chroma →
  Temperley major/minor profiles). Cached in `cache/analysis/ID.json`; bump `ANALYSIS_VERSION`
  in server.js when the algorithm changes. `npm run test:keydetect` checks it on real songs.
- Firestore `songs/{id}`: `k` shift, `o` original 0-11, `m` minor, `oa` auto-detected, `oc` confidence.
- `public/js/pitch-worklet.js`: **real-time** phase-vocoder pitch shifter (AudioWorklet). Ratio 1
  is a bit-exact bypass. Latency `2048-256` samples, which `player.js` compensates.
- `public/js/player.js`: plays the **YouTube embed muted** and our stream through the shifter
  **in sync**, following the video's clock (play/pause/seek/speed from YouTube's own
  controls). Key changes only set the shifter's `pitch` parameter, so they are instant. Key 0 is
  the plain embed. Audio-only mode uses the stream alone (lock screen / background).
- `analyze.js` also finds tempo and beats (`detectTempo`). Half/double tempo can't be decided from the
  audio (tried, see AI_LOG milestone 5). BPM is display only: the owner asked for no tempo controls.
- Pages: `index.html` + `app.js` (with `?setlist=ID` it is the setlist page), `admin.html` + `admin.js`,
  `setlist.html` (redirect). Shared: `keys.js` (music maths, `safeUrl`, `esc`), `api.js`, `practice.js`
  (A–B loop, count-in).
- `public/js/store.js`: leaders write to Firestore; everyone else writes a 7-day trial in
  localStorage. `songs/{videoId}` holds the usual key, `playlists/{id}` the setlists; an item's `k`
  and `sheet` override the song's.
- `firestore.rules`: leaders write (private `leaders` collection, document ID = lowercase email). The team reads:
  a phone signs in anonymously and writes the passcode to `members/{uid}`; it must equal `settings/team.code`.
  Outsiders can only get `shared/{id}` (titles + videos) until its `until` time. `savePlaylist` keeps `shared` in step. `reports`: anyone creates, leaders read. Run `npm run test:firebase` after any change, and
  tell the owner to paste the new rules into the console.
- `setlists.js`: next / past / archived grouping, local dates. `report.js`: Beta badge and report dialog.
- **No server is the normal case** (GitHub Pages). Only changing the key of, or analysing, a YouTube video needs `server.js`;
  everything else must work when `serverUp()` is false.
- `tracks.js`: a track ID is a YouTube ID, `drive:<file id>` or `local:<name>`. Drive and local files are analysed
  (`analyze-worker.js`) and transposed in the browser. Never upload a `local:` file or save it to Firestore.
- `youtube.js`: search, titles and playlists through the official API, with our server as the fallback.
- `SERVER.md` is the owner's guide to running the server. `scripts/autostart.mjs` installs it (Startup folder / crontab),
  `scripts/keep-running.mjs` restarts it. Test changes in a copy with `APPDATA` pointing to a temporary folder.
- Commits use the owner's GitHub noreply address (set in this repository's Git config). Never commit with a personal email.
- `.github/workflows/deploy.yml`: push → tests → Pages + `live` branch (servers follow it, `AUTO_DEPLOY`).
- `gate.js`: welcome/passcode screen; the app behind it starts when `store.access` becomes `team`.
- Setlist items: `k` shift, or `p` key to play in until the original key is known (`itemShift`, `itemKey`). `v` can be
  missing (no YouTube video), so never assume it. `parseKakao`/`toKakao` must round-trip the team's message exactly.
- `settings/server` {url, key} overrides `API_BASE`, except on localhost.
- `config.js`: `API_BASE` (pages hosted apart from the server), `BETA`, `ISSUES_URL`.
- Tests: `npm test` (offline), `npm run test:keydetect` (songs in cache), `npm run test:e2e` (headless Chrome
  + real YouTube; `tests/browser.mjs` is the driver). **Run test:e2e after any UI change and look at the
  screenshots**: it found five bugs that syntax checks and unit tests had missed.

## Gotchas

- **Nothing private may go into `shared/{id}`**: no keys, notes or sheet music links.
- `test:e2e`, `test:firebase` and `test:serverless` run on the local emulators; `?emulator=1` sticks for the browser session.
- **Never put an email address in `public/`, the rules, the docs or any publicly readable Firestore document.**
- The page updates first and saves in the background. Don't make the UI wait for a save or for focus to leave.
- Use `localDate()`, never `toISOString().slice(0, 10)`, for calendar dates: in Korea that is yesterday until 9 am.
- The Firestore emulator outlives its test on Windows (the test calls `/shutdown`), and Chrome's Back-button
  cache starves it of connections, so saves appear to freeze. That is the test setup, not the app.

- A cross-origin YouTube iframe's audio cannot be processed by the page. Do not try Web Audio
  on the embed; that is why the server exists.
- The IFrame API's `getCurrentTime()` updates in coarse steps; `player.js` extrapolates it
  before measuring drift.
- AudioWorklet exists only on https:// or localhost. On `http://<LAN IP>` `ctx.audioWorklet` is undefined:
  the app must still play the original key there.
- SVG elements have no `.hidden` property; use `toggleAttribute('hidden', …)`.
- Links typed by users go through `safeUrl()` and all text through `esc()` before reaching innerHTML.
- A slow `--version` probe is not a missing program (cold start can exceed 15 s).
- YouTube's policies forbid apps from modifying a video's audio: keep this a private band tool. Do not
  suggest making the current version public (README, "Private tool").
- Do not kill all `node.exe`. Stop only the PID you started. On this PC `netstat | grep LISTEN`
  misses the listener (it shows odd states); use PowerShell
  `Get-NetTCPConnection -OwningProcess <pid> -State Listen`. A server started from Bash can
  outlive the call; a new one on the same port then dies with EADDRINUSE, and tests silently hit
  the old code. Check the server log's first line.
- **Test servers: use a random port** (`PORT=$((20000 + RANDOM % 20000))`) and check the log for
  EADDRINUSE. Port 8799 was reused three times and the tests hit stale code twice. Find your own
  test servers by parent process (`bash.exe`); the owner's `npm start` has `cmd.exe` as parent.
- Git Bash rewrites `/api/...` style arguments into Windows paths: use `MSYS_NO_PATHCONV=1` for curl.
- Bash heredocs mangle backslashes: write files with the Write tool.
- Downloading binaries (`npm run setup`) needs the owner's approval.
