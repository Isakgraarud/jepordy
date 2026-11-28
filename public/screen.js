/*
 * screen.js: the big screen on the TV.
 *
 * It only DISPLAYS the game. All decisions are made by the server, which
 * sends a fresh "state" every time something changes, plus "fx" messages
 * for sounds and animations.
 *
 * Fallback: if the network fails, teams can buzz with the number keys on
 * this laptop (1 = first team, 2 = second team, ... 0 = tenth team).
 */

const socket = io({ auth: { role: 'screen' } });

let state = null; // latest game state from the server
let net = null; // join URL, QR code, local address
let keyboardBuzzers = false; // true when this page runs on the laptop itself
let currentView = null;
let lastScores = {}; // to animate score changes
let lastQuestionText = null;

const $ = (id) => document.getElementById(id);

/* ---------- Connection ---------- */

socket.on('connect', () => $('offline').classList.add('hidden'));
socket.on('disconnect', () => {
  $('offline').textContent = 'Connection lost: reconnecting…';
  $('offline').classList.remove('hidden');
});
socket.on('screen:hello', (data) => {
  keyboardBuzzers = !!data.keyboardBuzzers;
  $('start-keys').textContent = keyboardBuzzers
    ? 'Keyboard buzzers are on: keys 1–9 and 0 buzz for team 1–10 (the small numbers on the scoreboard).'
    : 'Keyboard buzzers only work when this page is opened on the game laptop (http://localhost…).';
  if (state) renderScoreboard();
});
socket.on('net', (data) => {
  net = data;
  renderJoinInfo();
});
socket.on('state', (data) => {
  state = data;
  render();
});
socket.on('fx', onFx);

/* ---------- Start overlay (sound needs one click) ---------- */

function start() {
  Sounds.unlock();
  $('start').classList.add('hidden');
  if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  }
}
$('start').addEventListener('click', start);

/* ---------- Keyboard ---------- */

document.addEventListener('keydown', (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (!$('start').classList.contains('hidden')) {
    start();
    return;
  }
  if (e.key === 'f' || e.key === 'F') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
    return;
  }
  if (/^[0-9]$/.test(e.key) && keyboardBuzzers) {
    socket.emit('screen:keyBuzz', { key: e.key });
  }
});

/* ---------- Rendering ---------- */

function whichView() {
  if (state.phase === 'final' && state.final) return 'final';
  const c = state.current;
  if (state.phase === 'question' && c) return c.stage === 'chooseTeam' ? 'dd' : 'question';
  if (state.phase === 'lobby') return 'lobby';
  return 'board';
}

function render() {
  if (!state) return;
  document.title = `${state.title}: Big screen`;
  $('title').textContent = state.title;
  $('start-title').textContent = state.title;

  const view = whichView();
  if (view !== currentView) {
    document.querySelectorAll('.view').forEach((el) => el.classList.remove('active', 'enter'));
    const el = $('view-' + view);
    el.classList.add('active');
    void el.offsetWidth; // restart the entrance animation
    el.classList.add('enter');
    currentView = view;
    lastQuestionText = null;
  }

  if (view === 'lobby') renderLobby();
  if (view === 'board') renderBoard();
  if (view === 'question') renderQuestion();
  if (view === 'dd') renderDailyDouble();
  if (view === 'final') renderFinal();
  renderScoreboard();
  syncTimer();
  Sounds.music(teamsAreThinking());
}

/**
 * Think music plays while the teams are thinking: buzzers open, a Daily Double
 * or Jackpot countdown, or the Final Round answer time. It stops when someone
 * buzzes, the answer is marked or shown, or time runs out.
 */
function teamsAreThinking() {
  if (state.musicEnabled === false) return false;
  const f = state.final;
  if (state.phase === 'final' && f) return f.stage === 'question';
  const c = state.current;
  if (state.phase !== 'question' || !c || c.timeUp) return false;
  if (c.stage === 'open') return !c.allLockedOut;
  return c.stage === 'teamQuestion';
}

