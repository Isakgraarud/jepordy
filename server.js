/*
 * server.js  (start here)
 * -----------------------
 * Run it with:   npm start          (game + Cloudflare tunnel)
 *           or:  npm run local      (game only, same Wi-Fi)
 *
 * What it does:
 *   1. Reads config.json and the questions file.
 *   2. Serves the three web pages: /screen (TV), /play (phones), /host (you).
 *   3. Talks to all pages live with Socket.IO.
 *   4. Starts cloudflared so phones can join from anywhere, and puts the
 *      address in the QR code.
 *   5. Saves the game to state.json; stops the tunnel cleanly on Ctrl+C.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const { loadQuestions } = require('./questions');
const { Game, GameError } = require('./game');
const { Tunnel } = require('./tunnel');

/* ==========================================================================
 * 1. Settings
 * ========================================================================== */

const DEFAULT_CONFIG = {
  port: 3000,
  hostPin: '1234',
  questionsFile: 'placeholderQuestions.json',
  answerSeconds: 10, // countdown after a buzz (0 = no countdown)
  finalSeconds: 30, // time to write the Final Round answer (0 = no countdown)
  earlyBuzzLockoutMs: 2000, // lockout for buzzing before the buzzers open
  jackpotMaxWager: 500, // most a team can wager on top of a Jackpot question's value
};

function loadConfig() {
  const file = path.join(__dirname, 'config.json');
  let fromFile = {};
  if (fs.existsSync(file)) {
    try {
      fromFile = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      console.error(`\n❌ config.json is not valid JSON: ${err.message}\n`);
      process.exit(1);
    }
  }
  const config = { ...DEFAULT_CONFIG, ...fromFile };
  if (process.env.PORT) config.port = process.env.PORT; // optional override
  config.port = Number(config.port);
  config.hostPin = String(config.hostPin).trim();
  config.answerSeconds = Math.max(0, Number(config.answerSeconds) || 0);
  config.finalSeconds = Math.max(0, Number(config.finalSeconds) || 0);
  config.earlyBuzzLockoutMs = Math.max(0, Number(config.earlyBuzzLockoutMs) || 0);
  config.jackpotMaxWager = Math.max(0, Math.floor(Number(config.jackpotMaxWager) || 0));
  return config;
}

const config = loadConfig();
const useTunnel = !process.argv.includes('--no-tunnel');
const STATE_FILE = process.env.STATE_FILE || path.join(__dirname, 'state.json');

let questions;
try {
  questions = loadQuestions(config.questionsFile);
} catch (err) {
  console.error(`\n❌ ${err.message}\n`);
  process.exit(1);
}

/* --------------------------------------------------------------------------
 * Questions files the host can switch between (any .json file in the game
 * folder that isn't one of the game's own files).
 * -------------------------------------------------------------------------- */

const NOT_QUESTION_FILES = new Set(['config.json', 'package.json', 'package-lock.json', 'state.json']);

function listQuestionFiles() {
  let names = [];
  try {
    names = fs.readdirSync(__dirname);
  } catch (_) {
    return [];
  }
  return names
    .filter((n) => /\.json$/i.test(n) && !n.startsWith('.') && !n.startsWith('state.') && !NOT_QUESTION_FILES.has(n))
    .sort((a, b) => a.localeCompare(b))
    .map((file) => {
      try {
        const q = loadQuestions(file);
        return { file, ok: true, title: q.title, categories: q.categories.length };
      } catch (err) {
        return { file, ok: false, error: err.message };
      }
    });
}

/** Remember the chosen questions file in config.json, so a restart keeps using it. */
function saveQuestionsFileSetting(file) {
  const configFile = path.join(__dirname, 'config.json');
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err; // a broken config.json: don't overwrite it
  }
  raw.questionsFile = file;
  fs.writeFileSync(configFile, JSON.stringify(raw, null, 2) + '\n');
}

/* ==========================================================================
 * 2. Web server and pages
 * ========================================================================== */

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);

// Socket.IO starts with "long-polling" (works everywhere) and upgrades to
// WebSockets when possible. Both work through the Cloudflare tunnel.
// The ping settings notice a sleeping phone within about 30 seconds.
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000 });

