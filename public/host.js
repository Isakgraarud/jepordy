/*
 * host.js: the host control panel.
 *
 * Every button sends a "host:action" to the server. The server checks that
 * the action is allowed right now, changes the game, and sends the new state
 * to everyone (this page included). If an action isn't allowed, the server
 * replies with a message, which is shown at the bottom of the screen.
 *
 * The PIN is remembered on this device so you only type it once.
 */

const PIN_KEY = 'quiz.hostPin';
const $ = (id) => document.getElementById(id);

let state = null; // host view of the game (includes answers!)
let net = null; // addresses and tunnel status
let questionFiles = []; // questions files in the game folder (for the "Switch questions" list)
let loggedIn = false;
let timerEnd = 0; // local time when the countdown ends (0 = no countdown)

const socket = io({ auth: { role: 'host' } });

/* ---------- Connection and login ---------- */

let offlineTimer = null;
socket.on('connect', () => {
  clearTimeout(offlineTimer);
  $('offline').classList.add('hidden');
  const pin = store.get(PIN_KEY);
  if (pin) login(pin);
  else showLogin();
});

socket.on('disconnect', () => {
  loggedIn = false; // the server forgets the login when the connection drops; we log in again on reconnect
  clearTimeout(offlineTimer);
  offlineTimer = setTimeout(() => {
    $('offline').textContent = 'Connection lost: reconnecting…';
    $('offline').classList.remove('hidden');
  }, 1000);
});

function showLogin() {
  $('view-login').classList.remove('hidden');
  $('view-panel').classList.add('hidden');
  setTimeout(() => $('pin').focus(), 50);
}

function showPanel() {
  $('view-login').classList.add('hidden');
  $('view-panel').classList.remove('hidden');
}

function login(pin) {
  socket.emit('host:login', { pin }, (res) => {
    if (res.ok) {
      loggedIn = true;
      store.set(PIN_KEY, pin);
      $('login-error').textContent = '';
      showPanel();
      render();
      refreshQuestionFiles();
    } else {
      if (res.error === 'Wrong PIN.') store.remove(PIN_KEY);
      $('login-error').textContent = res.error;
      showLogin();
    }
  });
}

$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  login($('pin').value.trim());
});

$('logout').addEventListener('click', () => {
  store.remove(PIN_KEY);
  location.reload();
});

socket.on('state', (data) => {
  state = data;
  timerEnd = data.timer ? Date.now() + data.timer.remainingMs : 0;
  if (loggedIn) render();
});

socket.on('net', (data) => {
  net = data;
  renderNet();
});

// A small vibration on the host's phone when someone buzzes.
socket.on('fx', (fx) => {
  if (fx.type === 'buzz') {
    try { if (navigator.vibrate) navigator.vibrate(80); } catch (_) { /* ignore */ }
  }
});

/* ---------- Sending actions ---------- */

function send(type, data = {}) {
  return new Promise((resolve) => {
    if (!socket.connected) {
      toast('Not connected to the server.', true);
      resolve(null);
      return;
    }
    socket.emit('host:action', { type, ...data }, (res) => {
      if (!res.ok) {
        toast(res.error, true);
        if (res.needLogin) {
          loggedIn = false;
          const pin = store.get(PIN_KEY);
          if (pin) login(pin); else showLogin();
        }
      }
      resolve(res);
    });
  });
}

/** Score step: the typed value, or the open question's value, or 100. */
function getStep() {
  const typed = Number($('step').value);
  if (Number.isInteger(typed) && typed > 0) return typed;
  if (state && state.current) return state.current.stake || state.current.value;
  return 100;
}

