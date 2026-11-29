const home = document.getElementById('homePage');
const canvas = document.getElementById('particleArt');
const motion = document.getElementById('motionToggle');
const controls = [...home.querySelectorAll('[data-shape]')];
const context = canvas.getContext('2d');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const circle = Math.PI * 2;
const COUNT = 43 * 72; // 3096 particles
const BUCKETS = 96;

function makeShapes() {
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = 160;
  const ink = stamp.getContext('2d', {willReadFrequently: true});
  ink.font = 'bold 152px Georgia, serif';
  ink.textAlign = 'center';
  ink.fillText('B', 80, 133);
  const mask = ink.getImageData(0, 0, 160, 160).data;
  const letter = [];
  for (let y = 0; y < 160; y += 2) {
    for (let x = 0; x < 160; x += 2) {
      if (mask[(y * 160 + x) * 4 + 3] > 100) letter.push((x - 80) / 62, (y - 81) / 62);
    }
  }
  const letterCount = letter.length >> 1;
  const orb = new Float32Array(COUNT * 3);
  const ring = new Float32Array(COUNT * 3);
  const monogram = new Float32Array(COUNT * 3);
  let idx = 0;
  for (let row = 0; row < 43; row++) {
    const latitude = Math.PI * (row + 0.5) / 43;
    const sinLat = Math.sin(latitude), cosLat = Math.cos(latitude);
    const offset = (row & 1) * 0.5;
    for (let col = 0; col < 72; col++) {
      const angle = circle * (col + offset) / 72;
      const cosA = Math.cos(angle), sinA = Math.sin(angle);
      const wave = 1 + 0.065 * Math.sin(4 * angle + 5 * latitude) * sinLat;
      const radius = sinLat * wave;
      const base = idx * 3;
      orb[base] = radius * cosA;
      orb[base + 1] = cosLat;
      orb[base + 2] = radius * sinA;

      const tube = latitude * 2 + angle * 2;
      const band = 0.75 + 0.27 * Math.cos(tube);
      ring[base] = band * cosA;
      ring[base + 1] = 0.27 * Math.sin(tube);
      ring[base + 2] = band * sinA;

      const li = (Math.floor((idx * 0.61803398875 % 1) * letterCount)) << 1;
      monogram[base] = letter[li];
      monogram[base + 1] = letter[li + 1];
      monogram[base + 2] = 0.12 * Math.sin(idx * 2.4);
      idx++;
    }
  }
  return {orb, ring, monogram};
}