const PUBLIC_DIR = path.join(__dirname, 'public');
const noCache = (res) => res.setHeader('Cache-Control', 'no-cache');

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Is this connection from the laptop itself (not via the tunnel)?
 * Tunnel traffic also arrives from "localhost", but Cloudflare adds its own
 * headers to it, so we check for those.
 */
function isLocal(headers, address) {
  return (
    LOOPBACK.has(address) &&
    !headers['cf-connecting-ip'] &&
    !headers['cf-ray'] &&
    !headers['x-forwarded-for']
  );
}

// "/" sends the laptop to the TV page and everyone else to the player page.
app.get('/', (req, res) => {
  res.redirect(isLocal(req.headers, req.socket.remoteAddress) ? '/screen' : '/play');
});
for (const page of ['screen', 'play', 'host']) {
  app.get('/' + page, (req, res) => {
    noCache(res);
    res.sendFile(path.join(PUBLIC_DIR, page + '.html'));
  });
}
app.use(express.static(PUBLIC_DIR, { index: false, setHeaders: noCache }));

/* ==========================================================================
 * 3. The game
 * ========================================================================== */

const game = new Game({
  questions,
  config,
  stateFile: STATE_FILE,
  onChange: scheduleBroadcast,
  // Sounds and animations go to every page as separate "fx" messages, so a
  // page refresh never replays them.
  onFx: (type, data) => io.emit('fx', { type, ...data }),
});

// Several changes in a row become one update.
let broadcastQueued = false;
function scheduleBroadcast() {
  if (broadcastQueued) return;
  broadcastQueued = true;
  setImmediate(() => {
    broadcastQueued = false;
    broadcast();
  });
}

/** Send each page the view it is allowed to see. */
function broadcast() {
  const publicView = game.publicView();
  io.to('screens').emit('state', publicView);
  io.to('hosts').emit('state', game.hostView());
  for (const socket of io.of('/').sockets.values()) {
    if (socket.data.role !== 'player') continue;
    socket.emit('state', { ...publicView, you: socket.data.teamId ? game.youView(socket.data.teamId) : null });
  }
}

/* ==========================================================================
 * 4. Addresses: tunnel URL, local network URL, QR code
 * ========================================================================== */

const net = {
  tunnelUrl: null,
  tunnelStatus: useTunnel ? 'starting' : 'off',
  joinUrl: '',
  qrSvg: '',
  lanUrls: [],
};

/** The laptop's addresses on the local network (Wi-Fi first). */
function lanAddresses() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      const ipv4 = a.family === 'IPv4' || a.family === 4;
      if (!ipv4 || a.internal || a.address.startsWith('169.254.')) continue;
      found.push({ name, address: a.address });
    }
  }
  // On a Mac, Wi-Fi/Ethernet are called en0, en1...; list them first.
  found.sort((a, b) => Number(!/^en/.test(a.name)) - Number(!/^en/.test(b.name)));
  return found.map((f) => f.address);
}

/** Which address goes in the QR code: pasted > tunnel > local network. */
function publicBaseUrl(lanBases) {
  return game.publicUrlOverride || net.tunnelUrl || lanBases[0] || `http://localhost:${config.port}`;
}

function netView() {
  return {
    joinUrl: net.joinUrl,
    qrSvg: net.qrSvg,
    lanUrls: net.lanUrls,
    tunnelUrl: net.tunnelUrl,
    tunnelStatus: net.tunnelStatus,
    override: game.publicUrlOverride,
    source: game.publicUrlOverride ? 'pasted' : net.tunnelUrl ? 'tunnel' : 'local network',
  };
}

let lastNetJson = '';
let netVersion = 0;
async function updateNet() {
  const version = ++netVersion;
  const lanBases = lanAddresses().map((ip) => `http://${ip}:${config.port}`);
  const joinUrl = publicBaseUrl(lanBases) + '/play';
  net.lanUrls = lanBases.map((b) => b + '/play');
  if (joinUrl !== net.joinUrl) {
    let svg = '';
    try {
      svg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    } catch (err) {
      console.error('Could not make the QR code:', err.message);
    }
    if (version !== netVersion) return; // a newer update started meanwhile
    net.joinUrl = joinUrl;
    net.qrSvg = svg;
  }
  const json = JSON.stringify(netView());
  if (json !== lastNetJson) {
    lastNetJson = json;
    io.emit('net', netView());
  }
}
setInterval(updateNet, 30000); // notices a Wi-Fi change

