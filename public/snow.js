/*
 * snow.js: gentle falling snow, plus a confetti burst for celebrations.
 *
 *   Snow.start(canvasElement, { flakes: 90, front: otherCanvas })
 *   Snow.confetti(150)   // burst of gold/red/green confetti
 *
 * Snow is drawn behind the page. Confetti is drawn on the optional "front"
 * canvas, which sits on top of everything (it ignores clicks).
 */
(function () {
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let canvas = null;
  let ctx = null;
  let front = null; // canvas in front of the page, for confetti
  let fctx = null;
  let width = 0;
  let height = 0;
  let flakes = [];
  let confetti = [];
  let last = 0;

  function resize() {
    const ratio = window.devicePixelRatio || 1;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (front) {
      front.width = canvas.width;
      front.height = canvas.height;
      fctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
  }

  function makeFlake(anywhere) {
    return {
      x: Math.random() * width,
      y: anywhere ? Math.random() * height : -10,
      r: 1 + Math.random() * 3,
      speed: 15 + Math.random() * 35, // pixels per second
      drift: 10 + Math.random() * 25,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.4 + Math.random() * 0.5,
    };
  }

  function frame(time) {
    const dt = Math.min(0.05, (time - last) / 1000 || 0);
    last = time;
    ctx.clearRect(0, 0, width, height);

    // Snow
    for (const f of flakes) {
      f.y += f.speed * dt;
      f.phase += dt;
      const x = f.x + Math.sin(f.phase) * f.drift;
      if (f.y > height + 10) Object.assign(f, makeFlake(false));
      ctx.globalAlpha = f.alpha;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Confetti (in front of the page if there is a front canvas)
    const cctx = fctx || ctx;
    if (fctx) fctx.clearRect(0, 0, width, height);
    confetti = confetti.filter((p) => p.y < height + 20 && p.life > 0);
    for (const p of confetti) {
      p.vy += 300 * dt; // gravity
      p.vx *= 0.99;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
      p.life -= dt;
      cctx.globalAlpha = Math.min(1, p.life);
      cctx.save();
      cctx.translate(p.x, p.y);
      cctx.rotate(p.rot);
      cctx.fillStyle = p.color;
      cctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      cctx.restore();
    }
    ctx.globalAlpha = 1;
    cctx.globalAlpha = 1;
    requestAnimationFrame(frame);
  }

  window.Snow = {
    start(el, options = {}) {
      canvas = el;
      ctx = canvas.getContext('2d');
      if (options.front) {
        front = options.front;
        fctx = front.getContext('2d');
      }
      resize();
      window.addEventListener('resize', resize);
      const count = reduceMotion ? 15 : options.flakes || 90;
      flakes = Array.from({ length: count }, () => makeFlake(true));
      requestAnimationFrame(frame);
    },
    confetti(count = 150) {
      if (!ctx || reduceMotion) return;
      const colors = ['#ffc93c', '#ffe28a', '#d7263d', '#1f9d55', '#ffffff'];
      for (let i = 0; i < count; i++) {
        confetti.push({
          x: width / 2 + (Math.random() - 0.5) * width * 0.3,
          y: height * 0.35,
          vx: (Math.random() - 0.5) * 900,
          vy: -300 - Math.random() * 500,
          w: 6 + Math.random() * 8,
          h: 4 + Math.random() * 6,
          rot: Math.random() * Math.PI,
          spin: (Math.random() - 0.5) * 12,
          color: colors[i % colors.length],
          life: 3 + Math.random() * 2,
        });
      }
    },
  };
})();
