// npm run autostart             start the server now, and every time this computer starts
// npm run autostart -- --remove stop it and undo that
//
// Windows: a small file in your Startup folder (runs when you sign in). Linux: a line in your crontab
// (runs at boot). Neither needs administrator rights.
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEEP = path.join(ROOT, 'scripts', 'keep-running.mjs'), PID = path.join(ROOT, '.server.pid'), ENV = path.join(ROOT, '.env');
const windows = process.platform === 'win32', remove = process.argv.includes('--remove');
if (!windows && process.platform !== 'linux') { console.log('On this system, run "npm run keep-running" and leave it open.'); process.exit(1); }

const startupFile = () => path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Setlist server.vbs');
const MARK = '# setlist-transposer';
const crontab = () => { try { return execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const others = () => crontab().split('\n').filter(l => l.trim() && !l.includes(MARK));
const saveCrontab = lines => execFileSync('crontab', ['-'], { input: lines.join('\n') + (lines.length ? '\n' : '') });

function stop() {
  let pid; try { pid = Number(fs.readFileSync(PID, 'utf8')); } catch { return; }
  try { if (windows) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(pid, 'SIGTERM'); } catch {} // already stopped
  try { fs.unlinkSync(PID); } catch {}
}

if (remove) {
  stop();
  if (windows) fs.rmSync(startupFile(), { force: true }); else saveCrontab(others());
  console.log('The server is stopped and will no longer start by itself.');
  process.exit(0);
}

if (!fs.existsSync(ENV)) fs.writeFileSync(ENV, `# Keeps strangers off this server. Enter the same value in Admin -> Team access -> Server key.\nACCESS_KEY=${randomBytes(18).toString('base64url')}\n`, { mode: 0o600 });
process.loadEnvFile(ENV);
const PORT = process.env.PORT || 8787;

if (windows) {
  // a .vbs file starts it without a window that someone could close by accident
  const q = s => s.replace(/"/g, '""');
  fs.writeFileSync(startupFile(), `CreateObject("WScript.Shell").Run """${q(process.execPath)}"" ""${q(KEEP)}""", 0, False\r\n`, 'utf16le');
} else saveCrontab([...others(), `@reboot sleep 20; '${process.execPath}' '${KEEP}' >/dev/null 2>&1 ${MARK}`]);

stop();
spawn(process.execPath, [KEEP], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true }).unref();
for (let i = 0; i < 60; i++) {
  await new Promise(r => setTimeout(r, 1000));
  const s = await fetch(`http://127.0.0.1:${PORT}/api/status`).then(r => r.json(), () => null);
  if (!s) continue;
  console.log(`
The server is running, and starts by itself when ${windows ? 'you sign in to Windows' : 'this computer starts'}.

  Server key:  ${process.env.ACCESS_KEY}
  Log file:    ${path.join(ROOT, 'server.log')}
${s.ytdlp && s.ffmpeg ? '' : '\n  Something is missing: run "npm run setup" first.\n'}
Next: give it an https address (SERVER.md), then enter the address and this key in Admin -> Team access.`);
  process.exit(0);
}
console.error('The server did not answer within a minute. See server.log for the reason.');
process.exit(1);