const tunnel = new Tunnel({
  port: config.port,
  command: process.env.CLOUDFLARED || 'cloudflared',
  onUrl: (url) => {
    net.tunnelUrl = url;
    if (url) {
      console.log(`\n   🌍 Internet address:  ${url}`);
      console.log(`      Players join at:   ${url}/play`);
      console.log(`      Host from phone:   ${url}/host\n`);
    }
    updateNet();
  },
  onStatus: (status) => {
    net.tunnelStatus = status;
    if (status === 'connected') console.log('   ✅ Tunnel connected: phones can join from any network now.\n');
    updateNet();
  },
});

/* ==========================================================================
 * 5. Live connections (Socket.IO)
 * ========================================================================== */

// Wrong-PIN protection: 5 wrong tries from the same address = 60 s pause.
const failedLogins = new Map(); // ip -> { count, blockedUntil }
const MAX_PIN_TRIES = 5;
const PIN_BLOCK_MS = 60000;

function pinMatches(pin) {
  const a = crypto.createHash('sha256').update(String(pin || '')).digest();
  const b = crypto.createHash('sha256').update(config.hostPin).digest();
  return crypto.timingSafeEqual(a, b);
}

/** Connect a phone to its team. */
function bindTeam(socket, team) {
  if (socket.data.teamId === team.id) return;
  if (socket.data.teamId) {
    socket.leave('team:' + socket.data.teamId);
    game.setConnected(socket.data.teamId, -1);
  }
  socket.data.teamId = team.id;
  socket.join('team:' + team.id);
  game.setConnected(team.id, +1);
  socket.emit('player:welcome', { teamId: team.id, token: team.token, name: team.name });
  socket.emit('state', { ...game.publicView(), you: game.youView(team.id) });
}

/** Tell a removed team's phones to go back to the join screen. */
function kickTeam(teamId) {
  for (const socket of io.of('/').sockets.values()) {
    if (socket.data.teamId !== teamId) continue;
    socket.data.teamId = null;
    socket.leave('team:' + teamId);
    socket.emit('player:removed');
  }
}

/** Buzz for a team and tell its phone(s) the result (too early, etc.). */
function doBuzz(teamId, source) {
  const result = game.buzz(teamId, source);
  io.to('team:' + teamId).emit('player:buzzResult', result);
}

/** Everything the host page can ask for. */
const hostActions = {
  start: () => game.startGame(),
  showLobby: () => game.showLobby(),
  pick: (a) => game.pick(Number(a.c), Number(a.r)),
  openBuzzers: () => game.openBuzzers(),
  correct: () => game.correct(),
  wrong: () => game.wrong(),
  reveal: () => game.reveal(),
  backToBoard: () => game.backToBoard(),
  cancelQuestion: () => game.cancelQuestion(),
  chooseTeam: (a) => game.chooseTeam(a.teamId, a.wager),
  adjustScore: (a) => game.adjustScore(a.teamId, a.delta),
  addTeam: (a) => {
    game.addTeam(a.name);
  },
  removeTeam: (a) => {
    game.team(a.teamId); // throws if it doesn't exist
    kickTeam(a.teamId);
    game.removeTeam(a.teamId);
  },
  reset: (a) => {
    const removed = game.reset(!!a.removeTeams);
    removed.forEach(kickTeam);
  },
  setPublicUrl: (a) => {
    game.setPublicUrl(a.url);
    updateNet();
  },
  setTimer: (a) => game.setTimerEnabled(a.enabled),
  setMusic: (a) => game.setMusicEnabled(a.enabled),
  reloadQuestions: () => {
    let fresh;
    try {
      fresh = loadQuestions(config.questionsFile);
    } catch (err) {
      throw new GameError(err.message);
    }
    const boardChanged = game.reloadQuestions(fresh);
    console.log(`🔄 Questions reloaded from ${config.questionsFile}${boardChanged ? ' (new board)' : ' (no changes)'}.`);
    return { boardChanged, files: listQuestionFiles() };
  },
  listQuestionFiles: () => listQuestionFiles(),
  switchQuestions: (a) => {
    const file = String(a.file || '');
    if (!listQuestionFiles().some((f) => f.file === file)) {
      throw new GameError(`"${file}" is not a questions file in the game folder.`);
    }
    let fresh;
    try {
      fresh = loadQuestions(file);
    } catch (err) {
      throw new GameError(err.message);
    }
    game.reloadQuestions(fresh); // refuses while a question or the Final Round is open
    if (a.resetScores) game.reset(false);
    config.questionsFile = file;
    let saved = true;
    try {
      saveQuestionsFileSetting(file);
    } catch (err) {
      saved = false;
      console.error(`⚠️  Could not save "questionsFile" in config.json (${err.message}). A restart will use the old file.`);
    }
    console.log(`🔄 Switched questions to ${file} ("${fresh.title}")${a.resetScores ? ', scores set to 0' : ''}.`);
    return { file, title: fresh.title, saved, files: listQuestionFiles() };
  },
  finalStart: () => game.finalStart(),
  finalShowQuestion: () => game.finalShowQuestion(),
  finalLock: () => game.finalLock(false),
  finalRevealNext: () => game.finalRevealNext(),
  finalJudge: (a) => game.finalJudge(a.teamId, !!a.correct),
  finalFinish: () => game.finalFinish(),
  finalExit: () => game.finalExit(),
};