// One click handler for every button with data-action="...".
document.addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    copyText(copy.dataset.copy);
    return;
  }
  const btn = e.target.closest('[data-action]');
  if (!btn || btn.disabled) return;
  const action = btn.dataset.action;
  const d = btn.dataset;

  switch (action) {
    case 'pick':
      send('pick', { c: Number(d.c), r: Number(d.r) });
      break;

    case 'adjust':
      send('adjustScore', { teamId: d.team, delta: getStep() * Number(d.sign) });
      break;

    case 'removeTeam': {
      const answer = await confirmDialog({
        title: `Remove "${d.name}"?`,
        text: 'The team and its score will be deleted. Their phone goes back to the join screen.',
        ok: 'Remove team',
      });
      if (answer.ok) send('removeTeam', { teamId: d.team });
      break;
    }

    case 'reset': {
      const answer = await confirmDialog({
        title: 'Reset the game?',
        text: 'All scores go back to 0 and every question becomes available again. The Daily Doubles and Jackpots move to new squares.',
        ok: 'Reset game',
        checkbox: 'Also remove all teams (phones must join again)',
      });
      if (answer.ok) {
        const res = await send('reset', { removeTeams: answer.checked });
        if (res && res.ok) toast('The game was reset.');
      }
      break;
    }

    case 'reloadQuestions': {
      const res = await send('reloadQuestions');
      if (res && res.ok) {
        questionFiles = res.result.files || questionFiles;
        renderQuestionFiles();
        toast(res.result && res.result.boardChanged
          ? 'Questions reloaded: the board was updated (used squares reset).'
          : 'Questions reloaded: no changes found.');
      }
      break;
    }

    case 'chooseTeam': {
      // Daily Double: just the team. Jackpot: the team and its wager.
      const wagerInput = $('jp-wager');
      let wager = null;
      if (wagerInput) {
        const wagerText = wagerInput.value.trim();
        if (wagerText === '') {
          toast('Type the wager first.', true);
          return;
        }
        wager = Number(wagerText);
      }
      send('chooseTeam', { teamId: $('special-team').value, wager });
      break;
    }

    case 'finalStart': {
      const left = state.board.categories.reduce((n, cat) => n + cat.cells.filter((c) => !c.used).length, 0);
      const answer = await confirmDialog({
        title: 'Start the Final Round?',
        text: left > 0
          ? `There are still ${left} unplayed question(s) on the board. They will be skipped.`
          : 'Each team will be asked for a wager on their phone.',
        ok: 'Start Final Round',
        danger: false,
      });
      if (answer.ok) send('finalStart');
      break;
    }

    case 'finalShowQuestion': {
      const missing = state.final.entries.filter((en) => !en.hasWager).map((en) => en.name);
      if (missing.length) {
        const answer = await confirmDialog({
          title: 'Some wagers are missing',
          text: `${missing.join(', ')} ha${missing.length === 1 ? 's' : 've'} not placed a wager. Missing wagers count as 0.`,
          ok: 'Show question anyway',
          danger: false,
        });
        if (!answer.ok) return;
      }
      send('finalShowQuestion');
      break;
    }

    case 'finalJudge':
      send('finalJudge', { teamId: d.team, correct: d.correct === '1' });
      break;

    case 'finalExit': {
      const answer = await confirmDialog({
        title: 'Leave the Final Round?',
        text: 'You go back to the board. Scores are kept.',
        ok: 'Leave',
      });
      if (answer.ok) send('finalExit');
      break;
    }

    default:
      // Simple actions: start, showLobby, openBuzzers, correct, wrong, reveal,
      // backToBoard, cancelQuestion, finalLock, finalRevealNext, finalFinish
      send(action);
  }
});

$('add-team-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('add-team-name').value.trim();
  if (!name) return;
  const res = await send('addTeam', { name });
  if (res && res.ok) $('add-team-name').value = '';
});

$('url-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('url-input').value.trim();
  if (!url) return;
  const res = await send('setPublicUrl', { url });
  if (res && res.ok) {
    $('url-input').value = '';
    toast('The QR code on the TV now uses the pasted address.');
  }
});

$('url-clear').addEventListener('click', async () => {
  const res = await send('setPublicUrl', { url: '' });
  if (res && res.ok) toast('Using the detected address again.');
});

