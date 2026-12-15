# Setlist Transposer

YouTube for worship bands, plus the one feature YouTube is missing: **a saved key for every song.**
Search YouTube and watch the video (lyrics and subtitles included), and hear it transposed to
your band's key. Leaders build playlists for the week, and the band opens one link and plays
straight through, with an optional loop.

## How it works

```
Browser                                           Your server (this project)
┌────────────────────────────────────────┐        ┌──────────────────────────────────────────┐
│ YouTube player (muted when key ≠ 0)    │        │ /api/search   yt-dlp search, no API key   │
│   you use YouTube's own controls       │        │ /api/resolve  look up the audio link      │
│ <audio> original audio ─▶ pitch shifter│ ◀─────│ /api/stream   pass YouTube's audio through │
│   (Web Audio, real time, like the      │ stream │               (and save a copy to disk so  │
│   Transpose extension) ─▶ speakers     │        │               the next play is instant)    │
│   locked to the video's clock          │        └──────────────────────────────────────────┘
└────────────────────────────────────────┘
          │ keys + playlists
          ▼
   Firebase (Firestore + Google sign-in for 2–4 leaders; anyone with the link can view)
```

- **Key 0 is just YouTube.** For any other key, the original audio streams through the server
  and is **pitch-shifted live in your browser**. Changing the key is instant. The video stays
  visible (muted) with the audio locked to it.
- **How fast:** when a song starts, the app looks up its audio link in the background (~3 s on
  this PC, using a yt-dlp worker that stays running). Pressing − / + after that starts the
  transposed sound in **~1 s**. Anything played before is served from disk (0.2 s).
- **Original key is detected automatically** a few seconds after a song starts (6–8 s for a
  brand-new song, 0.2 s after that), then locked. Double-click it (or tap ✎) to correct it.
  **Play in** lets you pick the key you want (B → A becomes −2 automatically), and the guitar
  line suggests capo positions for that key.
- **Why not exactly like the Transpose extension?** An extension runs inside youtube.com and can
  reach the video's sound. A website can't reach the sound of a YouTube player it embeds
  (browser security), so it streams the same audio separately. The pitch shifting itself is the
  same idea.
- **Audio only** plays the stream alone, so it keeps going with the phone screen off. Videos whose
  uploader blocked embedding switch to it automatically.
- **Keys belong to the song** (`songs/{videoId}`): set it once, and every playlist uses it.
- **Ads:** key-0 playback is the normal YouTube embed, so ads are blocked by your browser (Brave
  blocks them). With a transposed key, the sound you hear comes from our stream, not YouTube's player.

## Setup

Requires Node.js 18+, and Python 3.10+ for fast lookups (optional, but ~3× faster).

```bash
npm run setup     # downloads yt-dlp (+ its Python version) and ffmpeg into ./bin
npm start         # http://localhost:8787
```

The app works straight away in **local mode** (keys and playlists saved in that browser only).
To share them with the team, set up Firebase (free Spark plan is plenty):

1. [Firebase console](https://console.firebase.google.com): add a project.
2. **Authentication**: enable **Google**. Under **Settings → Authorized domains**, add the domain
   you open the app from (`localhost` is there already).
3. **Firestore Database**: create it. Under **Rules**, paste [firestore.rules](firestore.rules)
   with the leaders' Gmail addresses filled in, and publish.
4. **Project settings → Your apps → Web**: copy the config into
   [public/js/config.js](public/js/config.js), and put the same leader emails in `LEADER_EMAILS`.

**YouTube changes often.** If search or downloads start failing, run `npm run update-ytdlp`.

### Settings (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Port to listen on |
| `ACCESS_KEY` | (none) | Server passcode. Links need `?key=…`; **Share** adds it once you've opened the app with it |
| `MAX_JOBS` | `2` | How many downloads/transpositions run at once |

## Letting the band reach it

- **Same Wi-Fi**: open `http://<this-PC's-IP>:8787` on a phone.
- **From anywhere, private**: [Tailscale](https://tailscale.com) on the server and phones.
- **From anywhere with a public link**: [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
  (`cloudflared tunnel --url http://localhost:8787`). **Set `ACCESS_KEY` first**, and add the
  tunnel's domain to Firebase's authorized domains.
- YouTube blocks cloud/datacenter IPs more often than home connections, so a home PC or
  Raspberry Pi is the most reliable host.

## Using it

- **Search**: type in the top bar (or paste a YouTube link to play it directly). Tap a result
  to play it, or tap **＋** to add it to a playlist.
- **Key**: under the video, **Original** (detected) → **Play in** (pick a key, or − / +; keyboard
  `-` / `=`) → **Shift**. Leaders' changes, and detected keys, are saved for everyone.
- **Playlists**: **Play all**, reorder with ↑ ↓, and **Share** to send the link to the band.
  Loop button: off → whole playlist → this song.
- **Tests**: `npm test` (video/audio sync, pitch shifter, key arithmetic and capo).
  `npm run test:keydetect` checks key detection against songs in `cache/src/`
  ([tests/key-cases.json](tests/key-cases.json)).

## Can it run without a server?

Not with YouTube audio. A browser page can't reach the sound of an embedded YouTube player, and
it can't fetch YouTube's audio files directly either: YouTube doesn't allow other websites to
(CORS), and finding the audio link needs yt-dlp. What does work with no server is key-0
playback (plain YouTube) and the playlists/keys (Firebase). So the plan is one small always-on
box at home, e.g. a **Raspberry Pi** (Node + Python + ffmpeg all run there; a home connection
is also less likely to be blocked by YouTube than a cloud server), reached through Tailscale or
Cloudflare Tunnel.

## Notes & limits

- Streaming YouTube audio through your server is against YouTube's Terms of Service. This is a
  **private practice tool for your own band**; don't run it as a public service.
- Pitch range is −12 to +12 semitones. The real-time shifter is a phase vocoder (the same family
  of technique real-time transposers use; what Transpose uses internally isn't public, so
  quality may differ). It doesn't keep formants, so big shifts on vocals sound a bit
  "chipmunk"/"giant"; ±1–3 semitones sound natural. The old offline render (`/api/prepare`,
  ffmpeg rubberband, keeps formants, ~1 min per song) is still on the server but not used by the UI.
- Lookups: yt-dlp takes 3–4 s just to start on this ARM PC (x64 build under emulation), so
  `scripts/ytdlp_worker.py` keeps one copy running. A lookup now takes ~2–3 s, almost all of it
  YouTube's response. (Python here is also x64; a native ARM64 Python would only speed up the
  one-time worker start.)
- Key detection: correct on 7 of 8 test recordings; the 8th ("How Great Is Our God") detected
  Db where C was expected, unresolved (the video may be a different arrangement). It tends to
  confuse a key with its dominant (G vs D) when unsure; the note says "unsure" then.
- `cache/src/` keeps one audio file per song played (~4–6 MB), `cache/analysis/` the detected
  keys. Delete either anytime.
- Setlist links from version 0.1 (`#s=…`) are no longer read. Playlists now live in Firebase.
