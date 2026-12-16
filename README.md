# Setlist Transposer

YouTube for worship bands, plus the one feature YouTube is missing: **a saved key for every song.**
Search YouTube, watch the video (lyrics and subtitles included) and hear it in your band's key.
Worship leaders build the week's setlist; the team opens one link and plays straight through.

## What it does

| Page | For | What's there |
|---|---|---|
| `/` | everyone | Search YouTube, open setlists, saved keys |
| `/?setlist=ID` (or `/setlist.html?id=ID`) | the team | One setlist: date, leader, notes, and for each song the original key, the key to play in, BPM, sheet music and a note. Plays in order without leaving the page |
| `/admin.html` | worship leaders | Create, edit, reorder, archive and delete setlists; read problem reports |
| `/#/archive` | everyone | Older setlists that were put away, by year |

Under the video:

- **Original → Play in → Shift.** The original key is detected (about 7 s for a new song, then
  instant) and locked; double-click it or tap ✎ to correct it. Pick a key under **Play in** and the
  shortest shift is worked out (B → A is −2). Guitar capo suggestions are shown below.
- **BPM**, detected from the recording. It's information only and doesn't change the speed.
- **Sheet music** link (Google Drive or any web link), opened in a new tab.
- **Practice:** **A** and **B** mark a section, snapped to the nearest beat, and loop it.
  **Count-in** gives 4 clicks at the song's tempo, then plays from A (or from where you are).
  Leaders can save a loop as a named section ("Bridge") for the team; right-click one to delete it.
- **Audio only** keeps playing with the phone screen off.

Keyboard: `-` `=` key down/up · `[` `]` set A/B · `L` loop · `C` count-in · `Space` play/pause ·
`Shift+N` / `Shift+P` next/previous.

**Setlist order:** newest first. The nearest upcoming one is marked **Next up** (▶); past weeks are faded.
In Admin, **Archive older than 3 months** moves old ones out of the way in one go. Nothing is deleted, and
each can be restored.

**Adding songs:** songs you've used before appear as you type. YouTube is searched when you pause.

**Which key is used?** A key set in a setlist applies to that setlist only. Otherwise the song's
usual key is used.

## Who sees what

| Visitor | How | Sees |
|---|---|---|
| **Worship leader** | Signs in with Google (account on the private leader list) | Everything, and edits for the team |
| **Team member** | Enters the **team passcode** once per phone | All setlists, keys, sheet music and the archive. Their own changes are a trial: kept in that browser, deleted after 7 days |
| **Anyone else with a setlist's link** | Nothing | Song titles and a **Listen on YouTube** button that plays the original recordings in order. This ends at midnight after the setlist's date (Korean time) |
| **Anyone else** | Nothing | A short welcome page |

The database enforces this, not just the pages. Leaders set and change the passcode in **Admin → Team access**;
changing it locks every phone until the new one is entered.

Phones remember the passcode per browser, so someone who uses both KakaoTalk's built-in browser and Safari
enters it once in each. Leaders can't sign in with Google inside KakaoTalk; they need Chrome or Safari.

**Report a problem** works for everyone without an account. Leaders read reports in Admin, where one click
turns one into a GitHub issue.

## KakaoTalk

- **Paste a KakaoTalk setlist** (Admin → Add songs) reads the team's usual message: date and title, then
  `1. Title [key](*key)`, the YouTube link and the sheet music link. Short links are followed to find the videos.
- **Copy for KakaoTalk** writes the same format back, with the app link on top. `youtu.be` links are short
  enough that YouTube links don't need TinyURL.
- `[key]` is the key to play in. `(*key)` is the song's original key, which the chosen video may or may not be in. The app
  adds it by itself when you play a recording in another key.
- If the first link is a Google Drive recording instead of a video, the app plays that.

The message itself contains the sheet music links. To share without them, use **Copy link**.

## Where the sound comes from