$('qfile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = $('qfile-select').value;
  if (!file || !state) return;
  if (file === state.questionsFile) {
    toast(`${file} is already in use. Edited it? Tap "Reload questions file".`);
    return;
  }
  const info = questionFiles.find((f) => f.file === file);
  if (info && !info.ok) {
    toast(info.error, true);
    return;
  }
  const answer = await confirmDialog({
    title: `Switch to ${file}?`,
    text: `The board gets the questions from ${file}${info ? ` ("${info.title}")` : ''}. Every square becomes available again and the Daily Doubles and Jackpots move. Teams and scores are kept.`,
    ok: 'Switch questions',
    danger: false,
    checkbox: 'Also set all scores to 0',
  });
  if (!answer.ok) {
    renderQuestionFiles(true); // put the list back on the file in use
    return;
  }
  const res = await send('switchQuestions', { file, resetScores: answer.checked });
  if (res && res.ok) {
    questionFiles = res.result.files;
    if (res.result.saved) toast(`Now playing "${res.result.title}" (${file}).`);
    else toast(`Now playing "${res.result.title}", but config.json could not be updated, so a restart goes back to the old file.`, true);
  }
  renderQuestionFiles(true);
});

async function refreshQuestionFiles() {
  const res = await send('listQuestionFiles');
  if (res && res.ok) {
    questionFiles = res.result;
    renderQuestionFiles();
  }
}

$('timer-toggle').addEventListener('change', (e) => send('setTimer', { enabled: e.target.checked }));
$('music-toggle').addEventListener('change', (e) => send('setMusic', { enabled: e.target.checked }));
$('step').addEventListener('input', () => { if (state) renderTeams(); });

/* ---------- Rendering ---------- */

/**
 * Replace the HTML inside an element, but keep what the host was typing in
 * any input with an id (so live updates never wipe a half-typed wager).
 */
function renderInto(el, html) {
  if (el.dataset.html === html) return; // nothing changed
  const saved = [];
  el.querySelectorAll('input[id], select[id], textarea[id]').forEach((input) => {
    saved.push({ id: input.id, value: input.value, focused: document.activeElement === input });
  });
  el.innerHTML = html;
  el.dataset.html = html;
  for (const s of saved) {
    const input = el.querySelector('#' + s.id);
    if (!input) continue;
    if (input.tagName === 'SELECT' && ![...input.options].some((o) => o.value === s.value)) continue;
    input.value = s.value;
    if (s.focused) input.focus();
  }
}

function render() {
  if (!state) return;
  document.title = `${state.title}: Host`;
  $('h-title').textContent = state.title;
  const online = state.teams.filter((t) => t.connected).length;
  $('h-summary').textContent = `${state.teams.length} team(s), ${online} online`;
  renderNow();
  renderBoard();
  renderTeams();
  renderSettings();
  renderNet();
}

function answerBox(text) {
  return `<div class="now-answer"><small>Answer (only you can see this)</small>${esc(text)}</div>`;
}

