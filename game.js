/*
 * game.js
 * -------
 * All the game rules live here. This file knows nothing about web pages or
 * phones; it just keeps track of the game and changes it when asked.
 *
 *   - The server (server.js) calls methods like pick(), buzz(), correct().
 *   - After every change the game calls onChange(), and the server sends the
 *     new state to the TV, the host and the phones.
 *   - For sounds and animations the game calls onFx("buzz", {...}) etc.
 *   - The state is saved to state.json so a restart doesn't lose scores.
 *
 * If the host tries something that isn't allowed right now (for example
 * "Correct" when nobody has buzzed), the method throws a GameError with a
 * friendly message, which the host page shows.
 */

const fs = require('fs');
const crypto = require('crypto');

/** An error whose message is safe to show to the host. */
class GameError extends Error {}
function fail(message) {
  throw new GameError(message);
}

const MAX_NAME_LENGTH = 24;
const MAX_TEAMS = 30; // protects against someone spamming "join" via the public URL
const MAX_FINAL_ANSWER_LENGTH = 200;

class Game {
  /**
   * @param {object} options
   * @param {object} options.questions  Result of loadQuestions()
   * @param {object} options.config     Settings from config.json
   * @param {string} options.stateFile  Where to save the game (state.json)
   * @param {Function} options.onChange Called after every change
   * @param {Function} options.onFx     Called for sounds/animations: (type, data)
   */
  constructor({ questions, config, stateFile, onChange, onFx, log }) {
    this.questions = questions;
    this.config = config;
    this.stateFile = stateFile;
    this.onChange = onChange || (() => {});
    this.onFx = onFx || (() => {});
    this.log = log || console.log;

    // --- Things that are NOT saved to disk (they only matter while running) ---
    this.connections = new Map(); // teamId -> number of connected phones
    this.penaltyUntil = new Map(); // teamId -> time when the early-buzz lockout ends
    this.timer = null; // { endsAt, totalMs, kind, handle }
    this.saveHandle = null;

    // --- Everything below is saved to state.json ---
    this.state = this.freshState();
    this.load();
  }

  /* ======================================================================
   * Saving and loading
   * ====================================================================== */

  /** A brand new, empty game. */
  freshState() {
    const specials = this.randomSpecials();
    return {
      phase: 'lobby', // lobby | board | question | final
      teams: {}, // id -> { id, name, score, token }
      teamOrder: [], // team ids in join order (key 1 = first team, ...)
      used: [], // squares that have been played, as "category-row" keys
      dailyDoubles: specials.dailyDoubles, // hidden squares worth double points
      jackpots: specials.jackpots, // hidden squares where the team wagers extra points
      current: null, // the open question (see pick())
      final: null, // the Final Round (see finalStart())
      lastCorrectTeamId: null,
      publicUrlOverride: '', // a join URL pasted on the host page
      timerEnabled: this.config.answerSeconds > 0,
      musicEnabled: true, // think music on the TV while teams think
      questionsFingerprint: this.questions.fingerprint,
    };
  }

