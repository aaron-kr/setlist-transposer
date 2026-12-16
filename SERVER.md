# Setting up the server

## Do you need one?

Only to hear **YouTube videos in a different key**, to detect their key and tempo, and to open TinyURL links when
pasting a KakaoTalk setlist. Everything else works without it, including songs from Google Drive in any key.

If the server is off, nothing breaks: YouTube songs simply play in their original key. So try the first few weeks
without one, and see whether you miss it.

## Which computer?

| | Raspberry Pi | Desktop PC (Intel) | This laptop (ARM) | DreamHost VPS |
|---|---|---|---|---|
| **YouTube allows it** | ✅ Very likely (home connection) | ✅ Very likely | ✅ Works today | ⚠️ **Often blocked.** Test first |
| **Always on** | ✅ Made for it | 🟡 If it never sleeps | ❌ Sleeps, travels with you | ✅ Yes |
| **Survives a power cut** | ✅ Starts by itself | 🟡 After you sign in to Windows | 🟡 After you sign in | ✅ Yes |
| **Electricity** (rough) | ~5 W | ~50–100 W | ~10–20 W | None for you |
| **Cost** | The Pi, card and power supply | Nothing extra | Nothing extra | Your monthly plan |
| **Setup effort** | Medium, once | Low | Low | Highest |
| **While you're in the US** | ✅ Leave it plugged in | 🟡 Someone must sign in after a restart | ❌ Comes with you | ✅ Nothing to look after |
| **Fixing it from far away** | ✅ Through Tailscale | 🟡 Needs remote desktop | – | ✅ SSH |
| **Tested with this app** | Not yet | Not yet, same steps as the laptop | ✅ Fully | Not yet |

**Recommendation**

1. **For trying it out:** this laptop, or the desktop. Ten minutes.
2. **For good, and while you're abroad:** a **Raspberry Pi** (4 or 5, 2 GB or more) at church or home. It has the home
   connection YouTube accepts, uses almost no power and needs no one to sign in.
3. **The VPS only if it passes the YouTube test** for several days. A block can also start later, without warning.

You can switch at any time: set up the new one, then enter its address in Admin. Nothing else changes.

## The same steps everywhere

On every computer it comes down to this:

```bash
git clone -b live https://github.com/aaron-kr/setlist-transposer.git setlist-server
cd setlist-server
npm run setup        # downloads what it needs (about 400 MB)
npm run autostart    # starts it now and after every restart, and shows your server key
```

Then give it an https address, and enter **address and key** in **Admin → Team access**.

**After that you never update it by hand.** It checks every 5 minutes for code you've pushed (only versions that passed the
tests), updates yt-dlp daily, restarts itself after a crash, and keeps saved songs under 2 GB.

- The `live` branch appears after the first successful "Test and publish" run on GitHub, so make the repository public and
  turn on Pages first.
- Use a **separate folder** from the one you write code in. Only a copy on the `live` branch updates itself.

---

## 1. Raspberry Pi

**You need:** a Pi 4 or 5, its power supply, a 32 GB card, and ideally a network cable to the router.