function renderNow() {
  const s = state;
  const c = s.current;
  let html = '';

  if (s.phase === 'final' && s.final) {
    html = finalHtml(s.final);
  } else if (c) {
    const kind = c.isDailyDouble ? `⭐ Daily Double · ${formatScore(c.value)} × 2` : c.isJackpot ? `💰 Jackpot · ${formatScore(c.value)} + wager` : formatScore(c.value);
    const head = `<div class="now-head"><span>${esc(c.category)}</span><span>${kind}</span></div>`;
    const question = `<div class="now-question">${esc(c.question)}</div>`;
    const out = c.lockedOutNames.length ? `<div class="now-note">Already tried: ${c.lockedOutNames.map(esc).join(', ')}</div>` : '';
    const timer = '<span id="h-timer" class="h-timer"></span>';

    switch (c.stage) {
      case 'reading':
        html = `${head}${question}${answerBox(c.answer)}
          <div class="now-status">Read the question out loud, then open the buzzers.</div>
          <div class="btn-row">
            <button class="btn btn-red btn-big" data-action="openBuzzers">🔔 Open buzzers</button>
          </div>
          <div class="btn-row">
            <button class="btn" data-action="reveal">Nobody knows: show answer</button>
            <button class="btn btn-ghost" data-action="cancelQuestion">Cancel (mis-click)</button>
          </div>`;
        break;
      case 'open':
        html = `${head}${question}${answerBox(c.answer)}
          <div class="now-status open">${c.allLockedOut ? 'Every team has tried. Show the answer.' : 'Buzzers are OPEN: waiting for a buzz…'}</div>${out}
          <div class="btn-row">
            <button class="btn ${c.allLockedOut ? 'btn-gold' : ''} btn-big" data-action="reveal">Nobody knows: show answer</button>
          </div>`;
        break;
      case 'buzzed':
        html = `${head}<div class="now-buzzed">🔔 ${esc(c.buzzedTeamName)} ${timer}${c.timeUp ? ' · time’s up!' : ''}</div>
          ${question}${answerBox(c.answer)}
          <div class="btn-row">
            <button class="btn btn-green btn-big" data-action="correct">✓ Correct ${formatDelta(c.value)}</button>
            <button class="btn btn-red btn-big" data-action="wrong">✗ Wrong ${formatDelta(-c.value)}</button>
          </div>
          <div class="now-note">Wrong = points are subtracted and the buzzers reopen for the other teams.</div>${out}
          <div class="btn-row"><button class="btn btn-ghost" data-action="reveal">Show answer (no points)</button></div>`;
        break;
      case 'chooseTeam': {
        const options = s.teams.map((t) => `<option value="${t.id}" ${t.id === s.suggestedTeamId ? 'selected' : ''}>${esc(t.name)} (score ${formatScore(t.score)})</option>`).join('');
        const seconds = s.timerEnabled && s.answerSeconds > 0 ? `They get ${s.answerSeconds} s once the question is on the TV.` : 'The countdown is off (see Settings).';
        const intro = c.isJackpot
          ? `<div class="now-title">💰 Jackpot!</div>
            <div class="now-note">The TV shows the Jackpot splash. Choose the team that picked it and ask how much they wager on top of the ${formatScore(c.value)} (0 to ${formatScore(s.jackpotMaxWager)}). Correct = +(${formatScore(c.value)} + wager), wrong = −(${formatScore(c.value)} + wager). No buzzers. ${seconds}</div>`
          : `<div class="now-title">⭐ Daily Double!</div>
            <div class="now-note">The TV shows the Daily Double splash. Choose the team that picked it. No buzzers, double points: ✓ ${formatDelta(c.stake)} / ✗ ${formatDelta(-c.stake)}. ${seconds}</div>`;
        const wagerInput = c.isJackpot
          ? `<input id="jp-wager" type="number" inputmode="numeric" min="0" max="${s.jackpotMaxWager}" placeholder="Wager (0–${s.jackpotMaxWager})">`
          : '';
        html = `${head}${intro}
          ${s.teams.length ? `
          <div class="form-row">
            <select id="special-team">${options}</select>
            ${wagerInput}
          </div>
          <div class="btn-row"><button class="btn btn-gold btn-big" data-action="chooseTeam">Show question on TV</button></div>` : '<div class="now-note">No teams yet. Add a team first.</div>'}
          ${question}${answerBox(c.answer)}
          <div class="btn-row"><button class="btn btn-ghost" data-action="cancelQuestion">Cancel (mis-click)</button></div>`;
        break;
      }
      case 'teamQuestion': {
        const who = c.isJackpot
          ? `💰 ${esc(c.chosenTeamName)} wagered ${formatScore(c.wager)}`
          : `⭐ ${esc(c.chosenTeamName)} · double points`;
        html = `${head}<div class="now-buzzed">${who} ${timer}${c.timeUp ? ' · time’s up!' : ''}</div>
          ${question}${answerBox(c.answer)}
          <div class="btn-row">
            <button class="btn btn-green btn-big" data-action="correct">✓ Correct ${formatDelta(c.stake)}</button>
            <button class="btn btn-red btn-big" data-action="wrong">✗ Wrong ${formatDelta(-c.stake)}</button>
          </div>
          <div class="btn-row"><button class="btn btn-ghost" data-action="reveal">Show answer (no points)</button></div>`;
        break;
      }
      case 'revealed': {
        const results = c.results.length
          ? c.results.map((r) => `${r.delta > 0 ? '✓' : '✗'} ${esc(r.name)} ${formatDelta(r.delta)}`).join(' · ')
          : 'Nobody got it.';
        html = `${head}${question}${answerBox(c.answer)}
          <div class="now-status">The answer is on the TV. ${results}</div>
          <div class="btn-row"><button class="btn btn-gold btn-big" data-action="backToBoard">Back to board</button></div>`;
        break;
      }
    }
  } else if (s.phase === 'lobby') {
    html = `<div class="now-head"><span>Join screen</span><span>${s.teams.length} team(s)</span></div>
      <div class="now-title">The TV shows the QR code</div>
      <div class="now-note">Wait until every team has joined, then start. The QR code is hidden once the game starts. For late teams, tap "Show join screen on TV" on the board.</div>
      <div class="btn-row"><button class="btn btn-gold btn-big" data-action="start">Start game: show the board</button></div>`;
  } else {
    const left = s.board.categories.reduce((n, cat) => n + cat.cells.filter((cell) => !cell.used).length, 0);
    html = `<div class="now-head"><span>Board</span><span>${left} question(s) left</span></div>
      <div class="now-title">${left > 0 ? 'Pick a question on the board below' : 'The board is finished!'}</div>
      <div class="btn-row">
        ${s.hasFinal ? `<button class="btn ${left === 0 ? 'btn-gold btn-big' : ''}" data-action="finalStart">⭐ Start Final Round</button>` : ''}
        <button class="btn btn-ghost" data-action="showLobby">Show join screen on TV</button>
      </div>`;
  }
  renderInto($('now'), html);
}