/**
 * Wrap a socket handler so a mistake never crashes the server.
 * Errors from the game (GameError) are sent back to the page as a message.
 */
function handler(fn) {
  return (data, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const result = fn(data || {});
      reply({ ok: true, result });
    } catch (err) {
      if (!(err instanceof GameError)) console.error('Unexpected error:', err);
      reply({ ok: false, error: err.message || 'Something went wrong.' });
    }
  };
}

io.on('connection', (socket) => {
  const auth = socket.handshake.auth || {};
  const headers = socket.handshake.headers;
  const role = ['screen', 'player', 'host'].includes(auth.role) ? auth.role : 'player';
  socket.data.role = role;
  socket.data.local = isLocal(headers, socket.handshake.address);
  socket.data.ip = headers['cf-connecting-ip'] || socket.handshake.address;

  socket.emit('net', netView());

  // ---- TV ----------------------------------------------------------------
  if (role === 'screen') {
    socket.join('screens');
    // Keyboard buzzers only work on the laptop itself (not through the tunnel).
    socket.emit('screen:hello', { keyboardBuzzers: socket.data.local });
    socket.emit('state', game.publicView());
  }

  socket.on('screen:keyBuzz', (data) => {
    if (socket.data.role !== 'screen' || !socket.data.local) return;
    const index = data && data.key === '0' ? 9 : Number(data && data.key) - 1;
    const teamId = game.state.teamOrder[index];
    if (teamId) doBuzz(teamId, 'keyboard');
  });

  // ---- Phones --------------------------------------------------------------
  if (role === 'player') {
    socket.join('players');
    // The phone remembers its team id + secret token, and sends them every
    // time it (re)connects. That is how a team keeps its identity and score.
    const team = auth.teamId ? game.checkToken(auth.teamId, auth.token) : null;
    if (team) {
      bindTeam(socket, team);
    } else {
      if (auth.teamId) socket.emit('player:unknown'); // e.g. the team was removed
      socket.emit('state', { ...game.publicView(), you: null });
    }
  }

  socket.on('player:join', handler((data) => {
    if (socket.data.role !== 'player') throw new GameError('Only phones can join.');
    const team = game.joinTeam(data.name);
    bindTeam(socket, team);
    return { teamId: team.id, token: team.token, name: team.name };
  }));

  socket.on('player:buzz', () => {
    try {
      if (socket.data.teamId) doBuzz(socket.data.teamId, 'phone');
    } catch (err) {
      console.error('Buzz error:', err);
    }
  });

  socket.on('player:finalWager', handler((data) => {
    if (!socket.data.teamId) throw new GameError('Join a team first.');
    game.finalSetWager(socket.data.teamId, data.wager);
  }));

  socket.on('player:finalAnswer', handler((data) => {
    if (!socket.data.teamId) throw new GameError('Join a team first.');
    game.finalSetAnswer(socket.data.teamId, data.answer);
  }));

  // ---- Host ----------------------------------------------------------------
  socket.on('host:login', handler((data) => {
    const now = Date.now();
    const record = failedLogins.get(socket.data.ip) || { count: 0, blockedUntil: 0 };
    if (record.blockedUntil > now) {
      throw new GameError(`Too many wrong PINs. Try again in ${Math.ceil((record.blockedUntil - now) / 1000)} seconds.`);
    }
    if (!pinMatches(data.pin)) {
      record.count++;
      if (record.count >= MAX_PIN_TRIES) {
        record.count = 0;
        record.blockedUntil = now + PIN_BLOCK_MS;
      }
      failedLogins.set(socket.data.ip, record);
      throw new GameError('Wrong PIN.');
    }
    failedLogins.delete(socket.data.ip);
    socket.data.isHost = true;
    socket.join('hosts');
    socket.emit('state', game.hostView());
    socket.emit('net', netView());
  }));

  socket.on('host:action', (data, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    if (!socket.data.isHost) return reply({ ok: false, error: 'Please log in again.', needLogin: true });
    const action = hostActions[data && data.type];
    if (!action) return reply({ ok: false, error: 'Unknown action.' });
    handler(() => action(data))(data, reply);
  });

  // ---- Everyone ------------------------------------------------------------
  socket.on('disconnect', () => {
    if (socket.data.teamId) game.setConnected(socket.data.teamId, -1);
  });
});

