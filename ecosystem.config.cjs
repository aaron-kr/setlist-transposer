// PM2 settings for running the server unattended:  pm2 start ecosystem.config.cjs
// Put private values in .env (never in Git), one per line:  ACCESS_KEY=something-long
const fs = require('node:fs');
module.exports = {
  apps: [{
    name: 'setlist',
    script: 'server.js',
    cwd: __dirname,
    node_args: fs.existsSync(`${__dirname}/.env`) ? '--env-file=.env' : '',
    env: { PORT: 8787, HOST: '127.0.0.1', AUTO_UPDATE: '1', AUTO_DEPLOY: '1' }, // only reachable through the web server's https proxy
    max_memory_restart: '700M',
  }],
};
