# AI_LOG

A running record of every AI-assisted change to Setlist Transposer. Newest entry last.
Entries are appended, never rewritten. If an earlier entry turns out to be wrong, a later
entry says so.

---

## Milestone 1: ad-free transposing setlist player — 2026-12-15

*(Written at the start of Milestone 2, from the session record.)*

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code. Node.js 24.14.1 (no npm dependencies),
yt-dlp and ffmpeg (not installed yet; see below).

**What I asked for:** One website for my worship band: a YouTube playlist that is ad-free,
remembers a transposed key for each song, plays straight through, and can loop. It had to work
in any browser, including Brave on mobile, where extensions such as Transpose cannot be
installed.

**What I kept as-is:** The goal: a shared song list where every song plays in the band's key,
one after another, ad-free, with an optional loop.

**What I changed or rejected, and why:**
- **A website cannot transpose a YouTube embed.** The embedded player's audio is cross-origin,
  so no page script can reach it, and YouTube's speed control keeps pitch. Transpose works only
  because extensions run inside youtube.com itself. The AI said so up front rather than
  building something that could not work.
- **A companion extension was rejected by me.** I wanted it to work in any browser.
- **Chosen design (option A):** a small Node server downloads the audio with yt-dlp,
  transposes it with ffmpeg's rubberband filter (tempo and formants kept), caches one MP3 per
  song and key, and streams it to a plain `<audio>` element with range support. That makes it
  ad-free, any browser, and lock-screen playback works.
- **Option B (upload your own audio, e.g. Moises exports) was offered and deferred.** It is the
  fully legitimate route if this is ever shared with other churches.
- **The setlist lives in the URL hash** (`#s=` base64url JSON, UTF-8 safe for Korean titles):
  no database and no logins. An optional `ACCESS_KEY` passcode protects the server.
- Pasting a YouTube **playlist** link imports every song (`yt-dlp --flat-playlist`).
- `npm run setup` downloads yt-dlp and ffmpeg into a local `bin/` folder instead of installing
  them system-wide.
- **Downloading YouTube audio is against YouTube's terms.** Recorded in the README as a
  private-band tool, not a public service.

**Something the AI got wrong that I had to catch:**
1. It tried to run `npm run setup` (download and execute yt-dlp/ffmpeg binaries) without asking;
   the permission system blocked it. The step is left for me to run.
2. To stop its own test server it wrote a command that would have killed **every** `node.exe`
   on the machine, which could have taken out unrelated dev servers. Blocked; it then stopped
   only its own PID (7088).
3. Its static-file guard checked `file.startsWith(PUBLIC)`, which a sibling folder such as
   `public-x` would pass. It caught this itself and changed the check to `PUBLIC + path.sep`.
4. A Bash heredoc mangled backslashes in a test script's regex (the same gotcha as SnapScore).
   It was rewritten with the Write tool.
5. Not verified: no song was actually downloaded or transposed, and the page was never opened
   in a browser, because yt-dlp and ffmpeg were not installed. Verified: server routes, input
   validation, path-traversal refusal, link parsing (8 URL forms) and Korean round-trip encoding.

## Milestone 2: YouTube-style search, visible video, saved keys, Firebase playlists — 2026-12-15

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code. Node.js 24.14.1, yt-dlp 2026.12.12 and
ffmpeg with librubberband (in `bin/`, from `npm run setup`), Python 3.14 + NumPy (pitch check
only), Firebase JS SDK 10.12.2 (same version as my attendance tool).

