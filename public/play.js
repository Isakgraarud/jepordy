/*
 * play.js: the player's phone (buzzer).
 *
 * How a team keeps its identity: when you join, the server gives this phone
 * a team id and a secret token. They are stored in the browser (localStorage)
 * and sent automatically every time the phone (re)connects, so a sleeping
 * phone or a page refresh gets the same team and score back.
 */

const TEAM_KEY = 'quiz.team'; // { teamId, token, name }
const NAME_KEY = 'quiz.lastName';

const $ = (id) => document.getElementById(id);

let state = null; // latest state from the server (includes "you")
let penaltyEnd = 0; // when the "too early" lockout ends (local clock)
let penaltyTicker = null;
let lastBuzzerClass = null;
let finalTimerEnd = 0;
let answerFilledForStage = null;

// The auth function runs on every (re)connect, so the latest saved team is always sent.
const socket = io({
  auth: (cb) => {
    const team = store.get(TEAM_KEY) || {};
    cb({ role: 'player', teamId: team.teamId, token: team.token });
  },
});

/* ---------- Connection ---------- */

let offlineTimer = null;
socket.on('connect', () => {
  clearTimeout(offlineTimer);
  $('offline').classList.add('hidden');
});
socket.on('disconnect', () => {
  clearTimeout(offlineTimer);
  offlineTimer = setTimeout(() => {
    $('offline').textContent = 'Connection lost: reconnecting…';
    $('offline').classList.remove('hidden');
  }, 1000);
});

// When the phone wakes up or the tab comes back, reconnect straight away.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (!socket.connected) socket.connect();
    requestWakeLock();
  }
});
window.addEventListener('online', () => { if (!socket.connected) socket.connect(); });

socket.on('player:welcome', (team) => {
  store.set(TEAM_KEY, team);
  store.set(NAME_KEY, team.name);
  $('join-error').textContent = '';
  requestWakeLock();
});

socket.on('player:unknown', () => {
  store.remove(TEAM_KEY);
  $('join-error').textContent = 'Your team is no longer in the game. Please join again.';
});

socket.on('player:removed', () => {
  store.remove(TEAM_KEY);
  $('join-error').textContent = 'The host removed your team. You can join again.';
});

socket.on('state', (data) => {
  state = data;
  if (data.you && data.you.penaltyMs > 0) startPenalty(data.you.penaltyMs);
  render();
});

socket.on('player:buzzResult', (res) => {
  if (res.result === 'tooEarly' || res.result === 'penalty') {
    startPenalty(res.ms);
    vibrate(150);
  }
});

/* ---------- Join ---------- */

$('team-name').value = store.get(NAME_KEY) || '';

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('team-name').value.trim();
  if (!name) {
    $('join-error').textContent = 'Please type a team name.';
    return;
  }
  if (!socket.connected) {
    $('join-error').textContent = 'Not connected yet. Wait a moment and try again.';
    return;
  }
  $('join-btn').disabled = true;
  socket.emit('player:join', { name }, (res) => {
    $('join-btn').disabled = false;
    if (!res.ok) $('join-error').textContent = res.error;
    else $('team-name').blur();
  });
});

/* ---------- Buzzer ---------- */

function vibrate(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (_) { /* not supported (iPhone) */ }
}

function startPenalty(ms) {
  penaltyEnd = Math.max(penaltyEnd, Date.now() + ms);
  clearInterval(penaltyTicker);
  penaltyTicker = setInterval(() => {
    renderBuzzer();
    if (Date.now() >= penaltyEnd) clearInterval(penaltyTicker);
  }, 200);
  renderBuzzer();
}

