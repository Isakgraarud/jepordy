/*
 * tunnel.js
 * ---------
 * Starts a Cloudflare "quick tunnel" so phones can reach the game from
 * anywhere (also on 4G/5G). No Cloudflare account is needed.
 *
 * It runs this command in the background:
 *     cloudflared tunnel --url http://localhost:3000 --no-autoupdate
 *
 * cloudflared prints a random address like https://some-words.trycloudflare.com.
 * We read that address from its output and hand it to the server, which puts it
 * in the QR code. Everything cloudflared prints is also written to
 * cloudflared.log, which is handy for troubleshooting.
 *
 * If cloudflared crashes, it is restarted (a restart gives a NEW address,
 * and the QR code updates by itself).
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// Matches the tunnel address. "api.trycloudflare.com" is cloudflared's own
// service address (it shows up in error messages), so it is skipped.
const URL_PATTERN = /https:\/\/([a-z0-9-]+)\.trycloudflare\.com/gi;

const RESTART_DELAY_MS = 5000;
const MAX_RESTARTS = 5;

/** Find the tunnel address in a piece of cloudflared output (or null). */
function findTunnelUrl(text) {
  for (const match of text.matchAll(URL_PATTERN)) {
    if (match[1].toLowerCase() !== 'api') return match[0].toLowerCase();
  }
  return null;
}

class Tunnel {
  /**
   * @param {object} options
   * @param {number} options.port        Local port of the game server
   * @param {Function} options.onUrl     Called with the URL (or null when it goes away)
   * @param {Function} options.onStatus  Called with a status word (see setStatus)
   * @param {string} [options.command]   The cloudflared program (default "cloudflared")
   */
  constructor({ port, onUrl, onStatus, command, log }) {
    this.port = port;
    this.onUrl = onUrl || (() => {});
    this.onStatus = onStatus || (() => {});
    this.command = command || 'cloudflared';
    this.log = log || console.log;
    this.child = null;
    this.url = null;
    this.status = 'off';
    this.stopped = true;
    this.restarts = 0;
    this.restartHandle = null;
    this.logFile = path.join(__dirname, 'cloudflared.log');
  }

  /**
   * Status words:
   *   off        not started (or started with --no-tunnel)
   *   starting   cloudflared is starting
   *   url        address received, waiting for the connection
   *   connected  ready: phones can join through the address
   *   restarting cloudflared stopped; trying again in a few seconds
   *   missing    cloudflared is not installed
   *   failed     gave up after several restarts
   */
  setStatus(status) {
    this.status = status;
    this.onStatus(status);
  }

  setUrl(url) {
    if (url === this.url) return;
    this.url = url;
    this.onUrl(url);
  }

  start() {
    this.stopped = false;
    this.setStatus('starting');

    // Start a fresh log file for this run.
    try { fs.writeFileSync(this.logFile, `--- cloudflared started ${new Date().toISOString()} ---\n`); } catch (_) { /* ignore */ }

    const args = ['tunnel', '--url', `http://localhost:${this.port}`, '--no-autoupdate'];
    let child;
    try {
      child = spawn(this.command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      this.handleSpawnError(err);
      return;
    }
    this.child = child;

    // cloudflared writes its messages to stderr, but we read both to be safe.
    // We keep a little of the previous output in case the address is split
    // between two chunks.
    const watch = (stream) => {
      let tail = '';
      stream.on('data', (chunk) => {
        const text = chunk.toString();
        try { fs.appendFileSync(this.logFile, text); } catch (_) { /* ignore */ }
        const combined = tail + text;
        tail = combined.slice(-300);

        const url = findTunnelUrl(combined);
        if (url && url !== this.url) {
          this.setUrl(url);
          this.setStatus('url');
        }
        if (/Registered tunnel connection/i.test(combined) && this.status !== 'connected') {
          this.restarts = 0; // it works, so reset the restart counter
          this.setStatus('connected');
        }
        // Show real errors in the terminal (but not the normal chatter, and
        // not the "exiting" messages when we are stopping it on purpose).
        if (this.stopped) return;
        for (const line of text.split('\n')) {
          if (/\bERR\b/.test(line) || /failed to/i.test(line)) this.log(`[tunnel] ${line.trim()}`);
        }
      });
    };
    watch(child.stdout);
    watch(child.stderr);

    child.on('error', (err) => this.handleSpawnError(err));

    child.on('exit', (code, signal) => {
      if (this.child === child) this.child = null;
      if (this.stopped || this.status === 'missing') return;
      this.setUrl(null);
      if (this.restarts >= MAX_RESTARTS) {
        this.log(`[tunnel] cloudflared stopped (code ${code}, signal ${signal}) and has failed ${MAX_RESTARTS} times. Giving up. See cloudflared.log.`);
        this.setStatus('failed');
        return;
      }
      this.restarts++;
      this.log(`[tunnel] cloudflared stopped (code ${code}). Restarting in ${RESTART_DELAY_MS / 1000} s (attempt ${this.restarts}/${MAX_RESTARTS})...`);
      this.setStatus('restarting');
      this.restartHandle = setTimeout(() => {
        if (!this.stopped) this.start();
      }, RESTART_DELAY_MS);
    });
  }

  handleSpawnError(err) {
    if (err && err.code === 'ENOENT') {
      this.log(
        '[tunnel] cloudflared is not installed (or not found), so there is no internet link.\n' +
        '         The game still works on the same Wi-Fi via the local address above.\n' +
        '         Install it with:  brew install cloudflared   (see README.md)'
      );
      this.setStatus('missing');
    } else {
      this.log(`[tunnel] Could not start cloudflared: ${err && err.message}`);
      this.setStatus('failed');
    }
    this.child = null;
  }

  /** Stop cloudflared nicely. Resolves when it has exited (forces it after 3 s). */
  stop() {
    this.stopped = true;
    clearTimeout(this.restartHandle);
    const child = this.child;
    if (!child || child.exitCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const force = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(force);
        resolve();
      });
      try { child.kill('SIGTERM'); } catch (_) { resolve(); }
    });
  }

  /** Last-resort stop when Node is exiting (must be instant). */
  killNow() {
    this.stopped = true;
    if (this.child && this.child.exitCode === null) {
      try { this.child.kill('SIGKILL'); } catch (_) { /* ignore */ }
    }
  }
}

module.exports = { Tunnel, findTunnelUrl };