**What I asked for:** An AI_LOG kept up to date on every fix (like SnapScore's). A page to search
YouTube and add videos directly, like Chordify. Transpose built in, with the key saved for each
video. Playlists, with Firebase login for me and 2-3 worship leaders. Show the YouTube video
while searching and playing, because lyric/subtitle videos help the team. "YouTube itself in an
iframe, and me being able to set the transposed key."

**What I kept as-is:** The server pipeline from Milestone 1 (yt-dlp download, rubberband
transpose, cached MP3, range streaming). Loop modes, lock-screen controls and the optional
`ACCESS_KEY`.

**What I changed or rejected, and why:**
- **youtube.com itself can't be put in an iframe** (YouTube forbids framing), and an embedded
  player's audio still can't be transposed by the page. The design that gets closest: show the
  official embed (video, lyrics, subtitles, YouTube's own controls), **mute it when the key isn't
  0, and play the server's transposed MP3 locked to the video's clock** (`public/js/player.js`).
  Play, pause, seek and practice speed all follow YouTube's controls. Key 0 is plain YouTube and
  needs no server.
- While the transposed audio is prepared (~1 min the first time), the video keeps playing in the
  original key, then switches seamlessly, rather than going silent.
- **Search uses yt-dlp (`ytsearch24:`) on the server instead of the YouTube Data API.** No Google
  Cloud project, API key or 100-searches-a-day quota. Results are cached 10 minutes.
- **Keys belong to the video** (`songs/{videoId}`), not to a playlist entry, which matches "keeps
  a record of the saved key". Per-playlist overrides are left for later if two leaders need
  different keys.
- **Firestore rules: anyone can read, only listed leader emails can write**, so the band opens a
  link without logging in. With no Firebase config, the app runs in local mode
  (localStorage) so it can be used before Firebase is set up.
- **Audio-only mode** kept for listening with the screen off (a video iframe stops when a phone
  locks). Videos with embedding disabled (errors 101/150) fall back to it automatically.
- **Removed the v0.1 `#s=` setlist-in-the-link format.** Playlists now live in Firestore.
- Added `CLAUDE.md` with the "append to AI_LOG on every change" rule.

**Something the AI got wrong that I had to catch:**
1. **Its first sync clock was wrong, and a simulated test caught it.** YouTube's
   `getCurrentTime()` is a stale reading that updates every few hundred ms. The first version
   extrapolated from "when the value last changed", which (a) kept the audio ~80 ms behind and
   (b) after a pause/resume, jumped the audio ~190 ms *ahead*, because the paused reading looked
   unchanged and the pause time was counted as playback. 3 of 12 checks failed. Fixed by
   treating each reading as a lower bound (only push our clock forward; reset on pause, seek and
   speed change). Then the "close enough" window was cut from 60 to 30 ms: steady drift went from
   ~70 ms to ~30 ms, with no hard seeks (so no audible skips) in steady play.
2. **Still not perfect:** about 1.5 s after a resume the audio can still be 90-110 ms behind (one of
   two runs failed the 100 ms check) while it catches up at up to 5% speed. Part of that comes
   from the fake player, which also rounds its time while paused; the real one doesn't. Not
   tuned further without a real-browser measurement.
3. The simulation is not a browser. **Not verified:** the real YouTube iframe with real ads,
   iOS Safari's rules on playing muted video and audio together, autoplay of the next song on
   phones, Google sign-in, and Firestore rules (no Firebase project exists yet). The page itself
   was never opened in a browser this session; only the JS syntax check and the server routes
   were run.
4. **The end-to-end server path was verified for real:** search returned 24 results for
   "10000 reasons". One song (4:21) was downloaded and transposed −2 in 80 s. The length is
   unchanged (261.10 s vs 261.07 s), and the **measured pitch change was −2.0 semitones** (log-spectrum
   cross-correlation in Python). Range requests return the right bytes. (A curl `-o /dev/null`
   on Windows first reported 0 bytes. That was a curl quirk, not a server bug, but it took a
   second check to know.)
5. It assumed "pitchq=speed" would make transposing much faster. It measured 55 s vs 65 s, so
   it was not worth the quality loss; kept `quality`. The real cost is rubberband under x64
   emulation on this ARM PC (~60-74 s for 4½ min of audio). The MP3 encode is ~10 s.
6. Its first harness run crashed on `location` being undefined (a test-harness gap, not an app
   bug), and the Git Bash path rewriting (`/` → `C:/Program Files/Git/`) garbled a curl check.
   Re-run with `MSYS_NO_PATHCONV=1`.
7. Its simulated sync test lived only in a temporary folder at first. Moved into the project as
   `tests/sync.test.mjs` (`npm test`) so it can be re-run after any change to `player.js`.

## Milestone 3: real-time transposing in the browser — 2026-12-15

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code. Node.js 24.14.1, yt-dlp 2026.12.12,
ffprobe, Python 3.14 + NumPy (pitch measurement only).

**What I asked for:** "I HATE the transpose takes 10-60 s for the first run." How does the
Transpose extension change key in real time with no download? I want that: real-time
modulation, no waiting. Keep the interface.

**What I kept as-is:** The whole interface, the muted-video-plus-synced-audio design, Firebase
keys and playlists, and audio-only mode. The rubberband render route (`/api/prepare`) stays on
the server, unused by the UI.

**What I changed or rejected, and why:**
- **Explained the difference:** Transpose is an extension. Its code runs *inside* youtube.com,
  takes the page's `<video>`, and pitch-shifts its sound live with the Web Audio API. A website
  can't touch the sound of a YouTube player it embeds (cross-origin), and the AI said so again
  rather than pretend otherwise. What *can* be copied is the real-time part.
- **New: `public/js/pitch-worklet.js`,** a real-time phase-vocoder pitch shifter (AudioWorklet,
  Bernsee's smbPitchShift, FFT 2048, 8× overlap, written from scratch, no dependencies). Key
  changes now only set a parameter, so they are **instant**. Ratio 1 is a bit-exact bypass.
- **New: `/api/resolve` and `/api/stream`.** yt-dlp looks up the video's direct audio URL, and the
  server proxies it with range requests, so playback starts as soon as bytes arrive instead of
  after download + render. A copy downloads in the background, so a song's second play is served
  from disk.
- The app looks up the audio link in the background when each song starts (and for the next
  song in a playlist), so pressing − / + usually finds it ready.
- **Measured** (this PC, real YouTube): audio-link lookup ~8 s cold (4.3 s of it is yt-dlp's
  x64-emulated startup on this ARM PC); first audio byte 0.6-0.9 s once looked up; a song
  played before starts in 0.2 s. So the old ~80 s first wait becomes ~1 s after the background
  lookup, or ~9 s if you press − / + within the first seconds of a brand-new song.
- Sync latency: the shifter delays sound by 1792 samples (~37 ms); `player.js` aims that far
  ahead.
- **Trade-off, recorded honestly:** rubberband (the old offline route) preserves formants; the
  real-time phase vocoder doesn't. Large shifts on vocals will sound less natural than before.
  Not listened to by the AI; I need to judge it.
- `npm test` now runs both test files (22 checks).

**Something the AI got wrong that I had to catch:**
1. **Loudness:** the first pitch test failed, with output 3.2 dB louder on a 440 Hz sine. Measuring
   further showed pure tones vary from −2 to +4 dB depending on the note (a known weakness of
   nearest-bin remapping), but real music measured +0.84 dB. The test now uses a 24-partial chord
   (±1.4 dB). The sine behaviour is documented in the test, not hidden. Not fixed.
2. **Two sync-test failures after the rewrite.** (a) A too-strict test: 0 → +3 sets the
   pitch twice (same value); the test expected once. (b) Real: coming back from key 0, the audio
   started from YouTube's stale time and the gentle 5% catch-up left it 131 ms behind after 1.5 s.
   Fixed by allowing a quick jump (> 80 ms) during the first 2 s after a start; steady play still
   only jumps above 400 ms. Three runs: re-sync −10 to −82 ms, steady drift 1-6 ms.
3. **It tested against the wrong server twice.** Its test server from an earlier call was still
   running on port 8799; the new one died with EADDRINUSE, and every request hit the old code
   (404s the first time; the second time a "background save" check that looked like it failed).
   `netstat | grep LISTEN` had missed the listener on this PC. Found by reading the server log;
   it then stopped only that PID (never `npm start`, which was mine on 8787). Gotcha added to
   CLAUDE.md.
4. **A bug found by reading, not testing:** the disk-cache lookup accepted any file starting
   with the video id except `.json`/`.part`. yt-dlp also writes `ID.m4a.ytdl` during a download,
   which would have been served as audio. It now accepts only finished audio extensions.
5. **An edit went wrong:** when relabelling `/api/prepare` it produced a broken, duplicated route
   (a stray `async function prepareRoute() {` before the real block). Caught on re-reading,
   before running.
6. Proxied bytes and the saved file differ (yt-dlp remuxes the m4a after downloading). Checked:
   both are valid AAC 44.1 kHz stereo with the same duration (309.87 s). Not a bug.
7. **Not verified:** listening quality of the phase vocoder on real songs; the real YouTube
   iframe + Web Audio in a browser; iPhone Safari (Web Audio routing of an `<audio>` element, and
   playback with the screen locked, may differ). The claim "Transpose uses a phase vocoder" was
   *not* made: what it uses internally isn't public, and the README says so.

## Milestone 4: faster lookups, automatic key detection, "Play in" key, capo hints — 2026-12-15

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code. Node.js 24.14.1 (native arm64), Python
3.14.4 (x64, emulated), yt-dlp 2026.12.12 (.exe and the official Python zip app, now in
`bin/yt-dlp.pyz`), ffmpeg.

**What I asked for:** Get the native ARM yt-dlp if it's faster. Ideally run with no server at all,
or later on a Raspberry Pi. Detect the original key automatically (fine if it takes a few
seconds), then lock it unless double-clicked. Add a "Play in" key: pick A when the song is in
B and it drops 2 semitones. Suggest other Chordify-like features.

**What I kept as-is:** Real-time transposing, the sync engine, the interface layout, Firebase.

**What I changed or rejected, and why:**
- **"Native ARM yt-dlp" turned out to be the wrong fix.** Checked first: Node here is native
  arm64, but Python is the x64 build (`win-amd64`), so pip-installing yt-dlp would still be
  emulated. The cost was yt-dlp *starting* (4.3 s for the .exe, 2.8 s for the zip app), paid on
  every request. New `scripts/ytdlp_worker.py` starts once and answers JSON requests. Measured:
  audio-link lookup ~6.4 s → **~3.0 s**, search 6.0 s → **2.9 s**. Falls back to the .exe if Python
  is missing. Tried yt-dlp's other YouTube clients for more speed: all five alternatives
  failed (bot check, "page needs to be reloaded", no formats), so the default stays.
- **"No server at all" is not possible for YouTube audio**, and the README now says why: the
  embedded player's sound is sealed off, YouTube blocks other sites from fetching its audio (CORS),
  and finding the link needs yt-dlp. The Raspberry Pi plan is the right one, and is written
  down.
- **Key detection (`analyze.js`, `/api/analyze`):** spectral peaks → tuning estimate →
  12-note chroma → correlation with Temperley major/minor profiles. Runs on the server about 1 s
  per song, cached per video. The UI asks for it a few seconds after a song starts. Leaders' results
  are saved to Firestore, so it happens once per song for the whole team.
- **Key UI:** Original (detected, locked; double-click or ✎ to correct, or "Detect
  automatically" to redo) → **Play in** (select; picks the shortest shift, −6…+5, so B → A = −2)
  → Shift. Correcting the original only relabels; it doesn't change what you hear.
- **Capo hints** for guitarists (open C/A/G/E/D shapes, capo ≤ 7, lowest first).
- **Other Chordify-like ideas, suggested but not built:** chord display, BPM, A-B section loop,
  count-in, tuning correction for off-pitch recordings. (Detected tuning offsets on 12 songs were
  only −3 to +3 cents, so the last one isn't needed yet.)

**Something the AI got wrong that I had to catch:**
1. **Key-detection accuracy, measured honestly:** 7 of 8 matched the keys the AI *remembered* for
   those recordings, plus the strict check (song vs. its −2 transposition: detected exactly 2
   apart). The miss, "How Great Is Our God" (Chris Tomlin channel, "Lyrics And Chords" video),
   came out Db, not C, with the *largest* margin of all songs. Either the memory or that video's
   arrangement is off. **Unresolved; the detector was not tuned to force it.** The expected keys
   are from memory and could themselves be wrong. Oceans was a live version, marked "unsure".
2. Its first confidence formula said 1.00 for every song (useless). Recalibrated from the measured
   gaps (0.17-0.33 between the best key and the runner-up, which was almost always the
   dominant). Now 0.71-1.0 on the new songs.
3. **It hit stale servers twice more**, the exact gotcha it had written into CLAUDE.md an hour
   earlier: a leftover test server held port 8799, the new one died with EADDRINUSE, and the
   timings it first read came from old code (and a "Not found" it almost misread). Found from
   the log. Test servers now use a random port, and leftovers are identified by their
   `bash.exe` parent, so my `npm start` (parent `cmd.exe`) was never touched.
4. **A real regression it found by testing a brand-new song:** yt-dlp *downloads* started failing
   with HTTP 403 and "No supported JavaScript runtime". Adding `--js-runtimes node` fixed downloads
   but made lookups 3× slower (7-9 s vs 2-3 s). Kept fast lookups. The server now saves the song
   itself from the already-looked-up URL in 1 MB range requests, with yt-dlp + node as the
   fallback. Brand-new song to detected key: 6.6-8 s.
5. **Not verified:** the new key panel has not been seen in a browser (no browser tool in this
   session). Firestore saving of the new fields `m`/`oa`/`oc` is untested (no Firebase project
   yet). The dblclick-to-edit doesn't fire reliably on touch screens, which is why there's also
   a ✎ button.

## Milestone 5: setlist page, admin, trial mode, practice tools, tempo, real browser tests — 2026-12-15

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code, web search and a page-reading agent (YouTube and CCLI
policies), headless Google Chrome driven over the DevTools protocol, Node.js 24.14.1.

**What I asked for:** An A–B section loop, BPM detection and a count-in click. Sheet music: a CCLI
SongSelect API if there is one, otherwise a clear link to our Google Drive files. A setlist page that
plays in order and shows original key, transposed key and BPM. An admin page to edit setlists after
logging in. No saving without a login, unless it is a temporary trial that deletes itself. An updated
README. Answers: how does Chordify do this, can we go public, paid or with ads, and do we still need a
Raspberry Pi?

**What I kept as-is:** Live transposing, the sync engine, key detection, the look of the player.

**What I changed or rejected, and why:**
- **Setlists hold their own keys.** A key set in a setlist stays in that setlist; a song's usual key is the
  fallback. Milestone 2 had one key per song for everything, which breaks when two leaders use
  different keys.
- **Trial mode:** only listed leaders write to Firestore. Everyone else's changes stay in their browser
  for 7 days. Setlists made before this version became trials. Leaders can promote a trial with "Save
  for the team".
- **Tempo and beats** in `analyze.js`: onset strength, autocorrelation, Ellis beat tracker. 7 of 7
  recordings matched the expected BPM (all slow songs). A and B snap to detected beats.
- **Sheet music is a link,** per song with an optional override per setlist. CCLI's API programme is
  reported closed to new partners. Only http(s) links are accepted.
- **Going public: not with this version.** YouTube's guide for developers forbids letting users "modify the audio
  or video portions of a video". The README now says what a public version could contain.
- **The Raspberry Pi is optional, a server is not,** for transposing YouTube audio. Any computer that is on
  will do.

**Something the AI got wrong that I had to catch:**
1. **It said three times that it had no way to open the page in a browser. It did:** Chrome was installed
   all along. The first real run failed 7 checks, and the testing found five bugs:
   (a) if yt-dlp or ffmpeg was slow at a cold start, the server called it "missing" and switched
   off search and transposing until restarted; (b) **on a plain http address, such as a phone on the same
   Wi-Fi, tapping a song crashed the page and nothing played,** while the README recommended exactly
   that address; (c) the play button showed ▶ while playing, since version 0.1; (d) "Audio only"
   pressed while the next video was loading stayed silent; (e) a failed key detection in Admin showed
   a spinner forever (found by reading the code).
2. **It told me a browser extension would be the legitimate way to go public.** It had not read YouTube's rules
   then. They forbid modifying a video's audio in an app built on the player, so an extension paired
   with our site is doubtful too.
3. Its half/double-tempo rule was a guess. It made 6 of 7 ballads come out at double speed and was
   removed.
4. Detected beats were 37 ms early at every tempo. Measured on click tracks and corrected (now within
   7 ms).
5. The setlist page would have redrawn itself every 300 ms for anyone not signed in. Found on
   re-reading, before running.
6. Its first version gave leaders no way to keep setlists made before Firebase existed.
7. **Measured for the first time on real YouTube:** sound and picture are 20-35 ms apart in Chrome on this PC.
8. **Not verified:** Firebase sign-in, Firestore saving, the rules and "Save for the team" (no Firebase project
   yet); iPhone Safari and real Android phones, including playing with the screen off; count-in
   timing by ear; tempo on fast songs; how the shifted audio sounds.

## Milestone 6: private leader list, instant admin, archive, problem reports, ready to host — 2026-12-16

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code, Firebase CLI 15.13 local emulators, headless Chrome, web
search (DreamHost and GitHub Pages plans).

**What I asked for:** No email addresses in public files. Shift should update at once in Admin. Drop the tempo
controls, keep the BPM. Clearer guitar line, as pills. Search as I type. Setlists newest first, past ones
faded, the upcoming one marked, and a sensible way to archive in bulk. Can it run on GitHub Pages or a
DreamHost subdomain, and move to its own domain later? A beta flag, and a way for members without a
GitHub account to report problems.

**What I kept as-is:** The player, the page layouts, trial mode, autosave.

**What I changed or rejected, and why:**
- **Leaders are listed in a private Firestore collection,** not in `config.js` or the rules. Environment
  variables were considered and rejected: a web page can only use values it sends to every visitor. The
  Firebase config itself is safe to publish.
- **Label:** "Guitar capo", not my suggestion "Guitar tuning", because a capo doesn't change the tuning.
- **Search as you type:** known songs match on every letter; YouTube is asked after a 0.7 s pause. Each
  YouTube search takes about 3 s, so asking on every letter would be slow and could get us blocked.
- **One archive button, "older than 3 months",** instead of month/quarter/year choices. Nothing is deleted,
  any setlist can be restored, and the archive page groups them by year.
- **Problem reports go to Firestore,** with the page, song and browser added automatically. Leaders read them
  in Admin and can open a ready-filled GitHub issue, which leaves out the reporter's name.
- **Hosting:** the pages can live on any web host (`API_BASE` points them at the server). The server half
  can't run on GitHub Pages, and DreamHost documents Node.js only for VPS and dedicated plans.

**Something the AI got wrong that I had to catch:**
1. **I raised the email question; the real leak was elsewhere.** The app wrote the signed-in leader's email into
   every song and setlist, which anyone can read. The database was still empty, so nothing leaked. A test now
   checks that no address is in public data.
2. **Shift was slow because of a deliberate wait:** the row refused to redraw until the menu lost focus.
3. **The 2× button had no limit** and saved numbers like 4190. Values outside 40-220 are now ignored, and the
   detected BPM replaces any saved one when the song is played.
4. **Leaders could not have saved detected keys:** the first rules required a shift, which a newly detected song
   doesn't have, and the app hid the error. Found while rewriting the rules.
5. Saving a new setlist for the first time rebuilt the form and took the cursor away mid-typing.
6. The default date used UTC, so before 9 am in Korea it would have been a Saturday.
7. A key detected before signing in was never saved for the team.
8. The Beta badge made the header too wide for phones (524 px). Caught by the browser test.
9. Saves seemed to freeze in the new Firebase test. Cause: Chrome's connection limit with the local emulator;
   14 of 14 saves worked once that was ruled out.
10. **Not verified:** Google sign-in on the real project (tested only on the emulator), the real DreamHost and
    Tailscale set-up, real phones.

## Milestone 7: team passcode, public links that expire, KakaoTalk in and out, unattended server — 2026-12-16

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code, Firebase CLI emulators, headless Chrome, web search (DreamHost,
PM2, YouTube blocking of data-centre addresses).

**What I asked for:** The page matched to our real KakaoTalk setlist. Only the shared setlist visible to outsiders,
until midnight after its Sunday in Korea; ideally they would get a YouTube playlist instead, which I thought was
impossible. A team passcode entered once per phone. A system that runs without me while I'm abroad, maybe on my
DreamHost VPS.

**What I kept as-is:** The player, the Admin layout, trial mode for members, the leader list.

**What I changed or rejected, and why:**
- **The YouTube fallback is possible:** YouTube builds a playlist from a link with the video IDs in it. I don't need a
  second list. The link format isn't documented, so YouTube could drop it.
- **Outsiders see a page with the titles and a YouTube button,** not an automatic redirect. A redirect would also send
  away team members who haven't entered the passcode yet.
- **A separate public copy of each setlist** holds only titles and videos, with an end time the database checks. The
  full setlist is never readable without the passcode.
- **The passcode is checked by the database rules,** using an anonymous sign-in per phone. No server is needed, and
  changing it locks out every phone.
- **KakaoTalk:** paste our message to create a setlist, copy one out in the same format.
- **Server address and key are set in Admin,** so the server can move without uploading anything.
- **For running unattended:** PM2 settings, a daily yt-dlp update with checksum check, a limit on saved recordings, and
  `npm run check-youtube` to find out whether YouTube blocks the VPS before relying on it.
- **Not built yet:** a marketing page with screenshots. The welcome page covers it until a public version exists.

**Something the AI got wrong that I had to catch:**
1. **It left every setlist and sheet music link readable by anyone** through milestone 6, and only raised it as a question
   at the end. Now closed.
2. It assumed every song has a YouTube video. Song 5 in my real setlist has a Google Drive recording instead.
3. It first read `(*B)` as the recording's key. Noel fits, but "Your Grace is Enough" is marked `(*A)` and its recording is
   in G. Not resolved: I need to say what the star means.
4. The daily update could have stopped retrying after a half-finished download. Found on re-reading.
5. **Not verified:** the real VPS (YouTube may block it), PM2 and the proxy there, anonymous sign-in on the real
   project, KakaoTalk's built-in browser, and real phones.

## Milestone 8: no server needed, own files, official YouTube search, push to publish — 2026-12-16

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code, headless Chrome, Firebase emulators, Google's API documentation.

**What I asked for:** What the star means: the original key of the original recording. Why not the official YouTube API, and
why not do the analysis and pitch change in the user's own browser? Could people use their own files without us storing
them? Above all, less work for me: serverless if possible, and push to publish instead of uploading to a VPS.

**What I kept as-is:** The player, setlists, passcode, KakaoTalk format. The server still works, but is now optional.

**What I changed or rejected, and why:**
- **The star is the original key.** It is shown as "Orig" next to the recording's own key, because the video I pick may already
  be in our key. The KakaoTalk message adds the star by itself when we play in another key.
- **Google Drive recordings play in any key with no server.** The browser fetches, analyses and transposes them. This
  replaces my download, change key, upload, share routine: one original file covers every key.
- **`/?own`: files from your own device,** open to anyone. Nothing is uploaded; a test checks that.
- **Search, titles and playlists use YouTube's official API,** with our server as the fallback. The API never provides
  sound, so it can't replace yt-dlp for changing the key of a video.
- **A push runs the tests and publishes to GitHub Pages.** A self-hosted server, if there is one, updates itself from a
  branch that only moves when the tests pass.
- **Capturing the sound of the browser tab was considered and not built.** Browsers ask for permission every time, and it
  isn't available in all the most used browsers.

**Something the AI got wrong that I had to catch:**
1. **It recommended a VPS when most of this could be serverless.** The pitch change was already in the browser since milestone 3,
   and the key detection was plain JavaScript that could have moved there at any time. It took my question to get there.
2. Its check for the server gave up after 8 seconds and then treated the server as gone for a minute. Suspected cause of
   two failed test runs; not seen again in three rounds after the change.
3. Two of its tests depended on lucky timing and failed now and then. Rewritten.
4. **Not verified:** Google's real Drive and YouTube answers (both APIs are still off in my project; only their permission for
   other websites was checked), the GitHub workflow (it runs only after a push), real phones, and the server's
   self-update.

## Milestone 9: ready to go public: commit history, licence, server guide — 2026-12-16

**Tool(s) used:** Claude Code (Opus 5.5) in VS Code, git filter-branch, GitHub CLI, DreamHost, Tailscale and Node.js documentation.

**What I asked for:** My Gmail removed from the commit history. The MIT licence. A SERVER.md for the DreamHost VPS, Windows (this
ARM laptop and an Intel desktop) and a Raspberry Pi, with pros and cons and anything else I should know.

**What I kept as-is:** The app itself. Commit dates, messages and files are identical; only the address changed.

**What I changed or rejected, and why:**
- **All 5 commits now use my GitHub noreply address,** and this repository is set to use it from now on. A backup was made first.
- **One installer for every computer:** `npm run autostart` starts the server now and after every restart, makes the server key, and
  needs no administrator rights. It replaces the PM2 settings from milestone 7.
- **Native ARM versions of yt-dlp and ffmpeg** on this laptop. ffmpeg decodes a song in 0.9 s instead of 1.2 s.
- **A "Server check" workflow** to try the installation on four kinds of computer from GitHub, including ARM Linux.
- **Recommendation:** no server at first; a Raspberry Pi if we miss it; the VPS only if YouTube doesn't block it.

**Something the AI got wrong that I had to catch:**
1. **Setup failed in Git Bash on Windows** because Git brings its own `tar`. Found by installing into a fresh copy. It had only
   ever been run from PowerShell.
2. Milestone 4 looked for a native ARM yt-dlp only through Python and missed that yt-dlp publishes one.
3. The PM2 settings from milestone 7 were never tried on any computer. They are gone.
4. A force push doesn't erase the old commits from GitHub: they can still be opened by their number. Checked, and reported to me.
5. **Not verified:** Raspberry Pi, Intel desktop, DreamHost, Tailscale Funnel, and the Linux half of the installer. Google's two APIs
   still refuse our key.