/** Decide what the buzzer looks like right now. */
function buzzerModel() {
  const you = state.you;
  const c = state.current;
  const now = Date.now();

  if (penaltyEnd > now && c && state.phase === 'question') {
    return { cls: 'penalty', main: 'Too early!', sub: `Locked for ${Math.ceil((penaltyEnd - now) / 1000)} s`, canPress: false };
  }
  if (state.phase === 'lobby') {
    return { cls: 'idle', main: 'You’re in!', sub: 'Look at the big screen. The game starts soon.', canPress: false };
  }
  if (!c || state.phase !== 'question') {
    return { cls: 'idle', main: 'Get ready', sub: 'Waiting for the next question…', canPress: false };
  }
  if (c.isDailyDouble || c.isJackpot) {
    const title = c.isJackpot ? 'Jackpot' : 'Daily Double';
    const mine = c.chosenTeamId === you.id;
    if (c.stage === 'revealed') return { cls: 'idle', main: 'Answer on screen', sub: '', canPress: false };
    if (!c.chosenTeamId) return { cls: 'idle', main: `${title}!`, sub: 'No buzzers this time.', canPress: false };
    const stakes = c.isJackpot ? `You wagered ${formatScore(c.wager)} extra.` : 'Double points!';
    return mine
      ? { cls: 'first', main: `${title}!`, sub: `Your question. ${stakes} Answer out loud!`, canPress: false }
      : { cls: 'other', main: title, sub: `${c.chosenTeamName} is answering`, canPress: false };
  }
  switch (c.stage) {
    case 'reading':
      // Pressing now is allowed, but the server will lock you out for 2 seconds.
      return { cls: 'locked', main: 'Wait…', sub: 'Don’t press until it turns red!', canPress: true };
    case 'open':
      if (you.lockedOut) return { cls: 'out', main: 'Already answered', sub: 'Other teams can buzz now.', canPress: false };
      return { cls: 'open', main: 'BUZZ!', sub: '', canPress: true };
    case 'buzzed':
      if (c.buzzedTeamId === you.id) return { cls: 'first', main: 'You’re first!', sub: 'Answer now!', canPress: false };
      return {
        cls: 'other',
        main: `${c.buzzedTeamName} was first`,
        sub: you.lockedOut ? '' : 'Be ready in case they get it wrong.',
        canPress: false,
      };
    case 'revealed':
    default:
      return { cls: 'idle', main: 'Answer on screen', sub: '', canPress: false };
  }
}

function renderBuzzer() {
  if (!state || !state.you || state.phase === 'final') return;
  const m = buzzerModel();
  const btn = $('buzzer');
  btn.className = 'buzzer state-' + m.cls;
  $('buzzer-main').textContent = m.main;
  $('buzzer-sub').textContent = m.sub;
  if (m.cls === 'first' && lastBuzzerClass !== 'first') vibrate([250, 100, 250]);
  lastBuzzerClass = m.cls;
}

// pointerdown fires the moment the finger touches the screen (faster than "click").
$('buzzer').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  requestWakeLock();
  if (!state || !state.you) return;
  const m = buzzerModel();
  if (!m.canPress) return;
  // Never queue a buzz while offline: it would arrive late and be unfair.
  if (!socket.connected) return;
  socket.emit('player:buzz');
  const btn = $('buzzer');
  btn.classList.add('pressed');
  setTimeout(() => btn.classList.remove('pressed'), 120);
  vibrate(30);
});
$('buzzer').addEventListener('contextmenu', (e) => e.preventDefault());

/* ---------- Final Round ---------- */

$('final-wager').addEventListener('submit', (e) => {
  e.preventDefault();
  const wager = Number($('fw-input').value);
  if ($('fw-input').value === '' || !Number.isInteger(wager)) {
    setStatus('fw-status', 'Type a whole number.', true);
    return;
  }
  socket.emit('player:finalWager', { wager }, (res) => {
    if (res.ok) {
      setStatus('fw-status', `Wager locked in: ${formatScore(wager)} ✓`);
      $('fw-input').blur();
    } else {
      setStatus('fw-status', res.error, true);
    }
  });
});

let answerSaveTimer = null;
function sendAnswer(final) {
  clearTimeout(answerSaveTimer);
  socket.emit('player:finalAnswer', { answer: $('fa-input').value }, (res) => {
    if (res.ok) setStatus('fa-status', final ? 'Answer sent ✓ (you can still change it)' : 'Saved ✓');
    else setStatus('fa-status', res.error, true);
  });
}
$('fa-input').addEventListener('input', () => {
  setStatus('fa-status', 'Saving…');
  clearTimeout(answerSaveTimer);
  answerSaveTimer = setTimeout(() => sendAnswer(false), 400); // drafts are saved while typing
});
$('final-answer').addEventListener('submit', (e) => {
  e.preventDefault();
  sendAnswer(true);
  $('fa-input').blur();
});