function finalHtml(f) {
  const head = `<div class="now-head"><span>⭐ Final Round</span><span>${esc(f.category)}</span></div>`;
  const exit = '<div class="btn-row"><button class="btn btn-ghost btn-small" data-action="finalExit">Exit Final Round</button></div>';
  const question = `<div class="now-question">${esc(f.question)}</div>`;

  if (f.stage === 'wager') {
    const rows = f.entries.map((e) => `
      <div class="final-row"><div class="final-row-head"><span>${esc(e.name)}</span>
      ${e.hasWager ? `<span class="tag good">wager ${formatScore(e.wager)}</span>` : '<span class="tag">waiting…</span>'}</div></div>`).join('');
    return `${head}<div class="now-title">Teams are placing wagers on their phones</div>
      <div class="final-list">${rows}</div>
      ${question}${answerBox(f.answer)}
      <div class="btn-row"><button class="btn btn-gold btn-big" data-action="finalShowQuestion">Show final question on TV</button></div>${exit}`;
  }

  if (f.stage === 'question') {
    const rows = f.entries.map((e) => `
      <div class="final-row"><div class="final-row-head"><span>${esc(e.name)}</span><span class="tag">wager ${formatScore(e.wager)}</span></div>
      <div class="final-row-answer">${e.answer && e.answer.trim() ? esc(e.answer) : '<span class="muted">(nothing yet)</span>'}</div></div>`).join('');
    return `${head}<div class="now-title">Teams are writing their answers <span id="h-timer" class="h-timer"></span></div>
      ${question}${answerBox(f.answer)}
      <div class="btn-row"><button class="btn btn-red btn-big" data-action="finalLock">Lock answers now</button></div>
      <div class="final-list">${rows}</div>${exit}`;
  }

  if (f.stage === 'reveal') {
    const current = f.entries.find((e) => e.teamId === f.revealTeamId);
    const canNext = !f.allRevealed && (!current || current.judged !== null);
    const allJudged = f.allRevealed && f.entries.every((e) => e.judged !== null);
    const rows = f.entries.map((e) => {
      const tag = e.judged === null ? (e.revealed ? '<span class="tag">on TV</span>' : '') : `<span class="tag ${e.judged ? 'good' : 'bad'}">${e.judged ? '✓' : '✗'} ${formatDelta(e.judged ? e.wager : -e.wager)}</span>`;
      const judge = e.revealed ? `
        <div class="btn-row">
          <button class="btn btn-green btn-small" data-action="finalJudge" data-team="${e.teamId}" data-correct="1">✓ Correct</button>
          <button class="btn btn-red btn-small" data-action="finalJudge" data-team="${e.teamId}" data-correct="0">✗ Wrong</button>
        </div>` : '';
      return `<div class="final-row ${e.teamId === f.revealTeamId ? 'current' : ''}">
        <div class="final-row-head"><span>${esc(e.name)} · ${formatScore(e.score)}</span><span>wager ${formatScore(e.wager)} ${tag}</span></div>
        <div class="final-row-answer">${e.answer && e.answer.trim() ? esc(e.answer) : '<span class="muted">(no answer)</span>'}</div>${judge}</div>`;
    }).join('');
    return `${head}<div class="now-title">Reveal the answers one by one (lowest score first)</div>
      ${answerBox(f.answer)}
      <div class="btn-row">
        ${allJudged
          ? '<button class="btn btn-gold btn-big" data-action="finalFinish">🏆 Show the winner</button>'
          : `<button class="btn btn-gold btn-big" data-action="finalRevealNext" ${canNext ? '' : 'disabled'}>Reveal next answer on TV →</button>`}
      </div>
      ${!canNext && !allJudged ? '<div class="now-note">Mark the answer on the TV as correct or wrong first.</div>' : ''}
      <div class="final-list">${rows}</div>
      ${!allJudged ? '<div class="btn-row"><button class="btn btn-ghost btn-small" data-action="finalFinish">Skip to the winner</button></div>' : ''}${exit}`;
  }

  // done
  return `${head}<div class="now-title">🏆 The winner is on the TV!</div>
    <div class="now-note">When you're done, go back to the board (scores are kept), or use Reset game in Settings for a new game.</div>
    <div class="btn-row"><button class="btn btn-gold btn-big" data-action="finalExit">Back to board</button></div>`;
}