if (context) {
  let shapes = null, points = null;
  const palette = Array.from({length: BUCKETS}, (_, i) => {
    const tint = i % 12, depth = (i / 12) | 0;
    return 'hsla(' + (155 + tint * 4) + ',16%,' + (58 + depth * 2) + '%,' + (0.18 + depth * 0.09) + ')';
  });
  // Preallocated typed arrays for zero-GC batched drawing (96 color buckets instead of 3,096 fillStyle swaps).
  const bucketHead = new Int16Array(BUCKETS);
  const bucketNext = new Int16Array(COUNT);
  const screenX = new Float32Array(COUNT);
  const screenY = new Float32Array(COUNT);
  const screenSize = new Float32Array(COUNT);

  let shape = 'orb', phase = 0, last = 0, frame = 0;
  let paused = reduced.matches, aimX = 0, aimY = 0, tiltX = 0, tiltY = 0;
  let width = 0, height = 0, ratio = 1, bounds = null;

  function ensureGeometry() {
    if (shapes) return;
    shapes = makeShapes();
    points = new Float32Array(shapes.orb);
  }

  function syncSize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return false;
    const r = Math.min(devicePixelRatio || 1, 2);
    const pw = Math.round(w * r), ph = Math.round(h * r);
    width = w; height = h; ratio = r; bounds = null;
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    return true;
  }

  function paint(dt) {
    if ((!width || !height) && !syncSize()) return;
    ensureGeometry();
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const ease = paused ? 1 : 1 - Math.exp(-dt * 5);
    phase += dt * 0.24;
    tiltX += (aimX - tiltX) * ease;
    tiltY += (aimY - tiltY) * ease;
    const yaw = (shape === 'monogram' ? Math.sin(phase) * 0.1 : phase) + tiltX;
    const pitch = (shape === 'ring' ? -0.63 : shape === 'orb' ? -0.27 : 0) + tiltY;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const scale = Math.min(width, height) * 0.37;
    const baseSize = Math.max(0.8, scale / 125);
    const halfW = width * 0.5, halfH = height * 0.5;
    const target = shapes[shape];

    bucketHead.fill(-1);
    for (let i = 0; i < COUNT; i++) {
      const b = i * 3;
      const px = (points[b] += (target[b] - points[b]) * ease);
      const py = (points[b + 1] += (target[b + 1] - points[b + 1]) * ease);
      const pz = (points[b + 2] += (target[b + 2] - points[b + 2]) * ease);

      const x = px * cy + pz * sy;
      const z = pz * cy - px * sy;
      const y = py * cp - z * sp;
      let depth = (py * sp + z * cp + 1.1) * 0.45454545454545453; // / 2.2
      if (depth < 0) depth = 0; else if (depth > 1) depth = 1;
      let tint = Math.floor(5.8 + x * 4 + y * 1.8);
      if (tint < 0) tint = 0; else if (tint > 11) tint = 11;
      const bucket = ((depth * 7 + 0.5) | 0) * 12 + tint;

      screenX[i] = halfW + x * scale;
      screenY[i] = halfH + y * scale;
      screenSize[i] = baseSize * (0.57 + depth * 1.04);
      bucketNext[i] = bucketHead[bucket];
      bucketHead[bucket] = i;
    }

    for (let bucket = 0; bucket < BUCKETS; bucket++) {
      let idx = bucketHead[bucket];
      if (idx === -1) continue;
      context.fillStyle = palette[bucket];
      context.beginPath();
      while (idx !== -1) {
        const s = screenSize[idx];
        context.rect(screenX[idx], screenY[idx], s, s);
        idx = bucketNext[idx];
      }
      context.fill();
    }
  }

  function tick(time) {
    frame = 0;
    if (home.hidden || document.hidden || paused) return;
    if (!last || time - last >= 32) {
      paint(last ? Math.min((time - last) / 1000, 0.1) : 0);
      last = time;
    }
    frame = requestAnimationFrame(tick);
  }

  function refresh() {
    cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    motion.textContent = paused ? '▶' : 'Ⅱ';
    const label = paused ? 'Play animation' : 'Pause animation';
    motion.setAttribute('aria-label', label);
    motion.title = label;
    if (home.hidden || document.hidden) return;
    syncSize();
    paint(0);
    if (!paused) frame = requestAnimationFrame(tick);
  }

  for (const button of controls) {
    button.addEventListener('click', () => {
      shape = button.dataset.shape;
      for (const option of controls) option.setAttribute('aria-pressed', String(option === button));
      refresh();
    });
  }
  motion.addEventListener('click', () => { paused = !paused; refresh(); });
  canvas.addEventListener('pointerenter', () => { bounds = canvas.getBoundingClientRect(); });
  canvas.addEventListener('pointermove', event => {
    if (paused || event.pointerType === 'touch') return;
    if (!bounds) bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    aimX = ((event.clientX - bounds.left) / bounds.width - 0.5) * 0.6;
    aimY = ((event.clientY - bounds.top) / bounds.height - 0.5) * 0.4;
  });
  canvas.addEventListener('pointerleave', () => { aimX = aimY = 0; bounds = null; });
  reduced.addEventListener('change', () => { paused = reduced.matches; refresh(); });
  new MutationObserver(refresh).observe(home, {attributes: true, attributeFilter: ['hidden']});

  let resizeScheduled = false;
  function onResize() {
    bounds = null;
    if (home.hidden || resizeScheduled) return;
    resizeScheduled = true;
    requestAnimationFrame(() => {
      resizeScheduled = false;
      if (syncSize() && paused) paint(0);
    });
  }
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(onResize).observe(canvas);
  } else {
    window.addEventListener('resize', onResize);
  }
  window.addEventListener('scroll', () => { bounds = null; }, {passive: true});
  document.addEventListener('visibilitychange', refresh);
  refresh();
} else {
  canvas.parentElement.hidden = true;
}
