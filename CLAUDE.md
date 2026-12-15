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
- `analyze.js` + `/api/analyze`: key detection (spectral peaks → tuning-corrected chroma →
  Temperley major/minor profiles). Cached in `cache/analysis/ID.json`; bump `ANALYSIS_VERSION`
  in server.js when the algorithm changes. `npm run test:keydetect` checks it on real songs.
- Firestore `songs/{id}`: `k` shift, `o` original 0-11, `m` minor, `oa` auto-detected, `oc` confidence.
- `public/js/pitch-worklet.js`: **real-time** phase-vocoder pitch shifter (AudioWorklet). Ratio 1
  is a bit-exact bypass. Latency `2048-256` samples, which `player.js` compensates.
- `public/js/player.js`: plays the **YouTube embed muted** and our stream through the shifter
  **in sync**, following the video's clock (play/pause/seek/speed from YouTube's own
  controls). Key changes only set the shifter's `pitch` parameter, so they are instant. Key 0 is
  the plain embed. Audio-only mode uses the stream alone (lock screen / background).
- Tests: `npm test` (tests/sync.test.mjs with a fake YouTube player + Web Audio;
  tests/pitch.test.mjs runs the worklet offline: pitch accuracy, bypass, loudness, speed).
- `public/js/store.js`: Firestore when `public/js/config.js` has a config, otherwise
  localStorage. Keys are per video (`songs/{videoId}`); playlists are in `playlists/{id}`.
- `firestore.rules`: public read, writes only by leader emails.

## Gotchas

- A cross-origin YouTube iframe's audio cannot be processed by the page. Do not try Web Audio
  on the embed; that is why the server exists.
- The IFrame API's `getCurrentTime()` updates in coarse steps; `player.js` extrapolates it
  before measuring drift.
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