function renderJoinInfo() {
  if (!net) return;
  const shortUrl = net.joinUrl.replace(/^https?:\/\//, '');
  $('lobby-qr').innerHTML = net.qrSvg;
  $('lobby-url').textContent = shortUrl;
  const lan = net.lanUrls && net.lanUrls[0];
  $('lobby-lan').textContent = lan && !net.joinUrl.startsWith(lan.replace('/play', ''))
    ? `Same Wi-Fi as the laptop? You can also use ${lan.replace(/^https?:\/\//, '')}`
    : '';
}

function renderLobby() {
  const teams = state.teams;
  $('lobby-teams').innerHTML = teams.length
    ? teams.map((t) => `<span class="chip">${esc(t.name)}</span>`).join('')
    : '<span class="chip waiting">Waiting for teams…</span>';
}

function renderBoard() {
  const board = state.board;
  const el = $('board');
  el.style.setProperty('--cols', board.categories.length);
  el.style.setProperty('--rows', board.rows);
  let html = board.categories.map((cat) => `<div class="cat">${esc(cat.name)}</div>`).join('');
  for (let r = 0; r < board.rows; r++) {
    for (const cat of board.categories) {
      const cell = cat.cells[r];
      if (!cell) html += '<div class="cell empty"></div>';
      else if (cell.used) html += '<div class="cell used"></div>';
      else html += `<div class="cell">${cell.value}</div>`;
    }
  }
  el.innerHTML = html;
}

function renderQuestion() {
  const c = state.current;
  const view = $('view-question');
  view.classList.toggle('dd', c.isDailyDouble);
  view.classList.toggle('jackpot', c.isJackpot);
  $('q-category').textContent = c.category;
  $('q-value').textContent = c.isDailyDouble ? `Daily Double · ${formatScore(c.stake)}`
    : c.isJackpot ? `Jackpot · ${formatScore(c.stake)}` : formatScore(c.value);

  // Question text (shrinks to fit)
  const qEl = $('q-text');
  const text = c.question || '';
  if (text !== qEl.textContent) qEl.textContent = text;

  // Answer (only after it is revealed)
  const aEl = $('q-answer');
  if (c.answer) {
    aEl.innerHTML = `<small>Answer</small>${esc(c.answer)}`;
    aEl.classList.remove('hidden');
  } else {
    aEl.classList.add('hidden');
  }

  // Status line under the question
  let status = '';
  const outNames = c.lockedOutNames.length
    ? `<span class="status-out">✗ ${c.lockedOutNames.map(esc).join(', ')}</span>`
    : '';
  switch (c.stage) {
    case 'reading':
      status = '<span class="status-reading">Get ready… buzzers open soon</span>';
      break;
    case 'open':
      status = c.allLockedOut
        ? '<span class="status-reading">No teams left to buzz</span>'
        : '<span class="status-open">🔔 Buzzers open!</span>';
      status += outNames;
      break;
    case 'buzzed':
      status = `<span class="status-buzzed">🔔 ${esc(c.buzzedTeamName)}</span>`;
      if (c.timeUp) status += '<span class="status-timeup">Time’s up!</span>';
      status += outNames;
      break;
    case 'teamQuestion':
      status = c.isJackpot
        ? `<span class="status-dd jp">💰 ${esc(c.chosenTeamName)} wagered ${formatScore(c.wager)} extra</span>`
        : `<span class="status-dd">⭐ ${esc(c.chosenTeamName)} · double points!</span>`;
      if (c.timeUp) status += '<span class="status-timeup">Time’s up!</span>';
      break;
    case 'revealed':
      status = c.results.length
        ? c.results.map((r) => `<span class="result ${r.delta > 0 ? 'good' : 'bad'}">${r.delta > 0 ? '✓' : '✗'} ${esc(r.name)} ${formatDelta(r.delta)}</span>`).join('')
        : '<span class="result none">Nobody got it</span>';
      break;
  }
  $('q-status').innerHTML = status;

  // Fit the text after the layout has updated.
  const key = text + '|' + !!c.answer + '|' + c.stage;
  if (key !== lastQuestionText) {
    lastQuestionText = key;
    requestAnimationFrame(() => fitText(qEl, 10, 3));
  }
}

function renderDailyDouble() {
  const c = state.current;
  $('dd-splash').classList.toggle('jackpot', c.isJackpot);
  $('dd-title').textContent = c.isJackpot ? 'Jackpot' : 'Daily Double';
  $('dd-category').textContent = c.category;
  $('dd-info').textContent = c.isJackpot
    ? `Wager up to ${formatScore(c.maxWager)} on top of ${formatScore(c.value)}`
    : `Double points: ${formatScore(c.value)} × 2 = ${formatScore(c.stake)}`;
}

function renderFinal() {
  const f = state.final;
  const el = $('final');
  let html = '';
  if (f.stage === 'wager') {
    html = `
      <div class="final-title">⭐ Final Round ⭐</div>
      <div class="final-category">${esc(f.category)}</div>
      <p class="final-sub">Every team: place your wager on your phone</p>
      <div class="chips">${f.entries.map((e) => `<span class="chip ${e.hasWager ? 'done' : 'waiting'}">${e.hasWager ? '✓ ' : ''}${esc(e.name)}</span>`).join('')}</div>`;
  } else if (f.stage === 'question') {
    html = `
      <div class="final-title">${esc(f.category)}</div>
      <div class="final-qbox"><div id="final-q" class="final-q">${esc(f.question)}</div></div>
      <div class="chips">${f.entries.map((e) => `<span class="chip ${e.hasAnswer ? 'done' : 'waiting'}">${e.hasAnswer ? '✎ ' : ''}${esc(e.name)}</span>`).join('')}</div>`;
  } else if (f.stage === 'reveal') {
    const spot = f.entries.find((e) => e.teamId === f.revealTeamId);
    html = `<div class="final-title">Final Round · ${esc(f.category)}</div>`;
    if (spot) {
      let result = '';
      if (spot.judged !== null) {
        result = spot.judged
          ? `<div class="spot-result good">✓ Correct! ${formatDelta(spot.wager)} → ${formatScore(spot.score)}</div>`
          : `<div class="spot-result bad">✗ Wrong. ${formatDelta(-spot.wager)} → ${formatScore(spot.score)}</div>`;
      }
      const answer = (spot.answer || '').trim();
      html += `
        <div class="spotlight">
          <div class="spot-name">${esc(spot.name)}</div>
          <div class="spot-answer ${answer ? '' : 'blank'}">${answer ? esc(answer) : '(no answer)'}</div>
          ${result}
        </div>`;
    } else {
      html += `<div class="final-qbox"><div class="final-q">${esc(f.question)}</div></div><p class="final-sub">Answers are locked. Let's see what you wrote…</p>`;
    }
    if (f.answer) html += `<div class="final-correct">Correct answer: <b>${esc(f.answer)}</b></div>`;
  } else if (f.stage === 'done') {
    const ranked = state.teams.slice().sort((a, b) => b.score - a.score);
    const top = ranked.length ? ranked[0].score : 0;
    html = `
      <div class="final-title">🏆 Final standings 🏆</div>
      <div class="standings">
        ${ranked.map((t, i) => `
          <div class="standing ${t.score === top ? 'winner' : ''}" style="animation-delay:${(ranked.length - i) * 0.25}s">
            <span class="rank">${t.score === top ? '👑' : i + 1 + '.'}</span>
            <span>${esc(t.name)}</span>
            <span class="score">${formatScore(t.score)}</span>
          </div>`).join('')}
      </div>
      ${f.answer ? `<div class="final-correct">Final answer: <b>${esc(f.answer)}</b></div>` : ''}`;
  }
  if (el.dataset.html !== html) {
    el.innerHTML = html;
    el.dataset.html = html;
    const q = $('final-q');
    if (q) requestAnimationFrame(() => fitText(q, 9, 3));
  }
}

function renderScoreboard() {
  const sb = $('scoreboard');
  const teams = state.teams;
  sb.style.setProperty('--teams', Math.max(teams.length, 3));
  if (!teams.length) {
    sb.innerHTML = '<div class="sb-empty">No teams yet: scan the QR code to join!</div>';
    return;
  }
  const c = state.current;
  sb.innerHTML = teams.map((t) => {
    const cls = ['tile'];
    if (t.score < 0) cls.push('neg');
    if (!t.connected) cls.push('offline');
    if (c && ((c.stage === 'buzzed' && c.buzzedTeamId === t.id) || c.chosenTeamId === t.id)) cls.push('buzzed');
    if (c && c.lockedOut.includes(t.id)) cls.push('out');
    const before = lastScores[t.id];
    if (before !== undefined && before !== t.score) cls.push(t.score > before ? 'bump-up' : 'bump-down');
    const key = keyboardBuzzers && t.key ? `<span class="key">${t.key}</span>` : '';
    return `<div class="${cls.join(' ')}">${key}<span class="dot"></span><span class="name">${esc(t.name)}</span><span class="score">${formatScore(t.score)}</span></div>`;
  }).join('');
  lastScores = Object.fromEntries(teams.map((t) => [t.id, t.score]));
}

/* ---------- Timer ---------- */

let timerEnd = 0;
let timerTotal = 0;
let timerKind = null;
let lastTickSecond = null;

function syncTimer() {
  const t = state.timer;
  if (!t) {
    timerKind = null;
    $('timer').classList.add('hidden');
    return;
  }
  timerEnd = performance.now() + t.remainingMs;
  timerTotal = t.totalMs;
  timerKind = t.kind;
  $('timer').classList.remove('hidden');
}

function timerFrame() {
  if (timerKind) {
    const left = Math.max(0, timerEnd - performance.now());
    const seconds = Math.ceil(left / 1000);
    $('timer-bar').style.transform = `scaleX(${timerTotal ? left / timerTotal : 0})`;
    $('timer-num').textContent = seconds;
    const low = seconds <= (timerKind === 'final' ? 5 : 3);
    $('timer').classList.toggle('low', low && left > 0);
    if (low && left > 0 && seconds !== lastTickSecond) Sounds.tick();
    lastTickSecond = seconds;
    if (left <= 0) $('timer').classList.add('hidden');
  }
  requestAnimationFrame(timerFrame);
}
requestAnimationFrame(timerFrame);

/* ---------- Sounds and animations ---------- */

function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = text;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function flashBuzz(name) {
  const flash = $('buzz-flash');
  $('buzz-name').textContent = '🔔 ' + name;
  flash.classList.add('hidden');
  void flash.offsetWidth; // restart the animation
  flash.classList.remove('hidden');
  clearTimeout(flashBuzz.timer);
  flashBuzz.timer = setTimeout(() => flash.classList.add('hidden'), 1800);
}

function shakeQuestion() {
  const el = $('view-question');
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}

function onFx(fx) {
  switch (fx.type) {
    case 'buzz': Sounds.buzz(); flashBuzz(fx.name); break;
    case 'correct': Sounds.correct(); Snow.confetti(60); break;
    case 'wrong': Sounds.wrong(); shakeQuestion(); break;
    case 'timeUp': Sounds.timeUp(); break;
    case 'open': Sounds.open(); break;
    case 'pick': Sounds.pick(); break;
    case 'dailyDouble': Sounds.dailyDouble(); break;
    case 'jackpot': Sounds.jackpot(); Snow.confetti(80); break;
    case 'final': Sounds.dailyDouble(); break;
    case 'reveal':
    case 'finalQuestion':
    case 'finalLocked':
    case 'finalReveal': Sounds.reveal(); break;
    case 'join': Sounds.join(); toast(`🎄 ${fx.name} joined!`, 'good'); break;
    case 'tooEarly': Sounds.tooEarly(); toast(`⏱ ${fx.name} buzzed too early!`, 'bad'); break;
    case 'fanfare': Sounds.fanfare(); Snow.confetti(250); setTimeout(() => Snow.confetti(200), 1200); break;
    default: break;
  }
}

window.addEventListener('resize', () => {
  lastQuestionText = null;
  if (state) render();
});

Snow.start($('snow'), { flakes: 110, front: $('confetti') });