function renderBoard() {
  const b = state.board;
  const el = $('h-board');
  el.style.setProperty('--cols', b.categories.length);
  const busy = !!state.current || !!state.final;
  let html = b.categories.map((cat) => `<div class="h-cat">${esc(cat.name)}</div>`).join('');
  for (let r = 0; r < b.rows; r++) {
    b.categories.forEach((cat, c) => {
      const cell = cat.cells[r];
      if (!cell) {
        html += '<div></div>';
        return;
      }
      const isCurrent = state.current && state.current.c === c && state.current.r === r;
      const key = `${c}-${r}`;
      const mark = state.dailyDoubles.includes(key) ? '<span class="dd">★</span>'
        : state.jackpots.includes(key) ? '<span class="dd jp">$</span>' : '';
      const cls = ['h-cell'];
      if (cell.used) cls.push('used');
      if (isCurrent) cls.push('current');
      html += `<button class="${cls.join(' ')}" data-action="pick" data-c="${c}" data-r="${r}" ${cell.used || busy ? 'disabled' : ''}>${cell.value}${cell.used ? '' : mark}</button>`;
    });
  }
  renderInto(el, html);
}

function renderTeams() {
  const step = getStep();
  const c = state.current;
  const html = state.teams.length
    ? state.teams.map((t) => {
      const buzzed = c && ((c.stage === 'buzzed' && c.buzzedTeamId === t.id) || c.chosenTeamId === t.id);
      return `<div class="team-row ${buzzed ? 'buzzed' : ''}">
        <div class="team-id"><span class="dot ${t.connected ? 'on' : ''}" title="${t.connected ? 'Phone connected' : 'No phone connected'}"></span>${t.key ? `<span class="key" title="Keyboard key on the TV laptop">${t.key}</span>` : ''}</div>
        <div class="team-name">${esc(t.name)}</div>
        <div class="team-score ${t.score < 0 ? 'neg' : ''}">${formatScore(t.score)}</div>
        <div class="team-actions">
          <button class="btn" data-action="adjust" data-team="${t.id}" data-sign="-1">−${step}</button>
          <button class="btn" data-action="adjust" data-team="${t.id}" data-sign="1">+${step}</button>
          <button class="btn btn-danger btn-remove" data-action="removeTeam" data-team="${t.id}" data-name="${esc(t.name)}" title="Remove team">✕</button>
        </div>
      </div>`;
    }).join('')
    : '<div class="empty-note">No teams yet. Players scan the QR code on the TV.</div>';
  renderInto($('h-teams'), html);
}

function renderSettings() {
  const toggle = $('timer-toggle');
  toggle.checked = !!state.timerEnabled;
  toggle.disabled = !(state.answerSeconds > 0);
  $('music-toggle').checked = state.musicEnabled !== false;
  $('timer-label').textContent = state.answerSeconds > 0
    ? `Countdown to answer, after a buzz or on a Daily Double / Jackpot (${state.answerSeconds} s)`
    : 'Countdown to answer (off: set "answerSeconds" in config.json)';
  $('h-questions-file').textContent = `Questions file: ${state.questionsFile}`;
  renderQuestionFiles();
}