/* ==========================================================================
 * 6. Start, keep awake, and stop cleanly
 * ========================================================================== */

let caffeinate = null;
/** On a Mac: stop the laptop (and the TV picture) from going to sleep while the game runs. */
function keepAwake() {
  if (process.platform !== 'darwin') return;
  try {
    caffeinate = spawn('caffeinate', ['-dims', '-w', String(process.pid)], { stdio: 'ignore' });
    caffeinate.on('error', () => { caffeinate = null; });
    caffeinate.unref();
  } catch (_) {
    caffeinate = null;
  }
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `\n❌ Port ${config.port} is already in use. Is the game already running in another Terminal window?\n` +
      `   Close it (Ctrl+C there), or change "port" in config.json.\n`
    );
    process.exit(1);
  }
  throw err;
});

// "npm stop" (stop.js) reads this file to find and stop the running game.
const PID_FILE = path.join(__dirname, 'game.pid');

server.listen(config.port, () => {
  try { fs.writeFileSync(PID_FILE, String(process.pid)); } catch (_) { /* ignore */ }
  const lan = lanAddresses().map((ip) => `http://${ip}:${config.port}/play`);
  console.log(`\n🎄  ${questions.title} is running!  (questions: ${config.questionsFile})\n`);
  console.log(`   TV (big screen):       http://localhost:${config.port}/screen`);
  console.log(`   Host panel:            http://localhost:${config.port}/host     PIN: ${config.hostPin}`);
  console.log(`   Players on same Wi-Fi: ${lan[0] || '(no network found)'}`);
  if (config.hostPin === DEFAULT_CONFIG.hostPin) {
    console.log(`\n   ⚠️  You are using the default host PIN (${DEFAULT_CONFIG.hostPin}). Change "hostPin" in config.json before the party!`);
  }
  if (useTunnel) {
    console.log('\n   ⏳ Starting the internet link (Cloudflare tunnel)...');
    tunnel.start();
  } else {
    console.log('\n   (Started without the Cloudflare tunnel: players must be on the same Wi-Fi.)');
  }
  console.log('\n   Press Ctrl+C to stop (or run "npm stop" in another Terminal). The game is saved automatically.\n');
  updateNet();
  keepAwake();
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('\n👋 Stopping: saving the game and closing the tunnel...');
  game.saveNow();
  setTimeout(() => process.exit(0), 5000).unref(); // never hang
  await tunnel.stop();
  io.close();
  console.log('   Done. Scores are saved in state.json.\n');
  process.exit(0);
}
process.on('SIGINT', shutdown); // Ctrl+C
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown); // Terminal window closed
process.on('exit', () => {
  game.saveNow();
  tunnel.killNow();
  // Remove game.pid, but only if it is ours (not from another copy of the game).
  try {
    if (fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(PID_FILE);
  } catch (_) { /* ignore */ }
  if (caffeinate) {
    try { caffeinate.kill(); } catch (_) { /* ignore */ }
  }
});

// At a party it is better to log a bug and keep going than to crash.
process.on('uncaughtException', (err) => {
  console.error('Unexpected error (the game keeps running):', err);
  game.saveNow();
});
