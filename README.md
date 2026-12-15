# Setlist Transposer

YouTube for worship bands, plus the one feature YouTube is missing: **a saved key for every song.**
Search YouTube, watch the video (lyrics and subtitles included) and hear it in your band's key.
Worship leaders build the week's setlist; the team opens one link and plays straight through.

## What it does

| Page | For | What's there |
|---|---|---|
| `/` | everyone | Search YouTube, open setlists, saved keys |
| `/?setlist=ID` (or `/setlist.html?id=ID`) | the team | One setlist: date, leader, notes, and for each song the original key, the key to play in, BPM, sheet music and a note. Plays in order without leaving the page |
| `/admin.html` | worship leaders | Create, edit, reorder and delete setlists |

Under the video:

- **Original → Play in → Shift.** The original key is detected (about 7 s for a new song, then
  instant) and locked; double-click it or tap ✎ to correct it. Pick a key under **Play in** and the
  shortest shift is worked out (B → A is −2). The guitar line suggests capo positions.
- **Tempo**, detected. If it came out at half or double speed, tap **2×** or **½×**; double-click to type it.
- **Sheet music** link (Google Drive or any web link), opened in a new tab.
- **Practice:** **A** and **B** mark a section, snapped to the nearest beat, and loop it.
  **Count-in** gives 4 clicks at the song's tempo, then plays from A (or from where you are).
  Leaders can save a loop as a named section ("Bridge") for the team; right-click one to delete it.
- **Audio only** keeps playing with the phone screen off.

Keyboard: `-` `=` key down/up · `[` `]` set A/B · `L` loop · `C` count-in · `Space` play/pause ·
`Shift+N` / `Shift+P` next/previous.

**Which key is used?** A key set in a setlist applies to that setlist only. Otherwise the song's
usual key is used.

## Who can change what

- **Worship leaders** (signed in with a Google account on the leader list) edit for the whole team.
- **The team** needs no login: anyone with the link can view and play.
- **Everyone else gets a trial:** setlists and keys are kept in that browser only and deleted after
  7 days without changes. Until Firebase is set up, everything is a trial. A leader who signs in
  can turn their own trial into a team setlist with **Save for the team** in Admin.

## Setup

Needs Node.js 18+, and Python 3.10+ for fast lookups (optional).

```bash
npm run setup     # downloads yt-dlp and ffmpeg into ./bin
npm start         # http://localhost:8787
```

If search or playback starts failing, YouTube has probably changed something: run
`npm run update-ytdlp`.

### Firebase

The free Spark plan is enough.

1. [Firebase console](https://console.firebase.google.com): add a project.
2. **Authentication**: enable **Google**. Under **Settings → Authorized domains**, add the domain you
   open the app from (`localhost` is already there).
3. **Firestore Database**: create it, then under **Rules** paste [firestore.rules](firestore.rules) with the
   leaders' Gmail addresses filled in, and publish.
4. **Project settings → Your apps → Web**: copy the config into
   [public/js/config.js](public/js/config.js) and put the same addresses in `LEADER_EMAILS`.

The rules are the real lock. `LEADER_EMAILS` only decides what the pages show.

### Settings (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Port to listen on |
| `ACCESS_KEY` | (none) | Server passcode. Links then need `?key=…`; **Share** adds it for you |
| `MAX_JOBS` | `2` | How many downloads/analyses run at once |

## Letting the band reach it

**Phones need an `https://` address to transpose.** Browsers switch off live audio processing on plain
`http://` addresses, so `http://<this-PC's-IP>:8787` plays songs in their original key only.

- **Private:** [Tailscale](https://tailscale.com) on the server and phones, with
  [`tailscale serve`](https://tailscale.com/kb/1242/tailscale-serve) for https.
- **By link:** [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
  (`cloudflared tunnel --url http://localhost:8787`). **Set `ACCESS_KEY` first.**

Add whichever address you use to Firebase's authorized domains.

## Do we need a server?

| Works with no server | Needs the server |
|---|---|
| Setlists, keys, sheet music links, sign-in (Firebase) | Transposing YouTube audio |
| YouTube videos in their original key | Key and tempo detection |
| A–B loop; count-in once the tempo is saved | YouTube search (as built now) |

A web page can't reach the sound of an embedded YouTube video, so for a different key the server
fetches the same audio and the browser shifts it live, in time with the muted video. The server can
be any computer that's on when the band listens: this PC, a Raspberry Pi or a mini PC. Cloud
servers are an option, but YouTube blocks them more often than home connections.

## Private tool, not a public service

As built, this is a **practice tool for one band**. It fetches and keeps copies of YouTube audio, which
YouTube's terms don't allow, and its rules for apps using the player rule out the central feature
too. From YouTube's [developer policy guide](https://developers.google.com/youtube/terms/developer-policies-guide),
apps may not:

- "Offer users the ability to download or separate audio tracks or allow users to modify the audio or
  video portions of a video"
- "Allow for background play of the YouTube video player"
- "charge people a fee for services that are offered free of charge on YouTube"

**A version that could be opened to other bands** would keep the parts that don't touch YouTube's
audio:

1. Setlists, keys, BPM, capo, sheet-music links, A–B loop and the ordinary YouTube player.
2. Transposing and detection for **audio files the user supplies**, done entirely in their own browser.
   `analyze.js` and `pitch-worklet.js` are plain JavaScript, so no server would be needed.
3. Search through YouTube's official API instead of yt-dlp.

Charging for our own features or showing modest ads may be possible on that basis: the guide asks that
an app "add sufficient independent value". Read the full
[developer policies](https://developers.google.com/youtube/terms/developer-policies) and get proper advice before
launching; this README isn't legal advice.

**CCLI SongSelect:** there is an API, but it was for software partners, and CCLI's
[API documentation](https://documenter.gw.postman.com/view/metadata/TzseGkmA) reportedly says the programme no longer
takes new partners. A church membership doesn't include API access, so the app links to sheet music
instead. Check that your CCLI licence covers how the files are shared.

## Tests

```bash
npm test                 # sync, pitch shifter, keys and links, practice tools
npm run test:keydetect   # key and tempo detection on the songs in cache/src/
npm run test:e2e         # the real app in headless Chrome, with real YouTube (needs internet)
```

## Known limits

- **Key detection:** 7 of 8 test recordings matched the expected key. "How Great Is Our God" came out as Db where
  C was expected; unresolved.
- **Tempo:** all 7 test recordings matched, but all are slow songs. Faster ones may come out at half
  speed; tap **2×**.
- **Voices** sound less natural with big shifts; ±1–3 semitones is best.
- **Count-in** can start slightly late in video mode, because YouTube takes a moment to start.
- `cache/` keeps one audio file per song (about 4–6 MB). It's safe to delete.

## How it works

```
Browser                                          Your server
┌───────────────────────────────────────┐        ┌────────────────────────────────────┐
│ YouTube player (muted when shifted)   │        │ /api/search   yt-dlp search        │
│ <audio> ─▶ live pitch shifter ─▶ 🔊   │ ◀───── │ /api/stream   the song's audio     │
│   kept in time with the video         │        │ /api/analyze  key, tempo, beats    │
└───────────────────────────────────────┘        └────────────────────────────────────┘
        │ setlists, keys, links
        ▼
   Firebase (leaders write, anyone with the link reads)
```

More detail for developers is in [CLAUDE.md](CLAUDE.md); the history is in [AI_LOG.md](AI_LOG.md).