1. With [Raspberry Pi Imager](https://www.raspberrypi.com/software/), install **Raspberry Pi OS Lite (64-bit)**. It must be 64-bit.
   In the settings, choose a name (`setlist`), a user and password, your Wi-Fi if there's no cable, and turn on **SSH**.
2. Start the Pi, wait two minutes, then connect from your PC's terminal:
   ```bash
   ssh YOURNAME@setlist.local
   ```
3. Install Node.js and Git:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
   sudo apt install -y nodejs git python3
   ```
4. Do [the same steps everywhere](#the-same-steps-everywhere).
5. Install Tailscale and give the server its address:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up --ssh
   sudo tailscale funnel --bg 8787
   ```
   Open the links it prints and approve. The last command shows your `https://….ts.net` address. `--ssh` lets you log in to
   the Pi from anywhere through Tailscale.
6. Test it: `sudo reboot`, wait two minutes, then open `https://….ts.net/api/status`. You should see a line of text.

## 2. Windows: this laptop (ARM) or the desktop (Intel)

The steps are identical. Setup picks the right downloads for each processor.

1. Install [Node.js](https://nodejs.org) (LTS), [Git](https://git-scm.com/download/win), [Python](https://www.python.org/downloads/) (optional, makes
   lookups faster) and [Tailscale](https://tailscale.com/download/windows). This laptop already has the first three.
2. Open PowerShell in the folder where it should live, and do [the same steps everywhere](#the-same-steps-everywhere).
3. Give it an address, and keep Tailscale running when nobody is signed in:
   ```powershell
   tailscale funnel --bg 8787
   tailscale set --unattended=true
   ```
   Approve the link it prints. It then shows your `https://….ts.net` address.
4. Stop Windows from sleeping while plugged in:
   ```powershell
   powercfg /change standby-timeout-ac 0
   ```
   On a laptop also set **Closing the lid: Do nothing** (Control Panel → Power Options).

**Good to know**

- It starts when you **sign in**, not when Windows starts. After an update restarts the PC overnight, it stays off until
  someone signs in.
- It runs without a window. To see what it's doing, open `server.log`.
- **On the laptop where you write code,** `npm start` uses the same port. Either stop the server first
  (`npm run autostart -- --remove`), or add `PORT=8788` to the server folder's `.env`, run `npm run autostart` again, and
  use 8788 in the Tailscale command.

## 3. DreamHost VPS

**Test YouTube first.** It takes five minutes and may save you the rest.

1. Connect with SSH and install Node.js for your user ([DreamHost's guide](https://help.dreamhost.com/hc/en-us/articles/360029083351)):
   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
   source ~/.bashrc
   nvm install 24
   ```
   Skip this if you chose DreamHost's Node.js option and `node -v` already shows 20.12 or newer.
2. Run the first three of [the same steps](#the-same-steps-everywhere), up to `npm run setup`, and then:
   ```bash
   npm run check-youtube
   ```
   **If songs fail, stop here and use a Pi or PC instead.** If all five work, repeat it on the next few days before relying on it.
3. Add a subdomain with an https certificate in the DreamHost panel, for example `audio.yourchurch.org`.
4. Connect the subdomain to the server. There are two kinds of VPS:

   **Managed VPS:** panel → Servers & Usage → Manage → **Proxy Server**, port `8787`
   ([guide](https://help.dreamhost.com/hc/en-us/articles/217955787)). DreamHost's proxy only reaches programs that listen on all addresses, so create
   `.env` before the next step:
   ```bash
   echo "HOST=0.0.0.0" > .env
   echo "ACCESS_KEY=$(openssl rand -hex 18)" >> .env
   ```

   **VPS with root access:** add this inside the subdomain's `server { … }` block in Nginx, then `sudo nginx -s reload`:
   ```nginx
   location / {
     proxy_pass http://127.0.0.1:8787;
     proxy_buffering off;
   }
   ```
5. `npm run autostart`, then open `https://audio.yourchurch.org/api/status`.
6. Restart the VPS once from the panel and check that address again. I found nothing in DreamHost's guides about starting
   programs after a restart, so make sure it works on your plan.

You don't need PM2, but if you prefer it: `pm2 start "npm run keep-running" --name setlist`.

---

## Good to know, wherever it runs

**Connecting the app.** In Admin → Team access, enter the address (`https://…`, without `/api/status`) and the server key. Phones
pick it up the next time they open the app. On `localhost` the app always uses the server on that computer.

**Safety**

- The server key keeps strangers from using your server. Team members' phones receive it automatically.
- To change it, edit `ACCESS_KEY` in `.env`, run `npm run autostart` again, and update it in Admin.
- The server changes itself to whatever is on the `live` branch, so protect your GitHub account with two-factor sign-in, and be
  careful about who can push or approve pull requests.
- Nothing irreplaceable is stored on it. Setlists and keys are in Firebase, so a broken server can simply be set up again.

**Tailscale**

- Funnel is available on the free plan, but it's still a beta feature and has a speed limit that Tailscale doesn't publish. One
  song is about 4–6 MB. If it feels slow when many people listen at once, use a Cloudflare Tunnel or a VPS instead.
- Device keys expire after 180 days. In the [Tailscale admin console](https://login.tailscale.com/admin/machines), choose **Disable key expiry** for the
  server, or it will go offline while you're away.
- The address stays the same after restarts.

**When YouTube songs stop changing key**

1. Open `https://YOUR-ADDRESS/api/status`. No answer means the computer, its internet or Tailscale is off.
2. If it answers, run `npm run check-youtube` on the server.
3. `server.log` shows what went wrong. `npm run update-ytdlp` fetches the newest yt-dlp at once.
4. Until it's fixed, use a Google Drive recording for songs you need in another key.

**Before you travel:** restart the server computer once and check that it comes back by itself; turn off key expiry; and show one
other person where it is and how to unplug it and plug it back in.

**The rules.** Taking sound from YouTube is against its terms. Keep the server for your own team, with the key set, and don't
offer it to the public. See [README](README.md#private-tool-not-a-public-service).

## Commands

| Command | What it does |
|---|---|
| `npm run setup` | Download yt-dlp and ffmpeg |
| `npm run autostart` | Start now and after every restart |
| `npm run autostart -- --remove` | Stop, and don't start again |
| `npm run check-youtube` | Does YouTube work from this computer? |
| `npm run update-ytdlp` | Update yt-dlp now |

| Setting in `.env` | Default | Meaning |
|---|---|---|
| `ACCESS_KEY` | made for you | The server key |
| `PORT` | `8787` | Port on this computer |
| `HOST` | `127.0.0.1` | `0.0.0.0` = reachable from other computers directly |
| `CACHE_MAX_MB` | `2000` | Space for saved songs |
| `MAX_JOBS` | `2` | Songs prepared at the same time; use `1` on a small Pi |

**Trying it without buying anything:** once the repository is on GitHub, Actions → **Server check** → Run workflow installs and
starts the server on four kinds of computer, including an ARM Linux one much like a Pi.
