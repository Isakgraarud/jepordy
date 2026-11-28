/*
 * sounds.js: all sound effects, made in the browser with the Web Audio API.
 * No sound files are needed.
 *
 * Browsers only allow sound after a click/tap, so the TV page asks for one
 * click at the start and then calls Sounds.unlock().
 *
 *   Sounds.buzz()  Sounds.correct()  Sounds.wrong()  Sounds.timeUp() ...
 */
(function () {
  let ctx = null;
  let master = null;

  /** Create the audio engine the first time it is needed. */
  function audio() {
    if (!ctx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      ctx = new AudioContextClass();
      // A compressor stops loud chords from distorting.
      const compressor = ctx.createDynamicsCompressor();
      master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(compressor);
      compressor.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  /**
   * Play one tone.
   * @param {number} freq     Frequency in Hz (440 = the note A)
   * @param {number} start    Seconds from now
   * @param {number} duration Seconds
   * @param {object} opts     type (sine/square/sawtooth/triangle), vol, slideTo, filter,
   *                          dest (where the sound goes; default = the main output)
   */
  function tone(freq, start, duration, opts = {}) {
    const c = audio();
    if (!c) return;
    const { type = 'sine', vol = 0.2, attack = 0.01, slideTo = null, filter = null, dest = master } = opts;
    const t0 = c.currentTime + start;

    const osc = c.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + duration);

    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    let node = osc;
    if (filter) {
      const lowpass = c.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = filter;
      osc.connect(lowpass);
      node = lowpass;
    }
    node.connect(gain);
    gain.connect(dest);
    osc.start(t0);
    osc.stop(t0 + duration + 0.05);
  }

  /** A short burst of filtered noise (a "whoosh"). */
  function whoosh(start, duration, vol = 0.15, freq = 1200, dest = master) {
    const c = audio();
    if (!c) return;
    const t0 = c.currentTime + start;
    const buffer = c.createBuffer(1, Math.ceil(c.sampleRate * duration), c.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buffer;
    const band = c.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.setValueAtTime(freq * 0.5, t0);
    band.frequency.exponentialRampToValueAtTime(freq * 2, t0 + duration);
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + duration * 0.4);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    src.connect(band);
    band.connect(gain);
    gain.connect(dest);
    src.start(t0);
  }

  /** A bell-like note (sine + a few overtones), used for Christmas chimes. */
  function bell(freq, start, duration = 1.2, vol = 0.12) {
    tone(freq, start, duration, { vol });
    tone(freq * 2.0, start, duration * 0.6, { vol: vol * 0.4 });
    tone(freq * 2.76, start, duration * 0.4, { vol: vol * 0.25 });
  }

  // Note frequencies used below.
  const N = {
    G4: 392.0, A4: 440.0, B4: 493.88, C5: 523.25, D5: 587.33, E5: 659.25,
    F5: 698.46, G5: 783.99, A5: 880.0, B5: 987.77, C6: 1046.5, E6: 1318.5, G6: 1568.0,
  };

  /* ----------------------------------------------------------------------
   * Think music: an original, swinging jazz loop that plays on the TV while
   * the teams think. 4 bars at 120 bpm (8 seconds), chords Dm7 | G7 | Cmaj7 | A7.
   * Every other time round, the melody is swapped for a few long chimes so
   * the loop doesn't get tiring.
   * ---------------------------------------------------------------------- */
  const BEAT = 0.5; // seconds per beat (120 bpm)
  const LOOP_BEATS = 16;
  const SWING = 0.62; // off-beats land a little late: a relaxed swing feel
  const MUSIC_VOLUME = 0.6; // under the sound effects
  const midi = (m) => 440 * Math.pow(2, (m - 69) / 12); // note number -> Hz

  // Walking bass, one note per beat: [beat, note]
  const THINK_BASS = [
    [0, 38], [1, 41], [2, 45], [3, 48], // Dm7
    [4, 43], [5, 47], [6, 50], [7, 47], // G7
    [8, 48], [9, 47], [10, 45], [11, 43], // Cmaj7
    [12, 45], [13, 49], [14, 52], [15, 55], // A7
  ];
  // Soft chords at the start of each bar: [beat, notes]
  const THINK_CHORDS = [
    [0, [62, 65, 69, 72]],
    [4, [55, 59, 62, 65]],
    [8, [60, 64, 67, 71]],
    [12, [57, 61, 64, 67]],
  ];
  // Vibraphone melody: [beat, note, length in beats]
  const THINK_MELODY = [
    [0.5, 81, 0.5], [1, 84, 0.5], [1.5, 81, 0.5], [2, 77, 1.5],
    [4.5, 79, 0.5], [5, 83, 0.5], [5.5, 86, 0.5], [6, 84, 1.5],
    [8.5, 76, 0.5], [9, 79, 0.5], [9.5, 83, 0.5], [10, 81, 0.5], [10.5, 79, 0.5], [11, 76, 1],
    [12.5, 85, 0.5], [13, 81, 0.5], [13.5, 79, 0.5], [14, 76, 0.5], [14.5, 73, 0.5], [15, 76, 1],
  ];
  const THINK_CHIMES = [[2, 81, 2], [6, 83, 2], [10, 79, 2], [14, 73, 2]];

  let music = null; // { gain, nextAt, loop, timer } while the music plays
  let musicWanted = false;

  /** Schedule one 8-second round of the loop, starting at audio time t0. */
  function scheduleThinkLoop(c, t0, loop, dest) {
    // Seconds from now until a beat (off-beats swung).
    const at = (beat) => {
      const whole = Math.floor(beat);
      const part = beat - whole === 0.5 ? SWING : beat - whole;
      return Math.max(0, t0 - c.currentTime + (whole + part) * BEAT);
    };
    for (const [beat, note] of THINK_BASS) {
      tone(midi(note), at(beat), BEAT * 0.95, { type: 'triangle', vol: 0.2, filter: 700, dest });
      tone(midi(note + 12), at(beat), BEAT * 0.6, { vol: 0.04, dest }); // helps small TV speakers
    }
    for (const [beat, notes] of THINK_CHORDS) {
      for (const note of notes) {
        tone(midi(note), at(beat), BEAT * 3.6, { type: 'triangle', vol: 0.03, attack: 0.04, filter: 1400, dest });
      }
    }
    const melody = loop % 2 === 0 ? THINK_MELODY : THINK_CHIMES;
    for (const [beat, note, length] of melody) {
      const f = midi(note);
      tone(f, at(beat), BEAT * length + 0.25, { vol: 0.07, dest });
      tone(f * 4, at(beat), BEAT * length * 0.4, { vol: 0.012, dest }); // the "ping" of a vibraphone bar
    }
    // Brushed shaker on every half beat, a little louder on the off-beats.
    for (let half = 0; half < LOOP_BEATS * 2; half++) {
      whoosh(at(half / 2), 0.06, half % 2 ? 0.035 : 0.018, 7000, dest);
    }
  }

  function startMusic(c) {
    if (music) return;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, c.currentTime);
    gain.gain.exponentialRampToValueAtTime(MUSIC_VOLUME, c.currentTime + 0.6); // fade in
    gain.connect(master);
    music = { gain, nextAt: c.currentTime + 0.1, loop: 0, timer: null };
    const fillAhead = () => {
      if (!music) return;
      while (music.nextAt < c.currentTime + 1) {
        scheduleThinkLoop(c, music.nextAt, music.loop, music.gain);
        music.nextAt += LOOP_BEATS * BEAT;
        music.loop++;
      }
    };
    fillAhead();
    music.timer = setInterval(fillAhead, 250);
  }

  function stopMusic() {
    if (!music) return;
    const { gain, timer } = music;
    music = null;
    clearInterval(timer);
    // Quick fade out; notes already scheduled go silent with it.
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.0001), now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
    setTimeout(() => gain.disconnect(), 500);
  }

  window.Sounds = {
    /**
     * Think music on (true) or off (false). Safe to call on every update.
     * If sound isn't allowed yet (no click on the TV page), it starts after the click.
     */
    music(on) {
      musicWanted = !!on;
      if (!musicWanted) {
        stopMusic();
        return;
      }
      if (music) return;
      const c = audio();
      if (!c) return;
      if (c.state === 'running') startMusic(c);
      else c.onstatechange = () => { if (c.state === 'running' && musicWanted) startMusic(c); };
    },

    /** Call once from a click/tap to allow sound. */
    unlock() {
      const c = audio();
      if (c) tone(440, 0, 0.02, { vol: 0.0002 }); // silent "wake-up" note
    },

    /** Someone buzzed: a loud, buzzy honk. */
    buzz() {
      tone(150, 0, 0.6, { type: 'sawtooth', vol: 0.35, filter: 1600 });
      tone(153, 0, 0.6, { type: 'square', vol: 0.15, filter: 1100 });
      tone(300, 0, 0.6, { type: 'sawtooth', vol: 0.12, filter: 2200 });
    },

    /** Correct answer: a bright rising arpeggio with a sparkle. */
    correct() {
      [N.C5, N.E5, N.G5, N.C6].forEach((f, i) => {
        tone(f, i * 0.09, i === 3 ? 0.8 : 0.3, { type: 'triangle', vol: 0.28 });
      });
      bell(N.G6, 0.3, 0.8, 0.06);
    },

    /** Wrong answer: two low, falling notes. */
    wrong() {
      tone(311, 0, 0.32, { type: 'sawtooth', vol: 0.25, filter: 900 });
      tone(233, 0.3, 0.7, { type: 'sawtooth', vol: 0.28, filter: 700, slideTo: 170 });
    },

    /** Time's up: three short beeps and a long one. */
    timeUp() {
      [0, 0.22, 0.44].forEach((t) => tone(880, t, 0.14, { type: 'square', vol: 0.14, filter: 3000 }));
      tone(440, 0.7, 0.9, { type: 'square', vol: 0.18, filter: 2000 });
    },

    /** Countdown tick for the last seconds. */
    tick() {
      tone(1500, 0, 0.05, { type: 'square', vol: 0.07, filter: 4000 });
    },

    /** A question was picked from the board. */
    pick() {
      whoosh(0, 0.35, 0.12, 1000);
      tone(400, 0, 0.3, { vol: 0.07, slideTo: 800 });
    },

    /** Buzzers are open. */
    open() {
      tone(600, 0, 0.18, { type: 'triangle', vol: 0.2, slideTo: 1200 });
    },

    /** A team buzzed too early. */
    tooEarly() {
      tone(200, 0, 0.12, { type: 'square', vol: 0.1, filter: 1000 });
    },

    /** A team joined: a little sleigh-bell chime. */
    join() {
      bell(N.E6, 0, 0.6, 0.1);
      bell(N.G6, 0.12, 0.8, 0.08);
    },

    /** An answer is revealed. */
    reveal() {
      [N.G5, N.B5, N.E6].forEach((f, i) => bell(f, i * 0.07, 0.9, 0.07));
    },

    /** Daily Double / Final Round: a shimmering rising sweep and a chord. */
    dailyDouble() {
      for (let i = 0; i < 14; i++) {
        tone(300 * Math.pow(2, i / 6), i * 0.05, 0.3, { type: 'triangle', vol: 0.09 });
      }
      [N.C5, N.E5, N.G5, N.C6].forEach((f) => tone(f, 0.75, 1.3, { type: 'sawtooth', vol: 0.07, filter: 2500 }));
      bell(N.C6 * 2, 0.75, 1.4, 0.06);
    },

    /** Jackpot: a shower of coin "pings", then a bright chord. */
    jackpot() {
      const coins = [N.B5, N.E6, N.G5, N.C6, N.E6, N.G6, N.C6, N.G6];
      coins.forEach((f, i) => {
        tone(f, i * 0.07, 0.08, { type: 'square', vol: 0.05, filter: 4000 });
        tone(f * 1.5, i * 0.07 + 0.05, 0.25, { type: 'square', vol: 0.04, filter: 4000 });
      });
      [N.C5, N.E5, N.G5, N.C6].forEach((f) => tone(f, 0.65, 1.2, { type: 'triangle', vol: 0.09 }));
      bell(N.G6, 0.65, 1.3, 0.07);
    },

    /** Winner fanfare (an original little tune). */
    fanfare() {
      const brass = { type: 'sawtooth', vol: 0.12, filter: 2200 };
      const tune = [
        [N.G4, 0.0, 0.18], [N.C5, 0.2, 0.18], [N.E5, 0.4, 0.18], [N.G5, 0.6, 0.45],
        [N.E5, 1.1, 0.18], [N.G5, 1.3, 0.9],
      ];
      for (const [f, t, d] of tune) {
        tone(f, t, d, brass);
        tone(f / 2, t, d, { ...brass, vol: 0.06 });
      }
      [N.C5, N.E5, N.G5, N.C6].forEach((f) => tone(f, 2.3, 1.6, { ...brass, vol: 0.08 }));
      bell(N.C6, 2.3, 1.8, 0.1);
      bell(N.G6, 2.5, 1.5, 0.06);
    },
  };
})();