  /** Load state.json if it exists. */
  load() {
    if (!this.stateFile || !fs.existsSync(this.stateFile)) return;
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch (err) {
      // Keep the broken file for inspection and start fresh.
      const backup = this.stateFile.replace(/\.json$/, '') + `.broken-${Date.now()}.json`;
      try { fs.renameSync(this.stateFile, backup); } catch (_) { /* ignore */ }
      this.log(`⚠️  Could not read the saved game (${err.message}). Starting a new game. The old file was kept as ${backup}`);
      return;
    }

    const s = Object.assign(this.freshState(), saved);
    s.teams = s.teams && typeof s.teams === 'object' ? s.teams : {};
    s.teamOrder = (Array.isArray(s.teamOrder) ? s.teamOrder : []).filter((id) => s.teams[id]);
    for (const id of Object.keys(s.teams)) {
      if (!s.teamOrder.includes(id)) s.teamOrder.push(id);
    }

    // Saves from before Jackpots existed: hide the Jackpots on squares that
    // are not played yet and are not Daily Doubles.
    if (!Array.isArray(saved.jackpots)) {
      s.jackpots = this.randomSquares(this.questions.jackpots || 0, [...s.dailyDoubles, ...s.used]);
    }
    // Saves from before the Daily Double change used other names for its steps.
    if (s.current) {
      const c = s.current;
      if (c.stage === 'ddWager') c.stage = 'chooseTeam';
      if (c.stage === 'ddQuestion') c.stage = 'teamQuestion';
      if (c.chosenTeamId === undefined) c.chosenTeamId = c.ddTeamId || null;
      if (c.isJackpot === undefined) c.isJackpot = false;
      delete c.ddTeamId;
    }

    if (s.questionsFingerprint !== this.questions.fingerprint) {
      // The questions file was edited since the last game. Keep the teams and
      // scores, but start with a fresh board.
      this.log('ℹ️  The questions file has changed since the last save: keeping teams and scores, resetting the board.');
      s.used = [];
      Object.assign(s, this.randomSpecials());
      s.current = null;
      s.final = null;
      if (s.phase === 'question' || s.phase === 'final') s.phase = 'board';
      s.questionsFingerprint = this.questions.fingerprint;
    }
    // Safety: drop a saved question that doesn't exist on the board.
    if (s.current && !this.square(s.current.c, s.current.r)) {
      s.current = null;
      if (s.phase === 'question') s.phase = 'board';
    }
    if (s.final && !this.questions.final) {
      s.final = null;
      if (s.phase === 'final') s.phase = 'board';
    }

    this.state = s;
    this.log(`💾 Loaded the saved game: ${s.teamOrder.length} team(s), ${s.used.length} question(s) played.`);
  }

  /** Save soon (many quick changes become one save). */
  saveSoon() {
    if (!this.stateFile) return;
    clearTimeout(this.saveHandle);
    this.saveHandle = setTimeout(() => this.saveNow(), 300);
  }

