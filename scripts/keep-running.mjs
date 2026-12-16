// Runs the server and starts it again whenever it stops: after a crash, or after it has fetched a new
// version of itself (AUTO_DEPLOY in server.js). Started at boot by "npm run autostart".
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG = path.join(ROOT, 'server.log'), PID = path.join(ROOT, '.server.pid');
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch {} // no .env yet
const env = { HOST: '127.0.0.1', PORT: '8787', AUTO_UPDATE: '1', ...process.env };
if (!env.AUTO_DEPLOY) {
  // Only a copy made for serving (the "live" branch) updates itself. Never a folder someone is coding in.
  let branch = ''; try { branch = execFileSync('git', ['-C', ROOT, 'branch', '--show-current'], { encoding: 'utf8', windowsHide: true }).trim(); } catch {}
  env.AUTO_DEPLOY = branch === 'live' ? '1' : '0';
}
const log = line => {
  try { if (fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, LOG + '.old'); } catch {}
  fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
};

const answers = await fetch(`http://127.0.0.1:${env.PORT}/api/status`).then(r => r.ok, () => false);
if (answers) { console.log(`A server is already running on port ${env.PORT}.`); process.exit(0); }
fs.writeFileSync(PID, String(process.pid));

let wait = 1;
function start() {
  const began = Date.now();
  const p = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [p.stdout, p.stderr]) s.on('data', d => String(d).split(/\r?\n/).filter(l => l.trim()).forEach(log));
  const stop = () => { p.removeAllListeners('exit'); p.kill(); try { fs.unlinkSync(PID); } catch {} process.exit(0); };
  process.removeAllListeners('SIGTERM'); process.removeAllListeners('SIGINT');
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  p.on('exit', code => {
    // quick repeated crashes: wait longer each time, up to 5 minutes
    wait = Date.now() - began > 60000 ? 1 : Math.min(wait * 2, 300);
    log(`Server stopped (${code}). Starting again in ${wait} s`);
    setTimeout(start, wait * 1000);
  });
}
log('Starting');
start();
