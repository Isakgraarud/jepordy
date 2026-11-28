/*
 * stop.js: "npm stop"
 * -------------------
 * Stops a running game from any Terminal window. It does the same as
 * pressing Ctrl+C in the window where the game runs: the game is saved and
 * the Cloudflare tunnel is closed.
 *
 * How: when the game starts, server.js writes its process number to
 * game.pid. This script reads that number and asks that process to stop.
 */

const fs = require('fs');
const path = require('path');

const PID_FILE = path.join(__dirname, 'game.pid');

function isRunning(pid) {
  try {
    process.kill(pid, 0); // signal 0 = "are you there?" (doesn't stop anything)
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // exists, but belongs to someone else
  }
}

let pid = null;
try {
  pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
} catch (_) {
  /* no file = not running */
}

if (!pid || !isRunning(pid)) {
  try { fs.unlinkSync(PID_FILE); } catch (_) { /* ignore */ }
  console.log('The game is not running.');
  process.exit(0);
}

console.log('Stopping the game (saving scores and closing the tunnel)...');
process.kill(pid, 'SIGINT'); // the same signal as Ctrl+C

// Wait up to 8 seconds for it to finish.
const started = Date.now();
const timer = setInterval(() => {
  if (!isRunning(pid)) {
    clearInterval(timer);
    console.log('✅ Stopped. Scores are saved in state.json.');
    process.exit(0);
  }
  if (Date.now() - started > 8000) {
    clearInterval(timer);
    console.log(`⚠️  The game (process ${pid}) did not stop. Press Ctrl+C in its Terminal window, or run: kill ${pid}`);
    process.exit(1);
  }
}, 200);