/**
 * Fill the "Switch questions" list. Only rebuilt when the files or the file
 * in use change, so a live update never resets what the host just picked.
 */
let renderedFilesKey = '';
function renderQuestionFiles(force = false) {
  if (!state) return;
  const key = JSON.stringify([questionFiles, state.questionsFile]);
  if (key === renderedFilesKey && !force) return;
  renderedFilesKey = key;
  const list = questionFiles.some((f) => f.file === state.questionsFile)
    ? questionFiles
    : [{ file: state.questionsFile, ok: true, title: state.title, categories: state.board.categories.length }, ...questionFiles];
  $('qfile-select').innerHTML = list.map((f) => {
    const label = f.ok
      ? `${f.file}: “${f.title}”, ${f.categories} categories${f.file === state.questionsFile ? ' (in use)' : ''}`
      : `${f.file}: ⚠️ has errors`;
    return `<option value="${esc(f.file)}"${f.file === state.questionsFile ? ' selected' : ''}>${esc(label)}</option>`;
  }).join('');
}

const TUNNEL_STATUS = {
  off: ['Off (started with "npm run local")', 'warn'],
  starting: ['Starting…', 'warn'],
  url: ['Address received, connecting…', 'warn'],
  connected: ['Connected ✓', 'good'],
  restarting: ['Restarting… (the address will change)', 'warn'],
  missing: ['cloudflared is not installed (see README)', 'bad'],
  failed: ['Not working: see the Terminal and cloudflared.log', 'bad'],
};

function renderNet() {
  if (!net || !loggedIn) return;
  const [text, cls] = TUNNEL_STATUS[net.tunnelStatus] || [net.tunnelStatus, 'warn'];
  const base = net.joinUrl.replace(/\/play$/, '');
  const html = `
    <div class="net-row"><b>Players join at (QR code on the TV, using the ${esc(net.source)} address)</b>
      <a href="${esc(net.joinUrl)}" target="_blank" rel="noopener">${esc(net.joinUrl)}</a>
      <button class="btn copy-btn" data-copy="${esc(net.joinUrl)}">Copy</button></div>
    <div class="net-row"><b>Cloudflare tunnel</b><span class="net-status ${cls}">${esc(text)}</span>${net.tunnelUrl ? `<br>${esc(net.tunnelUrl)}` : ''}</div>
    <div class="net-row"><b>Same Wi-Fi as the laptop (backup)</b>${net.lanUrls.length ? net.lanUrls.map(esc).join('<br>') : 'No local network found'}</div>
    <div class="net-row"><b>This host panel from your phone</b>${esc(base)}/host</div>`;
  renderInto($('h-net'), html);
}

/* ---------- Countdown shown on the host page ---------- */

setInterval(() => {
  const el = $('h-timer');
  if (!el) return;
  const left = timerEnd ? Math.max(0, timerEnd - Date.now()) : 0;
  el.textContent = timerEnd ? `⏱ ${Math.ceil(left / 1000)} s` : '';
}, 200);

/* ---------- Dialog, toast, copy ---------- */

function confirmDialog({ title, text, ok = 'OK', danger = true, checkbox = null }) {
  return new Promise((resolve) => {
    $('modal-title').textContent = title;
    $('modal-text').textContent = text;
    $('modal-ok').textContent = ok;
    $('modal-ok').className = 'btn ' + (danger ? 'btn-danger' : 'btn-gold');
    $('modal-check-row').classList.toggle('hidden', !checkbox);
    $('modal-check').checked = false;
    $('modal-check-label').textContent = checkbox || '';
    $('modal').classList.remove('hidden');
    const done = (result) => {
      $('modal').classList.add('hidden');
      $('modal-ok').onclick = null;
      $('modal-cancel').onclick = null;
      resolve(result);
    };
    $('modal-ok').onclick = () => done({ ok: true, checked: $('modal-check').checked });
    $('modal-cancel').onclick = () => done({ ok: false, checked: false });
  });
}

let toastTimer = null;
function toast(text, bad = false) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('bad', bad);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), bad ? 6000 : 3500);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied!');
  } catch (_) {
    // The clipboard only works on https or localhost pages.
    toast('Could not copy here. Press and hold the address to copy it instead.', true);
  }
}