  /** Save right now. Writes to a temp file first so a crash can't leave a half-written file. */
  saveNow() {
    if (!this.stateFile) return;
    clearTimeout(this.saveHandle);
    try {
      const tmp = this.stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, this.stateFile);
    } catch (err) {
      this.log(`⚠️  Could not save the game: ${err.message}`);
    }
  }

  /** Call after every change: saves, then tells the server to update everyone. */
  changed() {
    this.saveSoon();
    this.onChange();
  }

  fx(type, data = {}) {
    this.onFx(type, data);
  }

  /* ======================================================================
   * Small helpers
   * ====================================================================== */

  square(c, r) {
    const cat = this.questions.categories[c];
    return cat ? cat.questions[r] || null : null;
  }

  /** New hidden Daily Double and Jackpot squares. They never share a square. */
  randomSpecials() {
    const dailyDoubles = this.randomSquares(this.questions.dailyDoubles || 0);
    const jackpots = this.randomSquares(this.questions.jackpots || 0, dailyDoubles);
    return { dailyDoubles, jackpots };
  }

  /**
   * Pick random squares, avoiding the cheapest row and spreading over categories.
   * @param {number} count     How many squares to pick.
   * @param {string[]} avoid   "category-row" keys that must not be picked.
   */
  randomSquares(count, avoid = []) {
    const all = [];
    this.questions.categories.forEach((cat, c) => {
      cat.questions.forEach((q, r) => {
        if (!avoid.includes(`${c}-${r}`)) all.push({ c, r });
      });
    });
    const notTopRow = all.filter((s) => s.r > 0);
    const candidates = notTopRow.length >= count ? notTopRow : all;

    // Shuffle (Fisher-Yates).
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    // Prefer categories that have no special square yet, then fill up if needed.
    const picked = [];
    const usedCats = new Set(avoid.map((key) => Number(key.split('-')[0])));
    for (const s of candidates) {
      if (picked.length >= count) break;
      if (!usedCats.has(s.c)) { picked.push(s); usedCats.add(s.c); }
    }
    for (const s of candidates) {
      if (picked.length >= count) break;
      if (!picked.includes(s)) picked.push(s);
    }
    return picked.map((s) => `${s.c}-${s.r}`);
  }

  team(id) {
    return this.state.teams[id] || fail('That team no longer exists.');
  }

  orderedTeams() {
    return this.state.teamOrder.map((id) => this.state.teams[id]).filter(Boolean);
  }

  isConnected(teamId) {
    return (this.connections.get(teamId) || 0) > 0;
  }

  /** The server tells us when a phone connects (+1) or disconnects (-1). */
  setConnected(teamId, delta) {
    if (!this.state.teams[teamId]) return;
    const before = this.isConnected(teamId);
    this.connections.set(teamId, Math.max(0, (this.connections.get(teamId) || 0) + delta));
    if (before !== this.isConnected(teamId)) this.onChange(); // no need to save
  }

  cleanName(raw) {
    const name = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
    if (!name) fail('Please enter a team name.');
    return name;
  }

  findTeamByName(name) {
    const lower = name.toLowerCase();
    return this.orderedTeams().find((t) => t.name.toLowerCase() === lower) || null;
  }

  requireCurrent() {
    return this.state.current || fail('No question is open right now.');
  }

  requireFinal(stage) {
    const f = this.state.final || fail('The Final Round has not started.');
    if (stage && f.stage !== stage) fail(`That can't be done right now (Final Round step: ${f.stage}).`);
    return f;
  }

  /* ======================================================================
   * Timer (optional countdown after a buzz, and for the Final Round)
   * ====================================================================== */

  startTimer(ms, kind) {
    this.stopTimer();
    const handle = setTimeout(() => this.timerExpired(), ms);
    this.timer = { endsAt: Date.now() + ms, totalMs: ms, kind, handle };
  }

  stopTimer() {
    if (this.timer) clearTimeout(this.timer.handle);
    this.timer = null;
  }

  /** The countdown a team gets to answer (after a buzz, or on a Daily Double / Jackpot). */
  startAnswerTimer() {
    if (this.state.timerEnabled && this.config.answerSeconds > 0) {
      this.startTimer(this.config.answerSeconds * 1000, 'answer');
    }
  }

  timerExpired() {
    const kind = this.timer && this.timer.kind;
    this.timer = null;
    if (kind === 'final') {
      // Time's up in the Final Round: lock the answers automatically.
      if (this.state.final && this.state.final.stage === 'question') this.finalLock(true);
      return;
    }
    if (this.state.current) this.state.current.timeUp = true;
    this.fx('timeUp');
    this.changed();
  }

  /* ======================================================================
   * Teams
   * ====================================================================== */

  createTeam(name) {
    if (this.state.teamOrder.length >= MAX_TEAMS) fail('The game is full.');
    const team = {
      id: crypto.randomBytes(4).toString('hex'),
      name,
      score: 0,
      token: crypto.randomBytes(16).toString('hex'), // secret, stored on the team's phone
    };
    this.state.teams[team.id] = team;
    this.state.teamOrder.push(team.id);
    if (this.state.final) this.state.final.entries[team.id] = newFinalEntry();
    this.fx('join', { teamId: team.id, name: team.name });
    this.changed();
    return team;
  }

  /**
   * A phone joins with a team name.
   * If a team with that name exists but has no phone connected (for example
   * the phone was swapped), the new phone takes over that team.
   */
  joinTeam(rawName) {
    const name = this.cleanName(rawName);
    const existing = this.findTeamByName(name);
    if (existing) {
      if (this.isConnected(existing.id)) fail(`The name "${existing.name}" is already taken. Pick another name.`);
      return existing;
    }
    return this.createTeam(name);
  }

  /** The host adds a team by hand (for a team without a phone: keyboard buzzer). */
  addTeam(rawName) {
    const name = this.cleanName(rawName);
    if (this.findTeamByName(name)) fail(`There is already a team called "${name}".`);
    return this.createTeam(name);
  }

  /** Returns the team if the secret token matches, otherwise null. */
  checkToken(teamId, token) {
    const team = this.state.teams[teamId];
    return team && token && team.token === token ? team : null;
  }

  removeTeam(teamId) {
    this.team(teamId);
    const s = this.state;
    delete s.teams[teamId];
    s.teamOrder = s.teamOrder.filter((id) => id !== teamId);
    this.penaltyUntil.delete(teamId);
    this.connections.delete(teamId);
    if (s.lastCorrectTeamId === teamId) s.lastCorrectTeamId = null;

    const c = s.current;
    if (c) {
      c.lockedOut = c.lockedOut.filter((id) => id !== teamId);
      if (c.buzzedTeamId === teamId) {
        c.buzzedTeamId = null;
        if (c.stage === 'buzzed') { c.stage = 'open'; this.stopTimer(); }
      }
      if (c.chosenTeamId === teamId && c.stage === 'teamQuestion') {
        c.stage = 'chooseTeam';
        c.chosenTeamId = null;
        c.wager = null;
        this.stopTimer();
      }
    }
    const f = s.final;
    if (f) {
      delete f.entries[teamId];
      const idx = f.revealOrder.indexOf(teamId);
      if (idx !== -1) {
        f.revealOrder.splice(idx, 1);
        if (idx <= f.revealIndex) f.revealIndex--;
      }
    }
    this.changed();
  }

  adjustScore(teamId, delta) {
    const team = this.team(teamId);
    const d = Number(delta);
    if (!Number.isInteger(d)) fail('The amount must be a whole number.');
    team.score += d;
    this.changed();
  }

  /* ======================================================================
   * Lobby and board
   * ====================================================================== */

  /** Go from the join screen to the board. */
  startGame() {
    if (this.state.phase !== 'lobby') fail('The game has already started.');
    this.state.phase = 'board';
    this.changed();
  }

  /** Show the big join screen (QR code) on the TV again. */
  showLobby() {
    if (this.state.phase !== 'board') fail('Finish the current question first.');
    this.state.phase = 'lobby';
    this.changed();
  }

  /** The host picks a square on the board. */
  pick(c, r) {
    const s = this.state;
    if (s.final) fail('Finish or exit the Final Round first.');
    if (s.current) fail('A question is already open. Finish it first.');
    const sq = this.square(c, r) || fail('That square does not exist.');
    const key = `${c}-${r}`;
    if (s.used.includes(key)) fail('That question has already been played.');

    const isDailyDouble = s.dailyDoubles.includes(key);
    const isJackpot = !isDailyDouble && s.jackpots.includes(key);
    this.penaltyUntil.clear();
    this.stopTimer();
    s.current = {
      c,
      r,
      value: sq.value,
      isDailyDouble, // the team that picked it answers alone, for double points
      isJackpot, // the team that picked it answers alone, and wagers extra points on top
      // reading:      question shown, buzzers closed (early buzz = 2 s lockout)
      // open:         buzzers open
      // buzzed:       a team buzzed first and is answering
      // revealed:     the answer is shown
      // chooseTeam:   Daily Double / Jackpot: the host chooses the team (and the Jackpot wager)
      // teamQuestion: Daily Double / Jackpot: question shown, the chosen team answers
      stage: isDailyDouble || isJackpot ? 'chooseTeam' : 'reading',
      buzzedTeamId: null,
      lockedOut: [], // teams that answered wrong on this question
      chosenTeamId: null,
      wager: null, // Jackpot only: the extra points on top of the value
      results: [], // [{ teamId, name, delta }]
      timeUp: false,
    };
    s.phase = 'question';
    this.fx(isDailyDouble ? 'dailyDouble' : isJackpot ? 'jackpot' : 'pick', { c, r });
    this.changed();
  }

  /** Points won (or lost) on a Daily Double or Jackpot. */
  teamStake(c) {
    return c.isJackpot ? c.value + (c.wager || 0) : c.value * 2;
  }

  /** "Open buzzers" */
  openBuzzers() {
    const c = this.requireCurrent();
    if (c.stage === 'open') return;
    if (c.stage !== 'reading') fail('The buzzers can only be opened right after picking a question.');
    c.stage = 'open';
    this.fx('open');
    this.changed();
  }

  /**
   * A team presses its buzzer (from a phone or the keyboard).
   * The server handles one message at a time, so the first buzz that arrives wins.
   * @returns {{result: string, ms?: number}}
   */
  buzz(teamId, source = 'phone') {
    const team = this.state.teams[teamId];
    if (!team) return { result: 'unknown' };
    const c = this.state.current;
    if (!c || this.state.phase !== 'question') return { result: 'ignored' };

    if (c.stage === 'reading') {
      // Too early: lock this team out for a moment.
      const ms = this.config.earlyBuzzLockoutMs;
      this.penaltyUntil.set(teamId, Date.now() + ms);
      this.fx('tooEarly', { teamId, name: team.name });
      return { result: 'tooEarly', ms };
    }
    if (c.stage !== 'open') return { result: 'ignored' };
    if (c.lockedOut.includes(teamId)) return { result: 'lockedOut' };
    const until = this.penaltyUntil.get(teamId) || 0;
    if (until > Date.now()) return { result: 'penalty', ms: until - Date.now() };

    // This team is first!
    c.stage = 'buzzed';
    c.buzzedTeamId = teamId;
    c.timeUp = false;
    this.startAnswerTimer();
    this.fx('buzz', { teamId, name: team.name, source });
    this.changed();
    return { result: 'first' };
  }

  /** "Correct": add the points (double on a Daily Double, value + wager on a Jackpot). */
  correct() {
    const c = this.requireCurrent();
    let team;
    let delta;
    if (c.stage === 'buzzed') {
      team = this.team(c.buzzedTeamId);
      delta = c.value;
    } else if (c.stage === 'teamQuestion') {
      team = this.team(c.chosenTeamId);
      delta = this.teamStake(c);
    } else {
      fail('No team is answering right now.');
    }
    team.score += delta;
    c.results.push({ teamId: team.id, name: team.name, delta });
    this.state.lastCorrectTeamId = team.id;
    c.stage = 'revealed';
    this.stopTimer();
    this.fx('correct', { teamId: team.id, name: team.name, delta });
    this.changed();
  }

  /** "Wrong": subtract the points and reopen the buzzers for the other teams. */
  wrong() {
    const c = this.requireCurrent();
    if (c.stage === 'buzzed') {
      const team = this.team(c.buzzedTeamId);
      team.score -= c.value;
      c.results.push({ teamId: team.id, name: team.name, delta: -c.value });
      c.lockedOut.push(team.id);
      c.buzzedTeamId = null;
      c.timeUp = false;
      c.stage = 'open'; // buzzers reopen for everyone who hasn't tried
      this.stopTimer();
      this.fx('wrong', { teamId: team.id, name: team.name, delta: -c.value });
    } else if (c.stage === 'teamQuestion') {
      const team = this.team(c.chosenTeamId);
      const stake = this.teamStake(c);
      team.score -= stake;
      c.results.push({ teamId: team.id, name: team.name, delta: -stake });
      c.stage = 'revealed';
      this.stopTimer();
      this.fx('wrong', { teamId: team.id, name: team.name, delta: -stake });
    } else {
      fail('No team is answering right now.');
    }
    this.changed();
  }

  /** "Nobody knows" / "Show answer": show the answer on the TV. */
  reveal() {
    const c = this.requireCurrent();
    if (c.stage === 'revealed') return;
    if (c.stage === 'chooseTeam') fail('Choose the team first (or cancel).');
    c.stage = 'revealed';
    this.stopTimer();
    this.fx('reveal');
    this.changed();
  }

  /** "Back to board": the square is now used. */
  backToBoard() {
    const c = this.requireCurrent();
    if (c.stage !== 'revealed') fail('Show the answer first.');
    this.state.used.push(`${c.c}-${c.r}`);
    this.state.current = null;
    this.state.phase = 'board';
    this.stopTimer();
    this.penaltyUntil.clear();
    this.changed();
  }

  /** "Cancel": undo a mis-click. Only allowed before any points were given. */
  cancelQuestion() {
    const c = this.requireCurrent();
    if (c.results.length > 0) fail('Points were already given for this question. Use "Back to board" instead.');
    this.state.current = null;
    this.state.phase = 'board';
    this.stopTimer();
    this.penaltyUntil.clear();
    this.changed();
  }

  /** Highest Jackpot wager (the extra points on top of the question's value). */
  jackpotMaxWager() {
    return this.config.jackpotMaxWager;
  }

  /**
   * Daily Double / Jackpot: the host chooses the team that picked the square
   * (and, on a Jackpot, types its wager). The question then goes on the TV
   * and the team gets the normal answer countdown.
   */
  chooseTeam(teamId, wager) {
    const c = this.requireCurrent();
    if (c.stage !== 'chooseTeam') fail('This is not a Daily Double or Jackpot waiting for a team.');
    const team = this.team(teamId);
    if (c.isJackpot) {
      const max = this.jackpotMaxWager();
      const w = wager === null || wager === undefined || wager === '' ? NaN : Number(wager);
      if (!Number.isInteger(w) || w < 0 || w > max) fail(`The wager must be a whole number from 0 to ${max}.`);
      c.wager = w;
    }
    c.chosenTeamId = team.id;
    c.stage = 'teamQuestion';
    c.timeUp = false;
    this.startAnswerTimer();
    this.changed();
  }

  setTimerEnabled(on) {
    this.state.timerEnabled = !!on;
    if (!on && this.timer && this.timer.kind === 'answer') this.stopTimer();
    this.changed();
  }

  setMusicEnabled(on) {
    this.state.musicEnabled = !!on;
    this.changed();
  }

  /** The join URL pasted on the host page (empty = use the detected one). */
  setPublicUrl(raw) {
    let url = String(raw || '').trim();
    if (url) {
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      try {
        url = new URL(url).origin; // drop any "/play" or trailing slash
      } catch (_) {
        fail('That does not look like a web address.');
      }
    }
    this.state.publicUrlOverride = url;
    this.changed();
  }

  /**
   * "Reset game". Scores go back to 0 and the board is new.
   * @param {boolean} removeTeams  Also remove all teams.
   * @returns {string[]} ids of removed teams (so the server can tell their phones)
   */
  reset(removeTeams) {
    this.stopTimer();
    this.penaltyUntil.clear();
    const old = this.state;
    this.state = this.freshState();
    this.state.publicUrlOverride = old.publicUrlOverride;
    this.state.timerEnabled = old.timerEnabled;
    this.state.musicEnabled = old.musicEnabled;
    let removed = [];
    if (removeTeams) {
      removed = old.teamOrder.slice();
      this.connections.clear();
    } else {
      this.state.teams = old.teams;
      this.state.teamOrder = old.teamOrder;
      for (const t of Object.values(this.state.teams)) t.score = 0;
    }
    this.fx('reset');
    this.changed();
    return removed;
  }

  /** "Reload questions": use the edited questions file without restarting. */
  reloadQuestions(newQuestions) {
    const s = this.state;
    if (s.current || s.final) fail('Finish the current question / Final Round before reloading the questions.');
    const boardChanged =
      newQuestions.fingerprint !== this.questions.fingerprint ||
      newQuestions.dailyDoubles !== this.questions.dailyDoubles ||
      newQuestions.jackpots !== this.questions.jackpots;
    this.questions = newQuestions;
    if (boardChanged) {
      s.used = [];
      Object.assign(s, this.randomSpecials());
      s.questionsFingerprint = newQuestions.fingerprint;
    }
    this.changed();
    return boardChanged;
  }

  /* ======================================================================
   * Final Round
   *   wager    -> each team types a wager on their phone
   *   question -> the question is shown, each team types an answer
   *   reveal   -> the host reveals the answers one by one (lowest score first)
   *   done     -> the winner is shown
   * ====================================================================== */

  finalStart() {
    const s = this.state;
    if (!this.questions.final) fail('There is no "final" section in the questions file.');
    if (s.current) fail('Finish the current question first.');
    if (s.final) fail('The Final Round has already started.');
    if (s.teamOrder.length === 0) fail('No teams have joined yet.');
    this.stopTimer();
    s.phase = 'final';
    s.final = { stage: 'wager', entries: {}, revealOrder: [], revealIndex: -1 };
    for (const id of s.teamOrder) s.final.entries[id] = newFinalEntry();
    this.fx('final');
    this.changed();
  }

  finalEntry(teamId) {
    const f = this.state.final;
    if (!f.entries[teamId]) f.entries[teamId] = newFinalEntry();
    return f.entries[teamId];
  }

  finalMaxWager(team) {
    return Math.max(team ? team.score : 0, 0);
  }

  finalSetWager(teamId, amount) {
    const f = this.state.final;
    if (!f || f.stage !== 'wager') fail('Wagers are closed.');
    const team = this.team(teamId);
    const max = this.finalMaxWager(team);
    const w = Number(amount);
    if (!Number.isInteger(w) || w < 0 || w > max) fail(`Your wager must be a whole number from 0 to ${max}.`);
    this.finalEntry(team.id).wager = w;
    this.changed();
  }

  finalShowQuestion() {
    const f = this.requireFinal('wager');
    for (const id of this.state.teamOrder) {
      const e = this.finalEntry(id);
      if (e.wager === null) e.wager = 0; // no wager = 0
    }
    f.stage = 'question';
    if (this.config.finalSeconds > 0) this.startTimer(this.config.finalSeconds * 1000, 'final');
    this.fx('finalQuestion');
    this.changed();
  }

  finalSetAnswer(teamId, text) {
    const f = this.state.final;
    if (!f || f.stage !== 'question') fail('Answers are locked.');
    const team = this.team(teamId);
    this.finalEntry(team.id).answer = String(text || '').slice(0, MAX_FINAL_ANSWER_LENGTH);
    this.changed();
  }

  finalLock(fromTimer = false) {
    const f = this.requireFinal('question');
    this.stopTimer();
    f.stage = 'reveal';
    // Reveal from the lowest score to the highest, like on TV.
    f.revealOrder = this.orderedTeams()
      .slice()
      .sort((a, b) => a.score - b.score)
      .map((t) => t.id);
    for (const id of f.revealOrder) this.finalEntry(id);
    f.revealIndex = -1;
    this.fx(fromTimer ? 'timeUp' : 'finalLocked');
    this.changed();
  }

  /** Show the next team's answer on the TV. */
  finalRevealNext() {
    const f = this.requireFinal('reveal');
    const currentId = f.revealOrder[f.revealIndex];
    if (currentId && f.entries[currentId] && f.entries[currentId].judged === null) {
      fail('Mark the current answer as correct or wrong first.');
    }
    if (f.revealIndex >= f.revealOrder.length - 1) fail('All answers have been revealed.');
    f.revealIndex++;
    const id = f.revealOrder[f.revealIndex];
    this.finalEntry(id).revealed = true;
    this.fx('finalReveal', { teamId: id });
    this.changed();
  }

  /** Mark a revealed Final Round answer correct (+wager) or wrong (-wager). Can be changed. */
  finalJudge(teamId, correct) {
    const f = this.requireFinal('reveal');
    const e = f.entries[teamId];
    if (!e || !e.revealed) fail("Reveal this team's answer first.");
    const team = this.team(teamId);
    if (e.judged !== null) team.score -= e.judged ? e.wager : -e.wager; // undo an earlier decision
    e.judged = !!correct;
    const delta = correct ? e.wager : -e.wager;
    team.score += delta;
    this.fx(correct ? 'correct' : 'wrong', { teamId, name: team.name, delta });
    this.changed();
  }

  finalFinish() {
    this.requireFinal('reveal').stage = 'done';
    this.fx('fanfare');
    this.changed();
  }

  /** Leave the Final Round (back to the board). Scores are kept. */
  finalExit() {
    this.requireFinal();
    this.stopTimer();
    this.state.final = null;
    this.state.phase = 'board';
    this.changed();
  }

  /* ======================================================================
   * Views: what each screen is allowed to see.
   * The TV and phones never get answers before they are revealed.
   * ====================================================================== */

  timerView() {
    if (!this.timer) return null;
    return {
      kind: this.timer.kind,
      totalMs: this.timer.totalMs,
      remainingMs: Math.max(0, this.timer.endsAt - Date.now()),
    };
  }

  boardView() {
    const used = new Set(this.state.used);
    const categories = this.questions.categories.map((cat, c) => ({
      name: cat.name,
      cells: cat.questions.map((q, r) => ({ value: q.value, used: used.has(`${c}-${r}`) })),
    }));
    const rows = Math.max(...categories.map((cat) => cat.cells.length));
    return { categories, rows };
  }

  teamsView() {
    return this.orderedTeams().map((t, i) => ({
      id: t.id,
      name: t.name,
      score: t.score,
      connected: this.isConnected(t.id),
      key: i < 10 ? String((i + 1) % 10) : null, // keyboard key: 1..9, then 0
    }));
  }

  currentView(forHost) {
    const c = this.state.current;
    if (!c) return null;
    const sq = this.square(c.c, c.r);
    const teams = this.state.teams;
    const nameOf = (id) => (teams[id] ? teams[id].name : null);
    const teamCount = this.state.teamOrder.length;
    return {
      c: c.c,
      r: c.r,
      category: this.questions.categories[c.c].name,
      value: c.value,
      isDailyDouble: c.isDailyDouble,
      isJackpot: c.isJackpot,
      stage: c.stage,
      // The Daily Double / Jackpot question stays hidden until the team is chosen.
      question: forHost || c.stage !== 'chooseTeam' ? sq.question : null,
      answer: forHost || c.stage === 'revealed' ? sq.answer : null,
      buzzedTeamId: c.buzzedTeamId,
      buzzedTeamName: nameOf(c.buzzedTeamId),
      lockedOut: c.lockedOut.slice(),
      lockedOutNames: c.lockedOut.map(nameOf).filter(Boolean),
      chosenTeamId: c.chosenTeamId,
      chosenTeamName: nameOf(c.chosenTeamId),
      wager: c.wager,
      stake: c.isDailyDouble || c.isJackpot ? this.teamStake(c) : null, // points won or lost
      maxWager: c.isJackpot ? this.jackpotMaxWager() : null,
      results: c.results.slice(),
      timeUp: !!c.timeUp,
      allLockedOut: c.stage === 'open' && teamCount > 0 && c.lockedOut.length >= teamCount,
    };
  }

  finalView(forHost) {
    const f = this.state.final;
    if (!f) return null;
    const fq = this.questions.final;
    const teams = this.state.teams;
    const inReveal = f.stage === 'reveal' || f.stage === 'done';
    const order = inReveal ? f.revealOrder : this.state.teamOrder;
    const allJudged =
      f.revealOrder.length > 0 &&
      f.revealOrder.every((id) => !f.entries[id] || f.entries[id].judged !== null) &&
      f.revealIndex >= f.revealOrder.length - 1;

    const entries = order
      .filter((id) => teams[id])
      .map((id) => {
        const e = f.entries[id] || newFinalEntry();
        const view = {
          teamId: id,
          name: teams[id].name,
          score: teams[id].score,
          hasWager: e.wager !== null,
          hasAnswer: e.answer.trim() !== '',
          revealed: e.revealed,
          judged: e.judged,
        };
        if (forHost || e.revealed) view.answer = e.answer;
        if (forHost || e.judged !== null) view.wager = e.wager;
        return view;
      });

    return {
      stage: f.stage,
      category: fq.category,
      question: forHost || f.stage !== 'wager' ? fq.question : null,
      answer: forHost || f.stage === 'done' || allJudged ? fq.answer : null,
      entries,
      revealTeamId: f.revealIndex >= 0 ? f.revealOrder[f.revealIndex] || null : null,
      revealIndex: f.revealIndex,
      revealCount: f.revealOrder.length,
      allRevealed: f.revealOrder.length > 0 && f.revealIndex >= f.revealOrder.length - 1,
    };
  }

  /** What the TV (and everyone) may see. */
  publicView() {
    return {
      title: this.questions.title,
      phase: this.state.phase,
      board: this.boardView(),
      teams: this.teamsView(),
      current: this.currentView(false),
      final: this.finalView(false),
      timer: this.timerView(),
      hasFinal: !!this.questions.final,
      musicEnabled: this.state.musicEnabled,
    };
  }

  /** What the host sees: everything, including answers. */
  hostView() {
    const view = {
      title: this.questions.title,
      phase: this.state.phase,
      board: this.boardView(),
      teams: this.teamsView(),
      current: this.currentView(true),
      final: this.finalView(true),
      timer: this.timerView(),
      hasFinal: !!this.questions.final,
      dailyDoubles: this.state.dailyDoubles.slice(),
      jackpots: this.state.jackpots.slice(),
      timerEnabled: this.state.timerEnabled,
      musicEnabled: this.state.musicEnabled,
      answerSeconds: this.config.answerSeconds,
      finalSeconds: this.config.finalSeconds,
      questionsFile: this.questions.file,
      jackpotMaxWager: this.jackpotMaxWager(),
      suggestedTeamId: null, // who probably picked the Daily Double / Jackpot
    };
    const last = this.state.lastCorrectTeamId;
    view.suggestedTeamId = last && this.state.teams[last] ? last : this.state.teamOrder[0] || null;
    return view;
  }

  /** Extra info for one team's phone. */
  youView(teamId) {
    const t = this.state.teams[teamId];
    if (!t) return null;
    const c = this.state.current;
    const f = this.state.final;
    const until = this.penaltyUntil.get(teamId) || 0;
    let final = null;
    if (f) {
      const e = f.entries[teamId] || newFinalEntry();
      final = { wager: e.wager, answer: e.answer, maxWager: this.finalMaxWager(t), judged: e.judged };
    }
    return {
      id: t.id,
      name: t.name,
      score: t.score,
      lockedOut: !!(c && c.lockedOut.includes(teamId)),
      penaltyMs: Math.max(0, until - Date.now()),
      final,
    };
  }

  /** The current public URL override (used by the server for the QR code). */
  get publicUrlOverride() {
    return this.state.publicUrlOverride;
  }
}

function newFinalEntry() {
  return { wager: null, answer: '', revealed: false, judged: null };
}

module.exports = { Game, GameError };