function setStatus(id, text, bad = false) {
  const el = $(id);
  el.textContent = text;
  el.classList.toggle('bad', bad);
}

function renderFinal() {
  const f = state.final;
  const you = state.you;
  const mine = you.final || { wager: null, answer: '', maxWager: 0, judged: null };
  $('final-wager').classList.toggle('hidden', f.stage !== 'wager');
  $('final-answer').classList.toggle('hidden', f.stage !== 'question');
  $('final-wait').classList.toggle('hidden', f.stage !== 'reveal' && f.stage !== 'done');

  if (f.stage === 'wager') {
    $('fw-category').textContent = f.category;
    const input = $('fw-input');
    input.max = mine.maxWager;
    if (mine.maxWager <= 0) {
      $('fw-label').textContent = 'Your score is 0 or less, so your wager is 0. You can still answer!';
      input.value = 0;
      input.disabled = true;
      $('fw-btn').disabled = true;
    } else {
      $('fw-label').textContent = `Your wager (0 – ${formatScore(mine.maxWager)})`;
      input.disabled = false;
      $('fw-btn').disabled = false;
      if (document.activeElement !== input && mine.wager !== null) input.value = mine.wager;
      if (mine.wager !== null && !$('fw-status').classList.contains('bad')) {
        setStatus('fw-status', `Locked in: ${formatScore(mine.wager)} ✓ You can change it until the question appears.`);
      }
    }
  }

  if (f.stage === 'question') {
    $('fa-question').textContent = f.question;
    // Fill in the saved answer once (e.g. after a refresh), never while typing.
    if (answerFilledForStage !== 'question') {
      answerFilledForStage = 'question';
      $('fa-input').value = mine.answer || '';
    }
  } else {
    answerFilledForStage = null;
  }

  if (f.stage === 'reveal' || f.stage === 'done') {
    let text = 'Answers are locked. Watch the screen!';
    let sub = `Your answer: ${mine.answer && mine.answer.trim() ? mine.answer : '(none)'}`;
    if (mine.judged === true) { text = `✓ Correct! ${formatDelta(mine.wager)}`; }
    if (mine.judged === false) { text = `✗ Wrong. ${formatDelta(-mine.wager)}`; }
    if (f.stage === 'done') { text = 'Thanks for playing! 🎄'; sub = `Final score: ${formatScore(you.score)}`; }
    $('fwait-text').textContent = text;
    $('fwait-sub').textContent = sub;
  }

  // Countdown in the corner
  finalTimerEnd = state.timer && state.timer.kind === 'final' ? Date.now() + state.timer.remainingMs : 0;
  updateFinalTimer();
}

function updateFinalTimer() {
  const left = finalTimerEnd ? Math.max(0, finalTimerEnd - Date.now()) : 0;
  $('fa-timer').textContent = left > 0 ? `⏱ ${Math.ceil(left / 1000)} s` : '';
}
setInterval(updateFinalTimer, 250);

/* ---------- Main render ---------- */

function render() {
  if (!state) return;
  document.title = `${state.title}: Buzzer`;
  $('join-title').textContent = state.title;
  const you = state.you;
  $('view-join').classList.toggle('hidden', !!you);
  $('view-game').classList.toggle('hidden', !you);
  if (!you) return;

  $('my-name').textContent = you.name;
  $('my-score').textContent = formatScore(you.score);
  $('my-score').classList.toggle('neg', you.score < 0);

  const inFinal = state.phase === 'final' && !!state.final;
  $('buzzer').classList.toggle('hidden', inFinal);
  if (inFinal) {
    renderFinal();
  } else {
    ['final-wager', 'final-answer', 'final-wait'].forEach((id) => $(id).classList.add('hidden'));
    renderBuzzer();
  }
}

/* ---------- Keep the screen on (where supported) ---------- */

let wakeLock = null;
async function requestWakeLock() {
  try {
    if (!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (_) {
    wakeLock = null; // not allowed or not supported: no problem
  }
}

Snow.start($('snow'), { flakes: 40 });