| Song source | Original key | Other keys | Needs our server? |
|---|---|---|---|
| **YouTube video** | YouTube's own player | Yes | **Yes**, for other keys and key detection |
| **Recording on Google Drive**, shared with "Anyone with the link" | Yes | Yes | **No** |
| **File on your own device** (`/?own`) | Yes | Yes | **No**, and it never leaves the device |

For Drive and device files the browser does everything itself: detecting the key and tempo (about 3 seconds on a PC)
and changing the key while it plays. Upload one original to Drive, and every key is available.

**Why YouTube is different:** a web page may not touch the sound of a YouTube player inside it. Browser developer tools
and extensions can, because the person at the computer is in charge of those; a website isn't. YouTube's official API
doesn't help either: it finds videos, but never provides their sound.

## Setup

Try it on your computer (Node.js 18+, and Python 3.10+ for faster YouTube lookups):

```bash
npm run setup     # only for the server: downloads yt-dlp and ffmpeg into ./bin
npm start         # http://localhost:8787
```

### Google APIs

YouTube search and Google Drive recordings use Google's official APIs, with the same key as Firebase.

1. In [Google Cloud → APIs](https://console.cloud.google.com/apis/library), choose the Firebase project and enable **YouTube
   Data API v3** and **Google Drive API**.
2. Under [Credentials](https://console.cloud.google.com/apis/credentials), open the browser key. Under **Website restrictions** add
   your addresses (including `localhost:8787` and `<project>.firebaseapp.com`). If it has **API restrictions**, add both APIs.

Free limits: 100 YouTube searches a day, reset at midnight Pacific time. Pasting links doesn't count. When the limit is
reached, search goes through our server if there is one.

### Firebase

The free Spark plan is enough.

1. [Firebase console](https://console.firebase.google.com): add a project.
2. **Authentication → Sign-in method**: enable **Google** (leaders) and **Anonymous** (the team passcode). Under **Settings → Authorized domains**, add the domain you
   open the app from (`localhost` is already there).
3. **Firestore Database**: create it, then under **Rules** paste [firestore.rules](firestore.rules) and publish.
   Paste it again whenever that file changes.
4. **Project settings → Your apps → Web**: copy the config into [public/js/config.js](public/js/config.js).
5. **Add the leaders:** Firestore → **Data** → **Start collection**, name it `leaders`. For each leader add a
   document whose **Document ID is their Gmail address in lowercase**, with any field (for example
   `name`). Remove the document to remove the leader. Only you can see or change this list.
6. Sign in on the Admin page and set the passcode under **Team access**.

**Is it safe that `config.js` is public?** Yes. Every website that uses Firebase sends this to the browser; it
names the project and gives no access. The rules decide who may change things. Email addresses and
passwords must never go in `public/`, and environment variables wouldn't hide them, because a web page
can only use what it sends to the visitor. As an extra step you can limit the API key to your own
addresses in [Google Cloud → Credentials](https://console.cloud.google.com/apis/credentials).

### Settings (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Port to listen on |
| `ACCESS_KEY` | (none) | Keeps strangers off the server. Enter the same value in Admin → Team access → Server key |
| `MAX_JOBS` | `2` | How many downloads/analyses run at once |
| `AUTO_UPDATE` | off | `1` = check for a new yt-dlp every day |
| `CACHE_MAX_MB` | `2000` | Space for saved recordings; the least recently played go first |

## Putting it online: push, and it's live

`.github/workflows/deploy.yml` runs on every push to `main`: it runs the tests, then publishes `public/` to GitHub Pages. If a
test fails, the site stays as it was. There is nothing to upload.

**Once:**

1. Make the repository public (GitHub's free plan needs that for Pages).
2. Repository **Settings → Pages → Source: GitHub Actions**.
3. Add `<name>.github.io` in Firebase → Authentication → Settings → Authorized domains, and to the Google key's website list.
4. Push. The address appears under **Actions**.

**Your own domain later:** Settings → Pages → Custom domain, then step 3 for the new address. GitHub forwards the old one.

That is the whole system if songs come from Drive or YouTube's original key. GitHub Pages isn't meant for paid services;
the same folder also runs on Firebase Hosting if this ever becomes one.

### Optional: a server, to change the key of YouTube videos

Any computer that stays on: a small computer at home or church, or a VPS if YouTube doesn't block it
(`npm run check-youtube`, repeated over a few days).

```bash
git clone -b live https://github.com/aaron-kr/setlist-transposer.git && cd setlist-transposer
npm run setup
echo "ACCESS_KEY=something-long-and-random" > .env
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
```

After that you never log in to update it. It follows the `live` branch, which moves only when the tests pass, and restarts
itself within about 5 minutes of a push. It also updates yt-dlp daily and clears old recordings.
It needs an https address (next section). Enter that and the key in **Admin → Team access**; any leader can change them.

### Not depending on one person

Leaders manage setlists, the passcode and the server address in Admin. Add a second owner in Firebase (Project settings →
Users and permissions) who can add or remove leaders.

Set `BETA` to `false` in `config.js` to remove the Beta badge.

## Letting the band reach the server

**Phones need an `https://` address to transpose.** Browsers switch off live audio processing on plain
`http://` addresses, so `http://<this-PC's-IP>:8787` plays songs in their original key only.

- **Private:** [Tailscale](https://tailscale.com) on the server and phones, with
  [`tailscale serve`](https://tailscale.com/kb/1242/tailscale-serve) for https.
- **By link, fixed address:** [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) gives this PC a public https address
  (`tailscale funnel 8787`). **Set `ACCESS_KEY` first.**
- **By link, quick test:** [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
  (`cloudflared tunnel --url http://localhost:8787`). The address changes each time.

Add whichever address you use to Firebase's authorized domains.

## Private tool, not a public service

As built, this is a **practice tool for one band**. It fetches and keeps copies of YouTube audio, which
YouTube's terms don't allow, and its rules for apps using the player rule out the central feature
too. From YouTube's [developer policy guide](https://developers.google.com/youtube/terms/developer-policies-guide),
apps may not:

- "Offer users the ability to download or separate audio tracks or allow users to modify the audio or
  video portions of a video"
- "Allow for background play of the YouTube video player"
- "charge people a fee for services that are offered free of charge on YouTube"

**What can be opened to everyone** is already here and needs no server: `/?own` changes the key of files people already have.
The files stay on their device, so there is nothing for us to store, and we never hold or pass on anyone's music. People
remain responsible for having the right to use their files. Setlists and Drive recordings work the same way, with each
team's own files.

**What should stay private** is the server part that takes sound from YouTube. Publishing its code is one thing; running
it as a service for the public is another. Read the full
[developer policies](https://developers.google.com/youtube/terms/developer-policies) and get proper advice before launching or charging;
this README isn't legal advice.

**CCLI SongSelect:** there is an API, but it was for software partners, and CCLI's
[API documentation](https://documenter.gw.postman.com/view/metadata/TzseGkmA) reportedly says the programme no longer
takes new partners. A church membership doesn't include API access, so the app links to sheet music
instead. Check that your CCLI licence covers how the files are shared.

## Tests

```bash
npm test                 # sync, pitch shifter, keys and links, practice tools
npm run test:keydetect   # key and tempo detection on the songs in cache/src/
npm run test:e2e         # the real app in headless Chrome, with real YouTube (needs internet)
npm run test:serverless  # the pages alone: own files, Drive recordings, YouTube search (Google simulated)
npm run test:firebase    # sign-in, saving and security rules on a local Firebase (needs the Firebase CLI and Java)
```

## Known limits

- **Key detection:** 7 of 8 test recordings matched the expected key. "How Great Is Our God" came out as Db where
  C was expected; unresolved.
- **BPM:** all 7 test recordings matched, but all are slow songs. Faster ones may show half the real BPM,
  and their count-in would then be half speed too.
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
