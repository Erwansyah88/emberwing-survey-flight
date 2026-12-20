'use strict';
/*
 * Emberwing Survey
 * ----------------
 * A dawn survey flight over a volcanic archipelago. Thread six glowing
 * survey rings in order to photograph the smoking crater, mind the fuel
 * and the stall, then land gently on the island strip.
 *
 * Everything is hand-rolled Canvas 2D with a small 3D projection: no
 * libraries, no images, no network. It runs offline from a plain file.
 *
 * Controls
 *   Arrow keys      pitch (up/down) and roll (left/right)
 *   W / S           throttle up / down  (Shift / Ctrl work too)
 *   Mouse drag      steer by dragging
 *   P pause   M mute   R restart   Enter start
 */

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const VIEW_W = 1280;
const VIEW_H = 720;
const FOCAL = 780; // projection focal length in pixels

// ---------------------------------------------------------------- helpers

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const deg = (r) => (r * 180) / Math.PI;
const rad = (d) => (d * Math.PI) / 180;
const TAU = Math.PI * 2;

function wrapAngle(a) {
  while (a > Math.PI) a -= TAU;
  while (a < -Math.PI) a += TAU;
  return a;
}

function headingDeg(h) {
  let d = Math.round(deg(h)) % 360;
  if (d < 0) d += 360;
  return d;
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

// Deterministic pseudo-random generator so the archipelago, palms, clouds
// and sparkle are identical on every load (and in every screenshot).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(20261220);

// A stable hash of a world position, for per-vertex terrain variation.
function hash2(x, z) {
  let h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return h - Math.floor(h);
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// ------------------------------------------------------------------- world

// Islands: x east, z south (so north is -z), y up. Heights in metres.
const ISLANDS = [
  { x: -1250, z: -1450, r: 1700, h: 800, kind: 'volcano' },
  { x: -2600, z: -2400, r: 1000, h: 280, kind: 'hill' },
  { x: 900, z: -2300, r: 1100, h: 300, kind: 'hill' },
  { x: -2100, z: 600, r: 950, h: 260, kind: 'hill' },
  { x: 2400, z: -300, r: 900, h: 210, kind: 'hill' },
  { x: 300, z: -500, r: 520, h: 90, kind: 'hill' },
  { x: -500, z: 2500, r: 800, h: 150, kind: 'hill' },
  { x: 2900, z: 2400, r: 800, h: 170, kind: 'hill' },
  { x: 1750, z: 1750, r: 1050, h: 92, kind: 'runway' },
];

const VOLCANO = ISLANDS[0];
const RUNWAY = {
  cx: 1750,
  cz: 1750,
  halfWidth: 46,
  zNorth: 1300, // threshold you cross first when landing southbound
  zSouth: 2200,
  elevation: 92,
};

// The survey route. Rings must be threaded in order; the last leg lines
// up with the runway for a southbound landing.
const RING_DEFS = [
  { x: 0, y: 580, z: 1450, label: 'Lagoon Gate' },
  { x: -760, y: 700, z: 350, label: 'Palm Shoulder' },
  { x: -1180, y: 905, z: -850, label: 'Crater Photo' },
  { x: 150, y: 820, z: -1850, label: 'Ash Drift' },
  { x: 1350, y: 680, z: -950, label: 'East Reef' },
  { x: 1780, y: 520, z: 450, label: 'Home Turn' },
];
const RING_RADIUS = 102;

const rings = RING_DEFS.map((def, i) => {
  const prev = i === 0 ? { x: -300, y: 560, z: 2900 } : RING_DEFS[i - 1];
  const dx = def.x - prev.x;
  const dy = def.y - prev.y;
  const dz = def.z - prev.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  return { ...def, dir: [dx / len, dy / len, dz / len], passed: false, flash: 0 };
});

function islandHeight(isle, x, z) {
  const dx = x - isle.x;
  const dz = z - isle.z;
  const d = Math.hypot(dx, dz);
  if (d >= isle.r) return 0;
  const t = 1 - d / isle.r; // 1 at centre, 0 at shore
  if (isle.kind === 'volcano') {
    let h = Math.pow(t, 1.12) * isle.h;
    // Crater bowl carved into the summit.
    if (d < 300) h -= (1 - d / 300) * 205;
    // Radial gullies so the cone is not a perfect lampshade.
    const ang = Math.atan2(dz, dx);
    h += Math.sin(ang * 9 + t * 4) * 16 * t;
    return Math.max(0, h);
  }
  if (isle.kind === 'runway') {
    // A flat-topped island: steep shore, level plateau for the strip.
    return isle.h * smoothstep(0.02, 0.42, t);
  }
  // Rolling hills with a soft dome profile.
  const dome = Math.sin(t * Math.PI * 0.5);
  return dome * dome * isle.h;
}

function terrainHeight(x, z) {
  let h = 0;
  for (const isle of ISLANDS) {
    const ih = islandHeight(isle, x, z);
    if (ih > h) h = ih;
  }
  // Flatten the ground under and around the runway strip.
  const rx = Math.abs(x - RUNWAY.cx);
  const rz = z < RUNWAY.zNorth - 90 ? RUNWAY.zNorth - 90 - z
    : z > RUNWAY.zSouth + 90 ? z - (RUNWAY.zSouth + 90) : 0;
  const runwayDist = Math.hypot(Math.max(0, rx - 90), rz);
  if (runwayDist < 260) {
    const blend = smoothstep(260, 40, runwayDist);
    h = lerp(h, RUNWAY.elevation, blend);
  }
  return h;
}

function overRunway(x, z, margin) {
  return (
    Math.abs(x - RUNWAY.cx) <= RUNWAY.halfWidth + margin &&
    z >= RUNWAY.zNorth - margin &&
    z <= RUNWAY.zSouth + margin
  );
}

// ------------------------------------------------------- seeded decoration

const palms = [];
for (let i = 0; i < 900 && palms.length < 240; i++) {
  const isle = ISLANDS[Math.floor(rng() * ISLANDS.length)];
  const ang = rng() * TAU;
  const dist = Math.sqrt(rng()) * isle.r * 0.92;
  const x = isle.x + Math.cos(ang) * dist;
  const z = isle.z + Math.sin(ang) * dist;
  const h = terrainHeight(x, z);
  if (h > 10 && h < 150 && !overRunway(x, z, 70)) {
    palms.push({ x, y: h, z, size: 20 + rng() * 14, lean: (rng() - 0.5) * 0.5, phase: rng() * TAU });
  }
}

const clouds = [];
for (let i = 0; i < 34; i++) {
  clouds.push({
    x: (rng() - 0.5) * 9000,
    y: 920 + rng() * 520,
    z: (rng() - 0.5) * 9000,
    size: 150 + rng() * 230,
    puffs: 4 + Math.floor(rng() * 4),
    seed: rng() * TAU,
    warm: rng(),
  });
}

const sparkles = [];
for (let i = 0; i < 420; i++) {
  const x = (rng() - 0.5) * 9200;
  const z = (rng() - 0.5) * 9200;
  if (terrainHeight(x, z) < 3) {
    sparkles.push({ x, z, phase: rng() * TAU, size: 5 + rng() * 13 });
  }
}

const boats = [];
for (let i = 0; i < 60 && boats.length < 9; i++) {
  const x = (rng() - 0.5) * 6800;
  const z = (rng() - 0.5) * 6800;
  if (terrainHeight(x, z) < 2) {
    boats.push({ x, z, heading: rng() * TAU, hue: rng() });
  }
}

const houses = [];
for (let i = 0; i < 26; i++) {
  const x = RUNWAY.cx - 330 + rng() * 230;
  const z = RUNWAY.zNorth + 120 + rng() * 760;
  houses.push({ x, y: terrainHeight(x, z), z, w: 22 + rng() * 16, h: 13 + rng() * 10, warm: rng() });
}

const stars = [];
for (let i = 0; i < 130; i++) {
  stars.push({ x: rng() * VIEW_W, y: rng() * 300, r: 0.6 + rng() * 1.3, phase: rng() * TAU });
}

// ------------------------------------------------------------------- state

const START = { x: -300, y: 560, z: 2900, heading: rad(-12) };

const game = {
  mode: 'menu', // menu | flying | paused | crashed | won
  time: 0, // world clock for animation
  missionTime: 0,
  score: 0,
  photos: 0,
  ringIndex: 0,
  fuel: 100,
  message: '',
  messageUntil: 0,
  toast: '',
  toastUntil: 0,
  shake: 0,
  flash: 0,
  endTitle: '',
  endDetail: '',
  muted: false,
  shot: 0,
};

const plane = {
  x: START.x, y: START.y, z: START.z,
  heading: START.heading,
  pitch: 0, // radians, positive = nose up
  bank: 0, // radians, positive = right wing down
  speed: 58, // metres per second
  throttle: 0.68,
  vy: 0,
  onGround: false,
  propAngle: 0,
  prevRingSide: 0,
};

const particles = [];
const keys = new Set();
const pointer = { down: false, x: 0, y: 0, dx: 0, dy: 0 };

function resetFlight() {
  plane.x = START.x;
  plane.y = START.y;
  plane.z = START.z;
  plane.heading = START.heading;
  plane.pitch = 0;
  plane.bank = 0;
  plane.speed = 58;
  plane.throttle = 0.68;
  plane.vy = 0;
  plane.onGround = false;
  plane.prevRingSide = 0;
  game.missionTime = 0;
  game.score = 0;
  game.photos = 0;
  game.ringIndex = 0;
  game.fuel = 100;
  game.shake = 0;
  game.flash = 0;
  for (const ring of rings) {
    ring.passed = false;
    ring.flash = 0;
  }
  particles.length = 0;
  say('Survey started — thread the gold ring, then land at Ember strip.');
}

function say(text) {
  game.message = text;
  game.messageUntil = game.time + 6;
}

function toast(text) {
  game.toast = text;
  game.toastUntil = game.time + 2.6;
}

// ------------------------------------------------------------------- audio

// Tiny WebAudio synth: engine hum follows the throttle, a chime marks a
// ring, a soft thud marks a bad arrival. Created lazily on the first user
// gesture and fully guarded so silence can never break the game.
const audio = {
  ctx: null,
  engineOsc: null,
  engineGain: null,
  engineFilter: null,

  ensure() {
    if (this.ctx || game.muted) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.engineOsc = this.ctx.createOscillator();
      this.engineOsc.type = 'sawtooth';
      this.engineFilter = this.ctx.createBiquadFilter();
      this.engineFilter.type = 'lowpass';
      this.engineFilter.frequency.value = 420;
      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0;
      this.engineOsc.connect(this.engineFilter);
      this.engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.ctx.destination);
      this.engineOsc.start();
    } catch (err) {
      this.ctx = null;
    }
  },

  update() {
    if (!this.ctx || !this.engineOsc) return;
    const flying = game.mode === 'flying' && !game.muted;
    const target = flying ? 0.015 + plane.throttle * 0.05 : 0;
    const t = this.ctx.currentTime;
    this.engineGain.gain.setTargetAtTime(target, t, 0.12);
    this.engineOsc.frequency.setTargetAtTime(52 + plane.throttle * 74 + plane.speed * 0.22, t, 0.12);
    this.engineFilter.frequency.setTargetAtTime(300 + plane.throttle * 620, t, 0.12);
  },

  blip(freqA, freqB, seconds, gain) {
    if (!this.ctx || game.muted) return;
    try {
      const t = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqA, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqB), t + seconds);
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + seconds + 0.02);
    } catch (err) {
      /* audio is decoration only */
    }
  },

  ring() {
    this.blip(880, 1318, 0.34, 0.12);
    setTimeout(() => this.blip(1318, 1760, 0.3, 0.08), 90);
  },

  thud() {
    this.blip(120, 38, 0.55, 0.22);
  },
};

// ------------------------------------------------------------------- input

const PREVENT = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

window.addEventListener('keydown', (event) => {
  if (PREVENT.has(event.code)) event.preventDefault();
  keys.add(event.code);
  audio.ensure();
  if (event.repeat) return;
  if (event.code === 'Enter' || event.code === 'Space') {
    if (game.mode === 'menu' || game.mode === 'crashed' || game.mode === 'won') startFlight();
  }
  if (event.code === 'KeyP' || event.code === 'Escape') {
    if (game.mode === 'flying') game.mode = 'paused';
    else if (game.mode === 'paused') game.mode = 'flying';
  }
  if (event.code === 'KeyM') {
    game.muted = !game.muted;
    toast(game.muted ? 'Sound off' : 'Sound on');
  }
  if (event.code === 'KeyR') {
    if (game.mode !== 'menu') startFlight();
  }
});

window.addEventListener('keyup', (event) => keys.delete(event.code));
window.addEventListener('blur', () => keys.clear());

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * VIEW_W,
    y: ((event.clientY - rect.top) / rect.height) * VIEW_H,
  };
}

canvas.addEventListener('pointerdown', (event) => {
  audio.ensure();
  const p = canvasPoint(event);
  pointer.down = true;
  pointer.x = p.x;
  pointer.y = p.y;
  pointer.dx = 0;
  pointer.dy = 0;
  if (game.mode === 'menu' && insideButton(p, BUTTONS.start)) startFlight();
  if ((game.mode === 'crashed' || game.mode === 'won') && insideButton(p, BUTTONS.again)) startFlight();
  if (game.mode === 'paused' && insideButton(p, BUTTONS.resume)) game.mode = 'flying';
});

canvas.addEventListener('pointermove', (event) => {
  if (!pointer.down) return;
  const p = canvasPoint(event);
  pointer.dx = clamp((p.x - pointer.x) / 220, -1, 1);
  pointer.dy = clamp((p.y - pointer.y) / 220, -1, 1);
});

window.addEventListener('pointerup', () => {
  pointer.down = false;
  pointer.dx = 0;
  pointer.dy = 0;
});

const BUTTONS = {
  start: { x: 92, y: 548, w: 270, h: 58 },
  again: { x: VIEW_W / 2 - 135, y: 492, w: 270, h: 56 },
  resume: { x: VIEW_W / 2 - 135, y: 400, w: 270, h: 56 },
};

function insideButton(p, b) {
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
}

function startFlight() {
  resetFlight();
  game.mode = 'flying';
  audio.ensure();
}

// ----------------------------------------------------------------- physics

function currentRing() {
  return game.ringIndex < rings.length ? rings[game.ringIndex] : null;
}

function spawnParticles(x, y, z, count, color, speed, life, size) {
  for (let i = 0; i < count; i++) {
    const a = rng() * TAU;
    const b = (rng() - 0.5) * 2;
    particles.push({
      x, y, z,
      vx: Math.cos(a) * speed * rng(),
      vy: b * speed * 0.7 + 4,
      vz: Math.sin(a) * speed * rng(),
      born: game.time,
      life: life * (0.6 + rng() * 0.7),
      color,
      size: size * (0.6 + rng() * 0.9),
    });
  }
}

function endFlight(won, title, detail) {
  game.mode = won ? 'won' : 'crashed';
  game.endTitle = title;
  game.endDetail = detail;
  if (!won) {
    game.shake = 14;
    audio.thud();
    spawnParticles(plane.x, plane.y + 4, plane.z, 46, 'rgba(255,150,70,', 26, 1.5, 5);
    spawnParticles(plane.x, plane.y + 6, plane.z, 30, 'rgba(70,70,80,', 13, 2.4, 8);
  }
}

function checkRingCrossing(prevX, prevY, prevZ) {
  const ring = currentRing();
  if (!ring) return;
  const side = (x, y, z) =>
    (x - ring.x) * ring.dir[0] + (y - ring.y) * ring.dir[1] + (z - ring.z) * ring.dir[2];
  const before = side(prevX, prevY, prevZ);
  const after = side(plane.x, plane.y, plane.z);
  if (before === 0 || Math.sign(before) === Math.sign(after)) return;
  // Where the flight path pierced the ring plane, for the centre bonus.
  const t = before / (before - after);
  const px = lerp(prevX, plane.x, t);
  const py = lerp(prevY, plane.y, t);
  const pz = lerp(prevZ, plane.z, t);
  const radial = Math.hypot(px - ring.x, py - ring.y, pz - ring.z);
  if (radial > RING_RADIUS) {
    toast('Missed the gate — circle back through the gold ring');
    return;
  }
  ring.passed = true;
  ring.flash = 1;
  game.photos += 1;
  const centreBonus = Math.round(600 * (1 - radial / RING_RADIUS));
  const gained = 1000 + centreBonus;
  game.score += gained;
  game.flash = 0.55; // camera shutter
  audio.ring();
  spawnParticles(ring.x, ring.y, ring.z, 34, 'rgba(255,205,90,', 30, 1.1, 4);
  game.ringIndex += 1;
  const next = currentRing();
  if (next) {
    toast(`Photo ${game.photos}/6 · ${ring.label} +${gained}`);
    say(`Next: ${next.label}. Follow the gold beacon.`);
  } else {
    toast(`Survey complete · +${gained}`);
    say('All six photos taken. Line up on Ember strip and land gently, heading south.');
  }
}

function updateFlight(dt) {
  game.missionTime += dt;

  // --- controls ---------------------------------------------------------
  let pitchInput = 0;
  let rollInput = 0;
  if (keys.has('ArrowUp')) pitchInput += 1; // up arrow climbs, casual style
  if (keys.has('ArrowDown')) pitchInput -= 1;
  if (keys.has('ArrowLeft') || keys.has('KeyA')) rollInput -= 1;
  if (keys.has('ArrowRight') || keys.has('KeyD')) rollInput += 1;
  if (pointer.down && game.mode === 'flying') {
    rollInput += pointer.dx * 1.4;
    pitchInput += -pointer.dy * 1.4;
  }
  if (keys.has('KeyW') || keys.has('ShiftLeft') || keys.has('ShiftRight')) {
    plane.throttle = clamp(plane.throttle + dt * 0.55, 0, 1);
  }
  if (keys.has('KeyS') || keys.has('ControlLeft') || keys.has('ControlRight')) {
    plane.throttle = clamp(plane.throttle - dt * 0.55, 0, 1);
  }

  const stalled = !plane.onGround && plane.speed < 27;
  const authority = clamp(plane.speed / 46, 0.25, 1);

  if (plane.onGround) {
    // Rolling on the strip: steer with roll keys, lift off with pitch.
    plane.heading += rollInput * dt * 0.35 * clamp(plane.speed / 30, 0, 1);
    plane.bank = lerp(plane.bank, 0, dt * 5);
    plane.pitch = lerp(plane.pitch, 0, dt * 5);
    const accel = plane.throttle * 15 - 3.2 - plane.speed * 0.06;
    plane.speed = Math.max(0, plane.speed + accel * dt);
    if (pitchInput > 0 && plane.speed > 40) {
      plane.onGround = false;
      plane.pitch = rad(9);
      plane.vy = 6;
      toast('Airborne');
    }
  } else {
    const targetBank = clamp(rollInput, -1, 1) * rad(58);
    plane.bank = lerp(plane.bank, targetBank, 1 - Math.exp(-dt * 3.2));
    // Banked wings turn the nose; a little rudder keeps it honest.
    plane.heading = wrapAngle(
      plane.heading + Math.sin(plane.bank) * dt * 0.62 * authority,
    );
    plane.pitch = clamp(
      plane.pitch + pitchInput * dt * rad(42) * authority,
      rad(-34),
      rad(30),
    );
    if (pitchInput === 0) plane.pitch = lerp(plane.pitch, rad(1.5), dt * 0.55);
    if (stalled) plane.pitch = lerp(plane.pitch, rad(-16), dt * 1.6);
  }

  // --- energy -----------------------------------------------------------
  const engineTarget = 16 + plane.throttle * 78;
  if (!plane.onGround) {
    const gravityAlongPath = -Math.sin(plane.pitch) * 21;
    plane.speed += ((engineTarget - plane.speed) * 0.32 + gravityAlongPath) * dt;
    plane.speed = clamp(plane.speed, 9, 118);
  }
  if (game.fuel > 0) {
    game.fuel = Math.max(0, game.fuel - dt * (0.16 + plane.throttle * 0.34));
  } else {
    plane.throttle = Math.max(0, plane.throttle - dt * 0.4);
  }

  // --- move -------------------------------------------------------------
  const prevX = plane.x;
  const prevY = plane.y;
  const prevZ = plane.z;
  const forwardX = Math.sin(plane.heading);
  const forwardZ = -Math.cos(plane.heading);
  if (plane.onGround) {
    plane.x += forwardX * plane.speed * dt;
    plane.z += forwardZ * plane.speed * dt;
    plane.y = RUNWAY.elevation + 6;
    plane.vy = 0;
    if (!overRunway(plane.x, plane.z, 26)) {
      endFlight(false, 'Off the strip', 'The Emberwing ran out of runway and nosed into the grass.');
      return;
    }
    if (plane.speed < 1.5 && plane.throttle < 0.12) {
      if (game.ringIndex >= rings.length) {
        const timeBonus = Math.max(0, Math.round(2400 - game.missionTime * 7));
        const fuelBonus = Math.round(game.fuel * 9);
        game.score += 1500 + timeBonus + fuelBonus;
        endFlight(
          true,
          'Survey complete — welcome home',
          `Six photos delivered. Landing 1500 · time bonus ${timeBonus} · fuel bonus ${fuelBonus}.`,
        );
      } else {
        say('Touchdown, but the survey is unfinished. Throttle up (W), pull up at speed, and finish the rings.');
        plane.throttle = 0.25;
      }
    }
  } else {
    const climb = Math.sin(plane.pitch) * plane.speed;
    const sink = stalled ? 13 : 2.2;
    plane.vy = climb - sink * clamp(1 - plane.speed / 90, 0.25, 1);
    plane.x += forwardX * Math.cos(plane.pitch) * plane.speed * dt;
    plane.z += forwardZ * Math.cos(plane.pitch) * plane.speed * dt;
    plane.y += plane.vy * dt;
    plane.y = Math.min(plane.y, 1600);

    // Soft world edge: a gentle turn back toward the archipelago.
    const distHome = Math.hypot(plane.x, plane.z);
    if (distHome > 4300) {
      const homeHeading = Math.atan2(-plane.x, plane.z);
      plane.heading = wrapAngle(
        plane.heading + clamp(wrapAngle(homeHeading - plane.heading), -dt * 0.5, dt * 0.5),
      );
      if (game.time > game.messageUntil) say('Edge of the survey area — turning back to the islands.');
    }

    checkRingCrossing(prevX, prevY, prevZ);
    if (game.mode !== 'flying') return;

    // --- ground contact -------------------------------------------------
    const ground = terrainHeight(plane.x, plane.z);
    if (plane.y <= ground + 6) {
      const gentle = plane.vy > -9 && plane.speed < 62 && Math.abs(plane.bank) < rad(24);
      if (overRunway(plane.x, plane.z, 4) && gentle) {
        plane.onGround = true;
        plane.y = RUNWAY.elevation + 6;
        plane.pitch = 0;
        plane.bank = 0;
        audio.blip(180, 90, 0.25, 0.1);
        toast(game.ringIndex >= rings.length
          ? 'Touchdown! Roll out and stop to finish.'
          : 'Touchdown on Ember strip.');
        say('Roll out, slow down with S. W to take off again.');
      } else if (ground < 4) {
        plane.y = 6;
        endFlight(false, 'Ditched in the lagoon', 'The sea is beautiful, but it is a terrible runway.');
        return;
      } else {
        plane.y = ground + 6;
        const why = overRunway(plane.x, plane.z, 4)
          ? 'Too fast, too steep, or too banked for the strip. Come in slow, wings level.'
          : 'Terrain does not negotiate. Climb earlier next time.';
        endFlight(false, 'Hard arrival', why);
        return;
      }
    }
  }

  plane.propAngle += dt * (14 + plane.throttle * 46);
  for (const ring of rings) ring.flash = Math.max(0, ring.flash - dt * 0.8);
  game.flash = Math.max(0, game.flash - dt * 1.8);
  game.shake = Math.max(0, game.shake - dt * 26);

  // Exhaust puffs trailing the cowling.
  if (!plane.onGround && Math.random() < 0.55) {
    particles.push({
      x: plane.x - forwardX * 14,
      y: plane.y - 2,
      z: plane.z - forwardZ * 14,
      vx: -forwardX * 9 + (Math.random() - 0.5) * 3,
      vy: 2.5,
      vz: -forwardZ * 9 + (Math.random() - 0.5) * 3,
      born: game.time,
      life: 0.9,
      color: 'rgba(235,240,255,',
      size: 3.2,
    });
  }
}

// -------------------------------------------------------------- projection

// Camera sits behind and above the plane, looking along its heading with
// a softened pitch and bank so the horizon stays readable.
const camera = {
  x: 0, y: 0, z: 0,
  fwd: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0],
};

function updateCamera() {
  const camPitch = plane.pitch * 0.5 - rad(3.5);
  const camRoll = plane.bank * 0.38;
  const back = 118;
  const fx = Math.sin(plane.heading);
  const fz = -Math.cos(plane.heading);
  camera.x = plane.x - fx * back;
  camera.y = plane.y + 34 - Math.sin(plane.pitch) * 40;
  camera.z = plane.z - fz * back;

  const cp = Math.cos(camPitch);
  camera.fwd = [fx * cp, Math.sin(camPitch), fz * cp];
  let right = [Math.cos(plane.heading), 0, Math.sin(plane.heading)];
  let up = [
    right[1] * camera.fwd[2] - right[2] * camera.fwd[1],
    right[2] * camera.fwd[0] - right[0] * camera.fwd[2],
    right[0] * camera.fwd[1] - right[1] * camera.fwd[0],
  ];
  const cr = Math.cos(camRoll);
  const sr = Math.sin(camRoll);
  camera.right = [
    right[0] * cr + up[0] * sr,
    right[1] * cr + up[1] * sr,
    right[2] * cr + up[2] * sr,
  ];
  camera.up = [
    up[0] * cr - right[0] * sr,
    up[1] * cr - right[1] * sr,
    up[2] * cr - right[2] * sr,
  ];
  right = camera.right;
  up = camera.up;
}

function toCamera(x, y, z) {
  const dx = x - camera.x;
  const dy = y - camera.y;
  const dz = z - camera.z;
  return [
    dx * camera.right[0] + dy * camera.right[1] + dz * camera.right[2],
    dx * camera.up[0] + dy * camera.up[1] + dz * camera.up[2],
    dx * camera.fwd[0] + dy * camera.fwd[1] + dz * camera.fwd[2],
  ];
}

function projectCam(c) {
  return {
    x: VIEW_W / 2 + (c[0] / c[2]) * FOCAL,
    y: VIEW_H / 2 - (c[1] / c[2]) * FOCAL,
    z: c[2],
    scale: FOCAL / c[2],
  };
}

function project(x, y, z) {
  const c = toCamera(x, y, z);
  if (c[2] < 10) return null;
  return projectCam(c);
}

// Project a 3D polygon, clipping against a near plane so terrain that
// passes under the camera never wraps across the screen.
function projectPoly(points) {
  let cam = points.map((p) => toCamera(p[0], p[1], p[2]));
  const clipped = [];
  for (let i = 0; i < cam.length; i++) {
    const a = cam[i];
    const b = cam[(i + 1) % cam.length];
    const aIn = a[2] >= 14;
    const bIn = b[2] >= 14;
    if (aIn) clipped.push(a);
    if (aIn !== bIn) {
      const t = (14 - a[2]) / (b[2] - a[2]);
      clipped.push([
        lerp(a[0], b[0], t),
        lerp(a[1], b[1], t),
        14,
      ]);
    }
  }
  cam = clipped;
  if (cam.length < 3) return null;
  return cam.map(projectCam);
}

function fillPoly(points, style) {
  const screen = projectPoly(points);
  if (!screen) return null;
  ctx.beginPath();
  ctx.moveTo(screen[0].x, screen[0].y);
  for (let i = 1; i < screen.length; i++) ctx.lineTo(screen[i].x, screen[i].y);
  ctx.closePath();
  ctx.fillStyle = style;
  ctx.fill();
  return screen;
}

function distToPlane(x, y, z) {
  return Math.hypot(x - plane.x, y - plane.y, z - plane.z);
}

// ------------------------------------------------------------------- sky

function drawSky() {
  const grad = ctx.createLinearGradient(0, 0, 0, VIEW_H);
  grad.addColorStop(0, '#101736');
  grad.addColorStop(0.26, '#27356b');
  grad.addColorStop(0.42, '#6d5288');
  grad.addColorStop(0.52, '#d96f5f');
  grad.addColorStop(0.585, '#f6b26b');
  grad.addColorStop(0.625, '#f9d976');
  grad.addColorStop(0.68, '#7fb2c9');
  grad.addColorStop(1, '#2e6f8e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);

  // Last stars of the night, fading toward the dawn.
  for (const star of stars) {
    const twinkle = 0.35 + 0.3 * Math.sin(game.time * 1.7 + star.phase);
    ctx.fillStyle = `rgba(230,238,255,${twinkle * (1 - star.y / 340)})`;
    ctx.beginPath();
    ctx.arc(star.x, star.y, star.r, 0, TAU);
    ctx.fill();
  }

  // The sun sits low in the east (+x). Project a far point in that
  // direction so it tracks correctly as the plane turns.
  const sun = project(camera.x + 9000, camera.y + 620, camera.z - 1400);
  if (sun && sun.x > -260 && sun.x < VIEW_W + 260 && sun.y > -200 && sun.y < VIEW_H) {
    const glow = ctx.createRadialGradient(sun.x, sun.y, 8, sun.x, sun.y, 340);
    glow.addColorStop(0, 'rgba(255,236,170,0.95)');
    glow.addColorStop(0.18, 'rgba(255,190,110,0.55)');
    glow.addColorStop(1, 'rgba(255,150,90,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(sun.x - 340, sun.y - 340, 680, 680);
    ctx.fillStyle = '#fff3c4';
    ctx.beginPath();
    ctx.arc(sun.x, sun.y, 34, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,214,140,0.9)';
    ctx.beginPath();
    ctx.arc(sun.x, sun.y, 43, 0, TAU);
    ctx.globalAlpha = 0.35;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function drawOcean() {
  // One vast water plane; the gradient is in screen space so the far
  // water melts into the dawn haze.
  // A disc, not a square: no straight far edge can slice the horizon.
  const far = 17000;
  const disc = [];
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * TAU;
    disc.push([camera.x + Math.cos(a) * far, 0, camera.z + Math.sin(a) * far]);
  }
  const screen = projectPoly(disc);
  if (!screen) return;
  const grad = ctx.createLinearGradient(0, VIEW_H * 0.42, 0, VIEW_H);
  grad.addColorStop(0, '#5d93b5');
  grad.addColorStop(0.25, '#3d7ea6');
  grad.addColorStop(0.65, '#1f5d84');
  grad.addColorStop(1, '#14425f');
  ctx.beginPath();
  ctx.moveTo(screen[0].x, screen[0].y);
  for (let i = 1; i < screen.length; i++) ctx.lineTo(screen[i].x, screen[i].y);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Sun glitter and wave sparkle.
  for (const s of sparkles) {
    const d = distToPlane(s.x, 0, s.z);
    if (d > 5200) continue;
    const p = project(s.x, 1.5, s.z);
    if (!p || p.x < -20 || p.x > VIEW_W + 20 || p.y < 0 || p.y > VIEW_H) continue;
    const east = clamp((s.x - plane.x) / 2600 + 0.45, 0, 1);
    const twinkle = 0.5 + 0.5 * Math.sin(game.time * 2.6 + s.phase);
    const alpha = (0.08 + east * 0.5) * twinkle * clamp(1 - d / 5200, 0, 1);
    if (alpha < 0.03) continue;
    const w = Math.max(1.2, s.size * p.scale * 0.55);
    ctx.fillStyle = east > 0.55
      ? `rgba(255,214,150,${alpha})`
      : `rgba(210,240,255,${alpha * 0.8})`;
    ctx.fillRect(p.x - w / 2, p.y, w, Math.max(1, w * 0.16));
  }
}

// ----------------------------------------------------------------- terrain

const TERRAIN_STOPS = [
  [0, 238, 214, 160], // wet sand
  [12, 214, 196, 138], // dry sand
  [38, 120, 164, 92], // shore grass
  [80, 64, 140, 78], // jungle
  [190, 44, 116, 68], // high jungle
  [320, 66, 108, 66], // cloud-forest ridge
  [400, 112, 102, 92], // bare rock
  [540, 82, 74, 82], // volcanic ash
];

function terrainColor(h, slope, variation) {
  // Dawn-lit palette, blended smoothly by height so the low-poly mesh
  // reads as slopes rather than contour bands.
  let r = TERRAIN_STOPS[0][1];
  let g = TERRAIN_STOPS[0][2];
  let b = TERRAIN_STOPS[0][3];
  for (let i = 1; i < TERRAIN_STOPS.length; i++) {
    const [h1, r1, g1, b1] = TERRAIN_STOPS[i];
    if (h <= h1) {
      const [h0, r0, g0, b0] = TERRAIN_STOPS[i - 1];
      const t = clamp((h - h0) / (h1 - h0), 0, 1);
      r = lerp(r0, r1, t);
      g = lerp(g0, g1, t);
      b = lerp(b0, b1, t);
      break;
    }
    r = r1; g = g1; b = b1;
  }
  const shade = clamp(1.05 - slope * 0.5 + (variation - 0.5) * 0.09, 0.58, 1.15);
  // Warm the sun-facing heights a touch.
  const warm = clamp(h / 650, 0, 1) * 14;
  return `rgb(${Math.round(clamp(r * shade + warm, 0, 255))},${Math.round(clamp(g * shade + warm * 0.5, 0, 255))},${Math.round(clamp(b * shade, 0, 255))})`;
}

// Terrain heights on a fixed grid, computed once: the mesh is static,
// so per-frame work is projection and sorting only.
const TERRAIN_STEP = 140;
const TERRAIN_EXTENT = 4620;
const terrainGrid = [];
for (let gx = -TERRAIN_EXTENT; gx <= TERRAIN_EXTENT; gx += TERRAIN_STEP) {
  const column = [];
  for (let gz = -TERRAIN_EXTENT; gz <= TERRAIN_EXTENT; gz += TERRAIN_STEP) {
    column.push(terrainHeight(gx, gz));
  }
  terrainGrid.push(column);
}

function drawTerrain() {
  const step = TERRAIN_STEP;
  const extent = TERRAIN_EXTENT;
  const quads = [];
  for (let ix = 0; ix < terrainGrid.length - 1; ix++) {
    const gx = -extent + ix * step;
    for (let iz = 0; iz < terrainGrid[ix].length - 1; iz++) {
      const gz = -extent + iz * step;
      const cx = gx + step / 2;
      const cz = gz + step / 2;
      if (Math.hypot(cx - camera.x, cz - camera.z) > 6800) continue;
      const h00 = terrainGrid[ix][iz];
      const h10 = terrainGrid[ix + 1][iz];
      const h11 = terrainGrid[ix + 1][iz + 1];
      const h01 = terrainGrid[ix][iz + 1];
      const hMax = Math.max(h00, h10, h11, h01);
      if (hMax < 2.5) continue; // open water, already drawn
      const camC = toCamera(cx, (h00 + h11) / 2, cz);
      if (camC[2] < -step) continue;
      quads.push({
        depth: camC[2],
        points: [
          [gx, h00, gz],
          [gx + step, h10, gz],
          [gx + step, h11, gz + step],
          [gx, h01, gz + step],
        ],
        h: (h00 + h10 + h11 + h01) / 4,
        slope: (hMax - Math.min(h00, h10, h11, h01)) / step,
        variation: hash2(gx, gz),
      });
    }
  }
  quads.sort((a, b) => b.depth - a.depth);
  for (const quad of quads) {
    fillPoly(quad.points, terrainColor(quad.h, quad.slope, quad.variation));
  }

  // Shoreline foam: pale rings where land meets water.
  ctx.lineWidth = 2;
  for (const isle of ISLANDS) {
    const ringPts = [];
    for (let i = 0; i <= 44; i++) {
      const a = (i / 44) * TAU;
      const x = isle.x + Math.cos(a) * isle.r * 0.985;
      const z = isle.z + Math.sin(a) * isle.r * 0.985;
      ringPts.push([x, 2.2, z]);
    }
    for (let i = 0; i < ringPts.length - 1; i++) {
      const a = project(ringPts[i][0], ringPts[i][1], ringPts[i][2]);
      const b = project(ringPts[i + 1][0], ringPts[i + 1][1], ringPts[i + 1][2]);
      if (!a || !b) continue;
      const pulse = 0.25 + 0.18 * Math.sin(game.time * 1.6 + i * 0.7);
      ctx.strokeStyle = `rgba(240,252,255,${pulse})`;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }
}

function drawVolcanoDetails() {
  const craterY = terrainHeight(VOLCANO.x, VOLCANO.z);
  // Glowing lava pool in the crater bowl.
  const lavaPts = [];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * TAU;
    lavaPts.push([
      VOLCANO.x + Math.cos(a) * 150,
      craterY + 26 + Math.sin(a * 3) * 4,
      VOLCANO.z + Math.sin(a) * 150,
    ]);
  }
  const pulse = 0.75 + 0.25 * Math.sin(game.time * 2.2);
  fillPoly(lavaPts, `rgba(255,${Math.round(96 + 40 * pulse)},32,0.95)`);
  const lavaCore = lavaPts.map((p) => [
    VOLCANO.x + (p[0] - VOLCANO.x) * 0.55,
    p[1] + 3,
    VOLCANO.z + (p[2] - VOLCANO.z) * 0.55,
  ]);
  fillPoly(lavaCore, 'rgba(255,196,84,0.95)');

  // Smoke column drifting west on the dawn breeze.
  for (let i = 0; i < 34; i++) {
    const age = (game.time * 0.045 + i / 34) % 1;
    const x = VOLCANO.x - age * 900 + Math.sin(age * 9 + i) * 60;
    const y = craterY + 60 + age * 780;
    const z = VOLCANO.z + Math.cos(age * 7 + i * 1.3) * 70;
    const p = project(x, y, z);
    if (!p) continue;
    const radius = (34 + age * 150) * p.scale;
    if (radius < 2 || radius > 420) continue;
    const alpha = 0.18 * (1 - age) * clamp(age * 6, 0, 1);
    const grad = ctx.createRadialGradient(p.x, p.y, radius * 0.1, p.x, p.y, radius);
    grad.addColorStop(0, `rgba(226,222,230,${alpha})`);
    grad.addColorStop(0.7, `rgba(170,164,180,${alpha * 0.55})`);
    grad.addColorStop(1, 'rgba(160,155,175,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, TAU);
    ctx.fill();
  }
}

function drawRunway() {
  const y = RUNWAY.elevation + 1.2;
  const x0 = RUNWAY.cx - RUNWAY.halfWidth;
  const x1 = RUNWAY.cx + RUNWAY.halfWidth;
  // Apron and strip.
  fillPoly(
    [[x0 - 26, y - 0.4, RUNWAY.zNorth - 40], [x1 + 26, y - 0.4, RUNWAY.zNorth - 40],
     [x1 + 26, y - 0.4, RUNWAY.zSouth + 40], [x0 - 26, y - 0.4, RUNWAY.zSouth + 40]],
    '#8a7f6a',
  );
  fillPoly(
    [[x0, y, RUNWAY.zNorth], [x1, y, RUNWAY.zNorth],
     [x1, y, RUNWAY.zSouth], [x0, y, RUNWAY.zSouth]],
    '#3c414d',
  );
  // Threshold piano keys at both ends.
  for (let i = 0; i < 6; i++) {
    const kx = x0 + 8 + i * ((RUNWAY.halfWidth * 2 - 16) / 6);
    fillPoly([[kx, y + 0.3, RUNWAY.zNorth + 14], [kx + 8, y + 0.3, RUNWAY.zNorth + 14],
      [kx + 8, y + 0.3, RUNWAY.zNorth + 86], [kx, y + 0.3, RUNWAY.zNorth + 86]], '#f4f6f8');
    fillPoly([[kx, y + 0.3, RUNWAY.zSouth - 86], [kx + 8, y + 0.3, RUNWAY.zSouth - 86],
      [kx + 8, y + 0.3, RUNWAY.zSouth - 14], [kx, y + 0.3, RUNWAY.zSouth - 14]], '#f4f6f8');
  }
  // Centreline dashes.
  for (let z = RUNWAY.zNorth + 130; z < RUNWAY.zSouth - 120; z += 96) {
    fillPoly([[RUNWAY.cx - 3.4, y + 0.3, z], [RUNWAY.cx + 3.4, y + 0.3, z],
      [RUNWAY.cx + 3.4, y + 0.3, z + 52], [RUNWAY.cx - 3.4, y + 0.3, z + 52]], '#ffd166');
  }
  // Edge lights, glowing in the dawn.
  for (let z = RUNWAY.zNorth; z <= RUNWAY.zSouth; z += 112) {
    for (const lx of [x0 - 9, x1 + 9]) {
      const p = project(lx, y + 4, z);
      if (!p) continue;
      const r = clamp(3.4 * p.scale, 1.2, 6);
      ctx.fillStyle = 'rgba(255,205,110,0.35)';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.6, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#ffe9b0';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, TAU);
      ctx.fill();
    }
  }
  // Approach chevrons north of the threshold, pointing home.
  for (let i = 0; i < 3; i++) {
    const z = RUNWAY.zNorth - 90 - i * 95;
    const w = 30 + i * 12;
    const a = project(RUNWAY.cx - w, y + 6, z);
    const b = project(RUNWAY.cx, y + 6, z + 44);
    const c = project(RUNWAY.cx + w, y + 6, z);
    if (!a || !b || !c) continue;
    ctx.strokeStyle = `rgba(120,255,190,${0.75 - i * 0.18})`;
    ctx.lineWidth = clamp(4 * a.scale, 1.5, 6);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.stroke();
  }
}

function drawVillageAndBoats() {
  // Houses west of the strip, windows still lit.
  const sorted = [...houses].sort(
    (a, b) => distToPlane(b.x, b.y, b.z) - distToPlane(a.x, a.y, a.z),
  );
  for (const house of sorted) {
    const d = distToPlane(house.x, house.y, house.z);
    if (d > 3400) continue;
    const base = project(house.x, house.y, house.z);
    const top = project(house.x, house.y + house.h, house.z);
    if (!base || !top) continue;
    const w = house.w * base.scale;
    const hgt = base.y - top.y;
    if (w < 2) continue;
    ctx.fillStyle = house.warm > 0.5 ? '#e8dcc8' : '#d9c6ae';
    ctx.fillRect(base.x - w / 2, top.y, w, hgt);
    ctx.fillStyle = '#a34a3a';
    ctx.beginPath();
    ctx.moveTo(base.x - w * 0.62, top.y);
    ctx.lineTo(base.x, top.y - hgt * 0.55);
    ctx.lineTo(base.x + w * 0.62, top.y);
    ctx.closePath();
    ctx.fill();
    if (w > 9) {
      ctx.fillStyle = 'rgba(255,205,110,0.95)';
      ctx.fillRect(base.x - w * 0.28, top.y + hgt * 0.35, w * 0.18, hgt * 0.3);
      ctx.fillRect(base.x + w * 0.12, top.y + hgt * 0.35, w * 0.18, hgt * 0.3);
    }
  }

  // Lighthouse on the runway island's north point.
  const lhX = RUNWAY.cx - 420;
  const lhZ = RUNWAY.zNorth - 260;
  const lhY = terrainHeight(lhX, lhZ);
  const lhBase = project(lhX, lhY, lhZ);
  const lhTop = project(lhX, lhY + 92, lhZ);
  if (lhBase && lhTop) {
    const w = Math.max(3, 15 * lhBase.scale);
    for (let i = 0; i < 4; i++) {
      const y0 = lerp(lhBase.y, lhTop.y, i / 4);
      const y1 = lerp(lhBase.y, lhTop.y, (i + 1) / 4);
      ctx.fillStyle = i % 2 === 0 ? '#f2ede2' : '#c94f42';
      ctx.fillRect(lhBase.x - w / 2 + i * 0.4, y1, w - i * 0.8, y0 - y1);
    }
    const beam = 0.5 + 0.5 * Math.sin(game.time * 1.4);
    ctx.fillStyle = `rgba(255,240,180,${0.35 + beam * 0.5})`;
    ctx.beginPath();
    ctx.arc(lhTop.x, lhTop.y - 4, Math.max(3, w * 0.55), 0, TAU);
    ctx.fill();
  }

  // Fishing boats with lateen sails, bobbing on the lagoon.
  for (const boat of boats) {
    const d = distToPlane(boat.x, 0, boat.z);
    if (d > 3800) continue;
    const bob = Math.sin(game.time * 1.3 + boat.x * 0.01) * 1.6;
    const p = project(boat.x, 3 + bob, boat.z);
    if (!p) continue;
    const s = p.scale;
    if (s < 0.02) continue;
    ctx.fillStyle = boat.hue > 0.5 ? '#7a4a32' : '#5d6e7e';
    ctx.beginPath();
    ctx.moveTo(p.x - 26 * s, p.y);
    ctx.lineTo(p.x + 26 * s, p.y);
    ctx.lineTo(p.x + 16 * s, p.y + 9 * s);
    ctx.lineTo(p.x - 16 * s, p.y + 9 * s);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#4a3626';
    ctx.lineWidth = Math.max(1, 2 * s);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x, p.y - 44 * s);
    ctx.stroke();
    ctx.fillStyle = 'rgba(250,244,226,0.94)';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - 44 * s);
    ctx.lineTo(p.x + 30 * s, p.y - 4 * s);
    ctx.lineTo(p.x, p.y - 4 * s);
    ctx.closePath();
    ctx.fill();
  }
}

function drawPalms() {
  const visible = palms
    .filter((palm) => distToPlane(palm.x, palm.y, palm.z) < 2700)
    .sort((a, b) => distToPlane(b.x, b.y, b.z) - distToPlane(a.x, a.y, a.z));
  for (const palm of visible) {
    const base = project(palm.x, palm.y, palm.z);
    if (!base) continue;
    const sway = Math.sin(game.time * 1.1 + palm.phase) * 0.06;
    const topX = palm.x + (palm.lean + sway) * palm.size;
    const top = project(topX, palm.y + palm.size, palm.z);
    if (!top) continue;
    const s = base.scale;
    ctx.strokeStyle = '#6d4c2f';
    ctx.lineWidth = clamp(2.6 * s, 0.8, 4);
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.quadraticCurveTo(
      (base.x + top.x) / 2 + 4 * s, (base.y + top.y) / 2,
      top.x, top.y,
    );
    ctx.stroke();
    ctx.strokeStyle = 'rgba(34,110,58,0.92)';
    ctx.lineWidth = clamp(2 * s, 0.7, 3);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * TAU + palm.phase;
      const fx = top.x + Math.cos(a) * palm.size * 0.72 * s;
      const fy = top.y + Math.sin(a) * palm.size * 0.2 * s + palm.size * 0.3 * s;
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      ctx.quadraticCurveTo(
        top.x + Math.cos(a) * palm.size * 0.5 * s,
        top.y - palm.size * 0.22 * s,
        fx, fy,
      );
      ctx.stroke();
    }
  }
}

function drawClouds() {
  const sorted = [...clouds].sort(
    (a, b) => distToPlane(b.x, b.y, b.z) - distToPlane(a.x, a.y, a.z),
  );
  for (const cloud of sorted) {
    const driftX = cloud.x + ((game.time * 7) % 9000) - 4500;
    const p = project(driftX, cloud.y, cloud.z);
    if (!p || p.x < -500 || p.x > VIEW_W + 500 || p.y < -260 || p.y > VIEW_H) continue;
    const baseR = cloud.size * p.scale;
    if (baseR < 6) continue;
    for (let i = 0; i < cloud.puffs; i++) {
      const off = (i - (cloud.puffs - 1) / 2) * baseR * 0.52;
      const r = baseR * (0.42 + 0.3 * Math.abs(Math.sin(cloud.seed + i * 1.7)));
      const cx = p.x + off;
      const cy = p.y + Math.sin(cloud.seed + i * 2.3) * baseR * 0.12;
      const grad = ctx.createRadialGradient(cx, cy - r * 0.25, r * 0.1, cx, cy, r);
      const warm = cloud.warm;
      grad.addColorStop(0, `rgba(255,${Math.round(226 - warm * 30)},${Math.round(214 - warm * 60)},0.2)`);
      grad.addColorStop(0.65, 'rgba(232,214,232,0.09)');
      grad.addColorStop(1, 'rgba(220,205,235,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.fill();
    }
  }
}

// ------------------------------------------------------------------- rings

function ringPoint(ring, angle) {
  // Two axes spanning the ring plane, perpendicular to its direction.
  const d = ring.dir;
  let ux = -d[2];
  let uz = d[0];
  const ul = Math.hypot(ux, uz) || 1;
  ux /= ul;
  uz /= ul;
  let vx = d[1] * uz - d[2] * 0;
  let vy = d[2] * ux - d[0] * uz;
  let vz = d[0] * 0 - d[1] * ux;
  if (vy < 0) { vx = -vx; vy = -vy; vz = -vz; } // badge side is always up
  const c = Math.cos(angle) * RING_RADIUS;
  const s = Math.sin(angle) * RING_RADIUS;
  return [
    ring.x + ux * c + vx * s,
    ring.y + vy * s,
    ring.z + uz * c + vz * s,
  ];
}

function drawRings() {
  const ordered = rings
    .map((ring, i) => ({ ring, i, d: distToPlane(ring.x, ring.y, ring.z) }))
    .sort((a, b) => b.d - a.d);
  for (const { ring, i } of ordered) {
    const isNext = i === game.ringIndex && game.mode !== 'menu';
    const isMenuNext = game.mode === 'menu' && i === 0;
    const active = isNext || isMenuNext;
    const centre = project(ring.x, ring.y, ring.z);
    if (!centre) continue;

    // Light beacon column so the active gate reads from far away.
    if (active) {
      const groundY = Math.max(0, terrainHeight(ring.x, ring.z));
      const base = project(ring.x, groundY, ring.z);
      if (base) {
        const grad = ctx.createLinearGradient(0, centre.y, 0, base.y);
        grad.addColorStop(0, 'rgba(255,205,90,0.1)');
        grad.addColorStop(1, 'rgba(255,205,90,0)');
        ctx.fillStyle = grad;
        const w = clamp(18 * centre.scale, 2, 28);
        ctx.fillRect(centre.x - w / 2, centre.y, w, base.y - centre.y);
      }
    }

    const points = [];
    for (let k = 0; k <= 42; k++) {
      const p3 = ringPoint(ring, (k / 42) * TAU);
      points.push(project(p3[0], p3[1], p3[2]));
    }
    if (points.some((p) => !p)) continue;

    // Translucent disc inside the gate.
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const p of points) ctx.lineTo(p.x, p.y);
    ctx.closePath();
    if (active) ctx.fillStyle = `rgba(255,205,90,${0.13 + 0.05 * Math.sin(game.time * 4)})`;
    else if (ring.passed) ctx.fillStyle = 'rgba(110,255,175,0.07)';
    else ctx.fillStyle = 'rgba(120,220,255,0.05)';
    ctx.fill();

    // Glowing rim, drawn in three passes: halo, body, hot core.
    const pulse = active ? 1 + 0.16 * Math.sin(game.time * 4.2) : 1;
    const rimWidth = clamp(7.5 * centre.scale, 1.6, 15) * pulse;
    const passes = active
      ? [[rimWidth * 2.7, 'rgba(255,170,60,0.28)'], [rimWidth, '#ffb340'], [rimWidth * 0.42, '#fff3c4']]
      : ring.passed
        ? [[rimWidth * 1.8, 'rgba(90,255,170,0.18)'], [rimWidth * 0.7, 'rgba(110,255,175,0.75)']]
        : [[rimWidth * 1.8, 'rgba(110,210,255,0.14)'], [rimWidth * 0.7, 'rgba(140,225,255,0.62)']];
    for (const [width, style] of passes) {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (const p of points) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.stroke();
    }

    // Orbiting sparks on the active gate.
    if (active) {
      for (let k = 0; k < 10; k++) {
        const a = game.time * 1.9 + (k / 10) * TAU;
        const p3 = ringPoint(ring, a);
        const p = project(p3[0], p3[1], p3[2]);
        if (!p) continue;
        ctx.fillStyle = 'rgba(255,240,190,0.95)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, clamp(3.4 * p.scale, 1.2, 5), 0, TAU);
        ctx.fill();
      }
    }

    // Number badge at the top of the gate.
    const top3 = ringPoint(ring, Math.PI / 2);
    const top = project(top3[0], top3[1] + 16, top3[2]);
    if (top && centre.scale > 0.05) {
      const r = clamp(17 * centre.scale, 8, 21);
      ctx.fillStyle = active ? '#ffb340' : ring.passed ? '#2f9e6e' : 'rgba(40,70,110,0.85)';
      ctx.beginPath();
      ctx.arc(top.x, top.y, r, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = active ? '#3a2403' : '#ffffff';
      ctx.font = `700 ${Math.round(r * 1.15)}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ring.passed ? '✓' : String(i + 1), top.x, top.y + 1);
    }
  }
}

function drawParticles() {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    const age = game.time - p.born;
    if (age > p.life) {
      particles.splice(i, 1);
      continue;
    }
    const x = p.x + p.vx * age;
    const y = p.y + p.vy * age;
    const z = p.z + p.vz * age;
    const screen = project(x, y, z);
    if (!screen) continue;
    const fade = 1 - age / p.life;
    ctx.fillStyle = `${p.color}${(fade * 0.75).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(screen.x, screen.y, Math.max(1, p.size * screen.scale * (1 + age)), 0, TAU);
    ctx.fill();
  }
}

// ------------------------------------------------------------------- plane

function drawPlaneShadow() {
  const ground = Math.max(0, terrainHeight(plane.x, plane.z));
  const heightAbove = plane.y - ground;
  if (heightAbove > 620) return;
  const p = project(plane.x, ground + 2, plane.z);
  if (!p) return;
  const alpha = clamp(0.42 - heightAbove / 1600, 0.05, 0.42);
  const w = clamp(64 * p.scale, 8, 130);
  ctx.fillStyle = `rgba(10,24,34,${alpha})`;
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, w, w * 0.3, 0, 0, TAU);
  ctx.fill();
}

// The Emberwing herself, drawn in chase view: a high-wing survey plane in
// ember orange and deep teal, banking and pitching with the flight model.
function drawPlane() {
  const cx = VIEW_W / 2;
  const cy = VIEW_H * 0.585 - plane.pitch * 130;
  const scale = 1.28;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(plane.bank * 0.82);
  ctx.scale(scale, scale);

  const wingSpan = 252;
  const dihedral = 17;

  // Tailplane and fin, behind the fuselage.
  ctx.fillStyle = '#0f5e63';
  ctx.beginPath();
  ctx.moveTo(-72, 30);
  ctx.lineTo(72, 30);
  ctx.lineTo(56, 46);
  ctx.lineTo(-56, 46);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#e86a33';
  ctx.beginPath();
  ctx.moveTo(-7, 34);
  ctx.lineTo(0, -26);
  ctx.lineTo(9, 34);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#fff3c4';
  ctx.beginPath();
  ctx.moveTo(-3.4, 6);
  ctx.lineTo(0, -22);
  ctx.lineTo(4.4, 6);
  ctx.closePath();
  ctx.fill();

  // Main wing with aileron shading and ember tips.
  const wingGrad = ctx.createLinearGradient(-wingSpan / 2, 0, wingSpan / 2, 0);
  wingGrad.addColorStop(0, '#0d4f57');
  wingGrad.addColorStop(0.5, '#12808a');
  wingGrad.addColorStop(1, '#0d4f57');
  ctx.fillStyle = wingGrad;
  ctx.beginPath();
  ctx.moveTo(-wingSpan / 2, -dihedral);
  ctx.lineTo(-30, -14);
  ctx.lineTo(30, -14);
  ctx.lineTo(wingSpan / 2, -dihedral);
  ctx.lineTo(wingSpan / 2 - 14, 4);
  ctx.lineTo(26, 12);
  ctx.lineTo(-26, 12);
  ctx.lineTo(-wingSpan / 2 + 14, 4);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(6,40,46,0.55)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // Wing stripes and registration marks.
  for (const side of [-1, 1]) {
    ctx.fillStyle = '#e86a33';
    ctx.beginPath();
    ctx.moveTo(side * (wingSpan / 2 - 34), -dihedral + 3);
    ctx.lineTo(side * (wingSpan / 2 - 6), -dihedral + 1);
    ctx.lineTo(side * (wingSpan / 2 - 17), 3);
    ctx.lineTo(side * (wingSpan / 2 - 42), 4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255,243,196,0.92)';
    ctx.font = '700 13px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(side < 0 ? 'EMBER' : 'EW-06', side * 76, -4);
  }
  // Wing struts down to the fuselage.
  ctx.strokeStyle = '#0b3f45';
  ctx.lineWidth = 4;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 82, -6);
    ctx.lineTo(side * 17, 34);
    ctx.stroke();
  }

  // Fuselage: tapered body with a warm belly in the dawn light.
  const bodyGrad = ctx.createLinearGradient(0, -34, 0, 52);
  bodyGrad.addColorStop(0, '#f4f1e6');
  bodyGrad.addColorStop(0.45, '#e86a33');
  bodyGrad.addColorStop(1, '#b34a24');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(0, -52);
  ctx.bezierCurveTo(24, -44, 30, -8, 25, 26);
  ctx.bezierCurveTo(21, 48, 10, 58, 0, 58);
  ctx.bezierCurveTo(-10, 58, -21, 48, -25, 26);
  ctx.bezierCurveTo(-30, -8, -24, -44, 0, -52);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(90,38,16,0.5)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // Teal cheatline along the body.
  ctx.fillStyle = '#0f6b72';
  ctx.beginPath();
  ctx.moveTo(-25, 18);
  ctx.quadraticCurveTo(0, 30, 25, 18);
  ctx.lineTo(23, 30);
  ctx.quadraticCurveTo(0, 42, -23, 30);
  ctx.closePath();
  ctx.fill();

  // Canopy glass with a dawn reflection.
  const glassGrad = ctx.createLinearGradient(-16, -46, 16, -6);
  glassGrad.addColorStop(0, '#bfe9ff');
  glassGrad.addColorStop(0.5, '#3d7ea6');
  glassGrad.addColorStop(1, '#173d5c');
  ctx.fillStyle = glassGrad;
  ctx.beginPath();
  ctx.moveTo(0, -48);
  ctx.bezierCurveTo(15, -44, 19, -24, 16, -6);
  ctx.quadraticCurveTo(0, 2, -16, -6);
  ctx.bezierCurveTo(-19, -24, -15, -44, 0, -48);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.beginPath();
  ctx.ellipse(-6, -32, 4.6, 11, 0.35, 0, TAU);
  ctx.fill();
  // Pilot silhouette.
  ctx.fillStyle = 'rgba(20,26,40,0.85)';
  ctx.beginPath();
  ctx.arc(0, -20, 6.4, 0, TAU);
  ctx.fill();
  ctx.fillRect(-7, -15, 14, 10);

  // Fixed landing gear with wheel spats.
  ctx.strokeStyle = '#26313d';
  ctx.lineWidth = 4.4;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 14, 38);
    ctx.lineTo(side * 30, 62);
    ctx.stroke();
    ctx.fillStyle = '#e86a33';
    ctx.beginPath();
    ctx.ellipse(side * 32, 66, 9, 13, side * 0.18, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#1c242e';
    ctx.beginPath();
    ctx.ellipse(side * 32, 71, 6.4, 8.4, side * 0.18, 0, TAU);
    ctx.fill();
  }

  // Propeller: translucent disc plus two blurred blades.
  const propY = -54;
  ctx.fillStyle = 'rgba(30,36,48,0.16)';
  ctx.beginPath();
  ctx.ellipse(0, propY, 47, 11, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(240,246,255,0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(0, propY, 47, 11, 0, 0, TAU);
  ctx.stroke();
  for (let i = 0; i < 2; i++) {
    const a = plane.propAngle + i * Math.PI;
    const bx = Math.cos(a) * 44;
    const by = Math.sin(a) * 12;
    ctx.strokeStyle = 'rgba(38,30,24,0.88)';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-bx * 0.16, propY - by * 0.16);
    ctx.lineTo(bx, propY + by);
    ctx.stroke();
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(bx * 0.86, propY + by * 0.86);
    ctx.lineTo(bx, propY + by);
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  // Spinner.
  ctx.fillStyle = '#0f5e63';
  ctx.beginPath();
  ctx.ellipse(0, propY, 9, 7, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.beginPath();
  ctx.ellipse(-3, propY - 2, 3, 2, 0, 0, TAU);
  ctx.fill();

  // Navigation lights: red port, green starboard, white tail strobe.
  const blink = (game.time % 1.4) < 0.12;
  const lights = [
    [-wingSpan / 2 + 4, -dihedral + 2, '#ff4d4d'],
    [wingSpan / 2 - 4, -dihedral + 2, '#3dff7a'],
    [0, 40, blink ? '#ffffff' : 'rgba(255,255,255,0.35)'],
  ];
  for (const [lx, ly, color] of lights) {
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    ctx.arc(lx, ly, 9, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(lx, ly, 3.6, 0, TAU);
    ctx.fill();
  }

  ctx.restore();
}

// --------------------------------------------------------------------- HUD

function panel(x, y, w, h, radius, fill, stroke) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
}

function hudText(text, x, y, size, color, align, weight) {
  ctx.font = `${weight || 600} ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function drawCompassStrip() {
  const w = 430;
  const x = VIEW_W / 2 - w / 2;
  const y = 16;
  panel(x, y, w, 44, 12, 'rgba(10,16,32,0.62)', 'rgba(160,200,255,0.35)');
  const heading = headingDeg(plane.heading);
  const pxPerDeg = w / 110;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + 6, y + 4, w - 12, 36, 9);
  ctx.clip();
  // Ticks sit on absolute compass values, not on offsets from the
  // current heading, so N/E/S/W always appear when they are in range.
  const firstValue = Math.floor((heading - 70) / 5) * 5;
  for (let raw = firstValue; raw <= heading + 70; raw += 5) {
    let value = raw % 360;
    if (value < 0) value += 360;
    const offset = raw - heading;
    const tx = VIEW_W / 2 + offset * pxPerDeg;
    const major = value % 30 === 0;
    ctx.strokeStyle = major ? 'rgba(255,243,196,0.95)' : 'rgba(190,215,255,0.55)';
    ctx.lineWidth = major ? 2.2 : 1.2;
    ctx.beginPath();
    ctx.moveTo(tx, y + (major ? 12 : 17));
    ctx.lineTo(tx, y + 26);
    ctx.stroke();
    if (major) {
      const label = value === 0 ? 'N' : value === 90 ? 'E' : value === 180 ? 'S'
        : value === 270 ? 'W' : String(value / 10);
      hudText(label, tx, y + 35, 13, value % 90 === 0 ? '#ffd166' : '#dbe9ff', 'center', 700);
    }
  }
  // Bearing bug for the next ring (or the runway).
  const target = currentRing() || { x: RUNWAY.cx, z: RUNWAY.zNorth };
  const bearing = headingDeg(Math.atan2(target.x - plane.x, -(target.z - plane.z)));
  let rel = bearing - heading;
  if (rel > 180) rel -= 360;
  if (rel < -180) rel += 360;
  if (Math.abs(rel) <= 55) {
    const bx = VIEW_W / 2 + rel * pxPerDeg;
    ctx.fillStyle = '#ffb340';
    ctx.beginPath();
    ctx.moveTo(bx, y + 6);
    ctx.lineTo(bx - 6, y + 15);
    ctx.lineTo(bx + 6, y + 15);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  // Centre caret and digital heading.
  ctx.fillStyle = '#ffb340';
  ctx.beginPath();
  ctx.moveTo(VIEW_W / 2, y + 44);
  ctx.lineTo(VIEW_W / 2 - 8, y + 32);
  ctx.lineTo(VIEW_W / 2 + 8, y + 32);
  ctx.closePath();
  ctx.fill();
  panel(VIEW_W / 2 - 44, y + 46, 88, 26, 8, 'rgba(10,16,32,0.72)', 'rgba(255,179,64,0.55)');
  hudText(`HDG ${pad3(heading)}°`, VIEW_W / 2, y + 59, 15, '#ffe9b0', 'center', 800);
}

function drawTape(x, y, w, h, value, step, label, unit, dangerBelow) {
  panel(x, y, w, h, 12, 'rgba(10,16,32,0.58)', 'rgba(160,200,255,0.3)');
  hudText(label, x + w / 2, y + 17, 11, '#9fc3e8', 'center', 800);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + 4, y + 28, w - 8, h - 58, 8);
  ctx.clip();
  const centreY = y + h / 2 + 8;
  const pxPerUnit = (h - 70) / (step * 6);
  const firstTick = Math.floor((value - step * 3.4) / step) * step;
  for (let v = firstTick; v <= value + step * 3.4; v += step) {
    if (v < 0) continue;
    const ty = centreY - (v - value) * pxPerUnit;
    ctx.strokeStyle = 'rgba(200,225,255,0.7)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x + w - 20, ty);
    ctx.lineTo(x + w - 8, ty);
    ctx.stroke();
    hudText(String(Math.round(v)), x + w - 25, ty, 12, '#dbe9ff', 'right', 600);
  }
  ctx.restore();
  const danger = dangerBelow !== null && value < dangerBelow;
  panel(x + 6, y + h / 2 - 7, w - 12, 32, 8,
    danger ? 'rgba(150,30,26,0.88)' : 'rgba(16,42,66,0.92)',
    danger ? '#ff8a7a' : 'rgba(120,220,255,0.6)');
  hudText(`${Math.round(value)}`, x + w / 2 - 8, y + h / 2 + 9, 19, '#ffffff', 'center', 800);
  hudText(unit, x + w - 16, y + h / 2 + 11, 10, '#bfe0ff', 'center', 700);
}

function drawAttitude(cx, cy, r) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate(-plane.bank);
  const pitchOffset = clamp(deg(plane.pitch) * 1.55, -r, r);
  ctx.fillStyle = '#3d7ea6';
  ctx.fillRect(-r * 1.5, -r * 1.5 + pitchOffset, r * 3, r * 1.5);
  ctx.fillStyle = '#8a5a34';
  ctx.fillRect(-r * 1.5, pitchOffset, r * 3, r * 1.5);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-r * 1.5, pitchOffset - 1.2, r * 3, 2.4);
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 1.6;
  for (const ladder of [-20, -10, 10, 20]) {
    const ly = pitchOffset - ladder * 1.55;
    const half = ladder % 20 === 0 ? r * 0.42 : r * 0.28;
    ctx.beginPath();
    ctx.moveTo(-half, ly);
    ctx.lineTo(half, ly);
    ctx.stroke();
  }
  ctx.restore();
  // Fixed aircraft symbol and bezel.
  ctx.strokeStyle = '#ffd166';
  ctx.lineWidth = 3.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.62, cy);
  ctx.lineTo(cx - r * 0.2, cy);
  ctx.lineTo(cx - r * 0.2, cy + r * 0.14);
  ctx.moveTo(cx + r * 0.62, cy);
  ctx.lineTo(cx + r * 0.2, cy);
  ctx.lineTo(cx + r * 0.2, cy + r * 0.14);
  ctx.stroke();
  ctx.lineCap = 'butt';
  ctx.fillStyle = '#ffd166';
  ctx.beginPath();
  ctx.arc(cx, cy, 3.2, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(190,220,255,0.8)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.stroke();
  hudText('ATTITUDE', cx, cy + r + 13, 10, '#9fc3e8', 'center', 800);
}

function drawAltimeter(cx, cy, r) {
  ctx.fillStyle = '#101a2c';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(190,220,255,0.8)';
  ctx.lineWidth = 2.4;
  ctx.stroke();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU - Math.PI / 2;
    const inner = i % 5 === 0 ? r * 0.72 : r * 0.8;
    ctx.strokeStyle = '#dbe9ff';
    ctx.lineWidth = i % 5 === 0 ? 2.6 : 1.6;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92);
    ctx.stroke();
    hudText(String(i), cx + Math.cos(a) * r * 0.58, cy + Math.sin(a) * r * 0.58, 12, '#dbe9ff', 'center', 700);
  }
  const altitude = Math.max(0, plane.y);
  const needleA = ((altitude % 1000) / 1000) * TAU - Math.PI / 2;
  ctx.strokeStyle = '#ffd166';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(needleA) * r * 0.84, cy + Math.sin(needleA) * r * 0.84);
  ctx.stroke();
  ctx.lineCap = 'butt';
  ctx.fillStyle = '#ffd166';
  ctx.beginPath();
  ctx.arc(cx, cy, 4, 0, TAU);
  ctx.fill();
  panel(cx - 27, cy + r * 0.3, 54, 19, 6, 'rgba(8,14,28,0.88)', 'rgba(255,209,102,0.5)');
  hudText(`${Math.round(altitude)} m`, cx, cy + r * 0.3 + 10, 12, '#ffe9b0', 'center', 800);
  hudText('ALTIMETER', cx, cy + r + 13, 10, '#9fc3e8', 'center', 800);
}

function drawGauge(x, y, w, label, fraction, color, text) {
  hudText(label, x, y - 11, 10, '#9fc3e8', 'left', 800);
  panel(x, y, w, 15, 7, 'rgba(8,14,28,0.85)', 'rgba(160,200,255,0.35)');
  const fillW = Math.max(0, (w - 4) * clamp(fraction, 0, 1));
  if (fillW > 2) {
    ctx.beginPath();
    ctx.roundRect(x + 2, y + 2, fillW, 11, 5);
    ctx.fillStyle = color;
    ctx.fill();
  }
  hudText(text, x + w + 9, y + 8, 13, '#ffffff', 'left', 800);
}

function drawMinimap(x, y, size) {
  panel(x, y, size, size, 14, 'rgba(8,20,38,0.78)', 'rgba(160,200,255,0.4)');
  const world = 7600;
  const map = (wx, wz) => [
    x + ((wx + world / 2) / world) * size,
    y + ((wz + world / 2) / world) * size,
  ];
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + 3, y + 3, size - 6, size - 6, 11);
  ctx.clip();
  ctx.fillStyle = 'rgba(24,74,110,0.85)';
  ctx.fillRect(x, y, size, size);
  for (const isle of ISLANDS) {
    const [ix, iy] = map(isle.x, isle.z);
    const ir = (isle.r / world) * size * 0.8;
    ctx.fillStyle = isle.kind === 'volcano' ? '#7d7468' : '#3f7d52';
    ctx.beginPath();
    ctx.arc(ix, iy, ir, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(238,214,160,0.8)';
    ctx.beginPath();
    ctx.arc(ix, iy, ir, 0, TAU);
    ctx.globalAlpha = 0.25;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  // Route line through the rings to the strip.
  ctx.strokeStyle = 'rgba(255,209,102,0.75)';
  ctx.lineWidth = 1.8;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  rings.forEach((ring, i) => {
    const [rx, ry] = map(ring.x, ring.z);
    if (i === 0) ctx.moveTo(rx, ry);
    else ctx.lineTo(rx, ry);
  });
  const [stripX, stripY] = map(RUNWAY.cx, RUNWAY.cz);
  ctx.lineTo(stripX, stripY);
  ctx.stroke();
  ctx.setLineDash([]);
  rings.forEach((ring, i) => {
    const [rx, ry] = map(ring.x, ring.z);
    ctx.fillStyle = ring.passed ? '#57e6a3' : i === game.ringIndex ? '#ffb340' : '#8fd8ff';
    ctx.beginPath();
    ctx.arc(rx, ry, i === game.ringIndex ? 6 : 4.4, 0, TAU);
    ctx.fill();
    hudText(String(i + 1), rx, ry + 0.5, 8, '#10233a', 'center', 900);
  });
  // Runway marker.
  ctx.fillStyle = '#f4f6f8';
  ctx.fillRect(stripX - 3, stripY - 11, 6, 22);
  hudText('RWY', stripX - 10, stripY, 9, '#ffffff', 'right', 800);
  // The plane, rotated to heading.
  const [px, py] = map(plane.x, plane.z);
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(plane.heading);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#e86a33';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, -10);
  ctx.lineTo(7, 8);
  ctx.lineTo(0, 4);
  ctx.lineTo(-7, 8);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  ctx.restore();
  hudText('N', x + size - 15, y + 15, 13, '#ffd166', 'center', 900);
  hudText('ROUTE', x + 12, y + 15, 10, '#bfe0ff', 'left', 800);
}

function drawCockpit() {
  const panelY = VIEW_H - 128;
  const grad = ctx.createLinearGradient(0, panelY, 0, VIEW_H);
  grad.addColorStop(0, 'rgba(13,20,38,0.86)');
  grad.addColorStop(1, 'rgba(7,11,24,0.94)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, VIEW_H);
  ctx.lineTo(0, panelY + 26);
  ctx.quadraticCurveTo(VIEW_W / 2, panelY - 22, VIEW_W, panelY + 26);
  ctx.lineTo(VIEW_W, VIEW_H);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,179,64,0.4)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, panelY + 26);
  ctx.quadraticCurveTo(VIEW_W / 2, panelY - 22, VIEW_W, panelY + 26);
  ctx.stroke();

  drawAttitude(468, panelY + 58, 44);
  drawAltimeter(592, panelY + 58, 44);

  // Vertical speed needle beside the altimeter.
  const vsX = 668;
  const vsY = panelY + 58;
  ctx.fillStyle = '#101a2c';
  ctx.beginPath();
  ctx.arc(vsX, vsY, 34, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(190,220,255,0.8)';
  ctx.lineWidth = 2.2;
  ctx.stroke();
  hudText('V/S', vsX, vsY - 18, 10, '#9fc3e8', 'center', 800);
  const vsAngle = clamp(plane.vy / 26, -1, 1) * rad(115);
  ctx.strokeStyle = plane.vy < -9 ? '#ff8a7a' : '#57e6a3';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(vsX, vsY + 6);
  ctx.lineTo(vsX + Math.sin(vsAngle) * 25, vsY + 6 - Math.cos(vsAngle) * 25);
  ctx.stroke();
  ctx.lineCap = 'butt';
  hudText(`${plane.vy >= 0 ? '+' : ''}${plane.vy.toFixed(0)} m/s`, vsX, vsY + 21, 11, '#ffffff', 'center', 700);

  // Fuel and throttle.
  const fuelColor = game.fuel < 22 ? '#ff6b57' : game.fuel < 45 ? '#ffb340' : '#57e6a3';
  drawGauge(742, panelY + 34, 168, 'FUEL', game.fuel / 100, fuelColor, `${Math.round(game.fuel)}%`);
  drawGauge(742, panelY + 76, 168, 'THROTTLE  (W / S)', plane.throttle, '#ffb340',
    `${Math.round(plane.throttle * 100)}%`);

  // Photo strip: six frames that fill as rings are threaded.
  hudText('SURVEY PHOTOS', 150, panelY + 22, 10, '#9fc3e8', 'left', 800);
  for (let i = 0; i < rings.length; i++) {
    const fx = 150 + i * 46;
    const fy = panelY + 36;
    panel(fx, fy, 38, 30, 5,
      rings[i].passed ? 'rgba(255,179,64,0.9)' : 'rgba(20,34,58,0.9)',
      rings[i].passed ? '#ffe9b0' : 'rgba(140,180,230,0.45)');
    hudText(rings[i].passed ? '▣' : String(i + 1), fx + 19, fy + 16, 15,
      rings[i].passed ? '#3a2403' : '#8fb8dd', 'center', 900);
  }
  hudText(`SCORE ${game.score.toLocaleString('en-US')}`, 150, panelY + 88, 19, '#ffe9b0', 'left', 900);
  hudText(`TIME ${formatTime(game.missionTime)}`, 150, panelY + 110, 13, '#bfe0ff', 'left', 700);

  drawMinimap(VIEW_W - 168, panelY - 38, 146);
}

function drawMissionCard() {
  const ring = currentRing();
  panel(18, 16, 352, 86, 14, 'rgba(10,16,32,0.66)', 'rgba(255,179,64,0.45)');
  hudText('EMBERWING SURVEY', 36, 38, 15, '#ffd166', 'left', 900);
  if (ring) {
    const distance = Math.round(distToPlane(ring.x, ring.y, ring.z));
    hudText(`Ring ${game.ringIndex + 1}/6 · ${ring.label}`, 36, 62, 17, '#ffffff', 'left', 800);
    hudText(`${distance} m to the gold gate`, 36, 84, 13, '#bfe0ff', 'left', 600);
  } else {
    const distance = Math.round(Math.hypot(plane.x - RUNWAY.cx, plane.z - RUNWAY.zNorth));
    hudText('Land at Ember strip', 36, 62, 17, '#ffffff', 'left', 800);
    hudText(`${distance} m · heading south · slow & level`, 36, 84, 13, '#bfe0ff', 'left', 600);
  }
  // Progress pips.
  for (let i = 0; i < rings.length; i++) {
    ctx.fillStyle = rings[i].passed ? '#57e6a3' : i === game.ringIndex ? '#ffb340' : 'rgba(150,190,235,0.4)';
    ctx.beginPath();
    ctx.arc(292 + i * 13, 38, 4.6, 0, TAU);
    ctx.fill();
  }
}

function drawTargetArrow() {
  const target = currentRing() || { x: RUNWAY.cx, y: RUNWAY.elevation + 40, z: RUNWAY.zNorth };
  const p = project(target.x, target.y, target.z);
  const onScreen = p && p.x > 70 && p.x < VIEW_W - 70 && p.y > 90 && p.y < VIEW_H - 190;
  if (onScreen) {
    // Diamond marker around the target when it is in view.
    const r = 17 + 3 * Math.sin(game.time * 4);
    ctx.strokeStyle = 'rgba(255,209,102,0.9)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - r);
    ctx.lineTo(p.x + r, p.y);
    ctx.lineTo(p.x, p.y + r);
    ctx.lineTo(p.x - r, p.y);
    ctx.closePath();
    ctx.stroke();
    return;
  }
  // Edge arrow pointing the way to turn.
  const bearing = Math.atan2(target.x - plane.x, -(target.z - plane.z));
  const rel = wrapAngle(bearing - plane.heading);
  const cx = VIEW_W / 2;
  const cy = VIEW_H * 0.42;
  const radius = 205;
  const ax = cx + Math.sin(rel) * radius;
  const ay = cy - Math.cos(rel) * radius * 0.62;
  ctx.save();
  ctx.translate(ax, ay);
  ctx.rotate(rel);
  ctx.fillStyle = 'rgba(255,179,64,0.94)';
  ctx.beginPath();
  ctx.moveTo(0, -19);
  ctx.lineTo(13, 12);
  ctx.lineTo(0, 5);
  ctx.lineTo(-13, 12);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  const distance = Math.round(distToPlane(target.x, target.y, target.z));
  hudText(`${distance} m`, ax, ay + 30, 13, '#ffe9b0', 'center', 800);
}

function drawWarnings() {
  const warnings = [];
  const ground = Math.max(0, terrainHeight(plane.x, plane.z));
  if (!plane.onGround && plane.speed < 27 && game.mode === 'flying') {
    warnings.push(['STALL — nose down, add throttle (W)', '#ff6b57']);
  }
  if (!plane.onGround && plane.y - ground < 85 && plane.vy < -4 && game.mode === 'flying') {
    warnings.push(['TERRAIN — climb!', '#ffb340']);
  }
  if (game.fuel < 20 && game.mode === 'flying') {
    warnings.push(['LOW FUEL — head for the strip', '#ffb340']);
  }
  warnings.forEach(([text, color], i) => {
    const blink = (game.time % 0.9) < 0.62;
    if (!blink) return;
    const w = 430;
    panel(VIEW_W / 2 - w / 2, 112 + i * 40, w, 34, 10, 'rgba(80,16,14,0.78)', color);
    hudText(text, VIEW_W / 2, 129 + i * 40, 16, '#ffffff', 'center', 900);
  });
}

function drawHud() {
  drawMissionCard();
  drawCompassStrip();
  const knots = plane.speed * 1.944;
  drawTape(18, 196, 92, 252, knots, 20, 'SPEED', 'kt', 52);
  drawTape(VIEW_W - 110, 196, 92, 252, Math.max(0, plane.y), 100, 'ALTITUDE', 'm', null);
  drawTargetArrow();
  drawWarnings();
  drawCockpit();

  if (game.time < game.toastUntil && game.toast) {
    const w = Math.max(300, game.toast.length * 9.4);
    panel(VIEW_W / 2 - w / 2, 158, w, 38, 12, 'rgba(12,30,26,0.82)', 'rgba(87,230,163,0.65)');
    hudText(game.toast, VIEW_W / 2, 177, 17, '#c9ffe2', 'center', 800);
  }
  if (game.time < game.messageUntil && game.message && game.mode === 'flying') {
    const w = Math.min(860, Math.max(380, game.message.length * 8.2));
    panel(VIEW_W / 2 - w / 2, VIEW_H - 176, w, 34, 11, 'rgba(10,16,32,0.72)', 'rgba(160,200,255,0.4)');
    hudText(game.message, VIEW_W / 2, VIEW_H - 159, 15, '#eaf3ff', 'center', 650);
  }
  if (game.flash > 0) {
    ctx.fillStyle = `rgba(255,252,240,${game.flash * 0.55})`;
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  }
}

// ------------------------------------------------------------------- menus

function drawButton(button, label) {
  const grad = ctx.createLinearGradient(button.x, button.y, button.x, button.y + button.h);
  grad.addColorStop(0, '#ffb340');
  grad.addColorStop(1, '#e86a33');
  ctx.beginPath();
  ctx.roundRect(button.x, button.y, button.w, button.h, 14);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,243,196,0.9)';
  ctx.lineWidth = 2;
  ctx.stroke();
  hudText(label, button.x + button.w / 2, button.y + button.h / 2 + 1, 21, '#331b04', 'center', 900);
}

function drawMenu() {
  // Dawn vignette on the left so the title sits over the scene.
  const shade = ctx.createLinearGradient(0, 0, 760, 0);
  shade.addColorStop(0, 'rgba(8,12,28,0.78)');
  shade.addColorStop(0.75, 'rgba(8,12,28,0.42)');
  shade.addColorStop(1, 'rgba(8,12,28,0)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 760, VIEW_H);

  hudText('DAWN SURVEY · VOLCANIC ARCHIPELAGO', 94, 108, 14, '#ffd166', 'left', 900);
  ctx.font = '900 76px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('EMBERWING', 88, 162);
  ctx.fillStyle = '#ffb340';
  ctx.fillText('SURVEY', 88, 238);
  hudText('Thread six glowing rings to photograph the smoking', 94, 300, 19, '#eaf3ff', 'left', 600);
  hudText('crater, then land on the island strip before the', 94, 328, 19, '#eaf3ff', 'left', 600);
  hudText('fuel — and the dawn — run out.', 94, 356, 19, '#eaf3ff', 'left', 600);

  panel(92, 392, 470, 128, 14, 'rgba(10,18,36,0.72)', 'rgba(160,200,255,0.4)');
  hudText('CONTROLS', 116, 416, 12, '#9fc3e8', 'left', 900);
  hudText('↑ ↓  climb / descend        ← →  bank & turn', 116, 444, 16, '#ffffff', 'left', 650);
  hudText('W / S  throttle        drag mouse to steer', 116, 472, 16, '#ffffff', 'left', 650);
  hudText('P pause · M mute · R restart', 116, 500, 16, '#bfe0ff', 'left', 650);

  drawButton(BUTTONS.start, '▶  START SURVEY');
  hudText('or press Enter', 392, 577, 14, '#bfe0ff', 'left', 600);
  hudText('Watch altitude, airspeed and heading — stall speed is 52 kt.',
    94, 648, 14, 'rgba(219,233,255,0.85)', 'left', 600);
}

function drawEndScreen() {
  ctx.fillStyle = 'rgba(8,12,28,0.55)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  const won = game.mode === 'won';
  panel(VIEW_W / 2 - 330, 168, 660, 300, 20,
    'rgba(10,18,36,0.9)', won ? 'rgba(87,230,163,0.7)' : 'rgba(255,138,122,0.7)');
  hudText(won ? '✦' : '✕', VIEW_W / 2, 222, 40, won ? '#57e6a3' : '#ff8a7a', 'center', 900);
  hudText(game.endTitle, VIEW_W / 2, 276, 31, '#ffffff', 'center', 900);
  hudText(game.endDetail, VIEW_W / 2, 318, 16, '#dbe9ff', 'center', 600);
  hudText(`SCORE ${game.score.toLocaleString('en-US')}   ·   PHOTOS ${game.photos}/6   ·   TIME ${formatTime(game.missionTime)}`,
    VIEW_W / 2, 366, 19, '#ffe9b0', 'center', 900);
  hudText(`Fuel remaining ${Math.round(game.fuel)}%`, VIEW_W / 2, 400, 15, '#bfe0ff', 'center', 650);
  drawButton(BUTTONS.again, won ? 'FLY IT AGAIN' : 'TRY AGAIN');
  hudText('or press R', VIEW_W / 2, 578, 14, '#bfe0ff', 'center', 600);
}

function drawPause() {
  ctx.fillStyle = 'rgba(8,12,28,0.5)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  panel(VIEW_W / 2 - 250, 238, 500, 230, 20, 'rgba(10,18,36,0.92)', 'rgba(160,200,255,0.5)');
  hudText('PAUSED', VIEW_W / 2, 300, 38, '#ffffff', 'center', 900);
  hudText('The dawn waits for no pilot. Well — except now.', VIEW_W / 2, 342, 15, '#bfe0ff', 'center', 600);
  drawButton(BUTTONS.resume, 'RESUME');
}

// ------------------------------------------------------------- screenshots

// Deterministic scenes for the entry screenshots: #shot=1..4 stages the
// plane, mission and clock, then holds still. Normal play never uses it.
function stageShot(n) {
  game.shot = n;
  resetFlight();
  game.mode = 'flying';
  if (n === 1) {
    game.mode = 'menu';
    game.time = 12.4;
    plane.x = -60; plane.y = 700; plane.z = 2280;
    plane.heading = rad(-17); plane.pitch = rad(2); plane.bank = rad(-12);
    plane.speed = 62; plane.throttle = 0.72;
  } else if (n === 2) {
    game.time = 31.7;
    game.missionTime = 74;
    plane.x = 6; plane.y = 576; plane.z = 1880;
    plane.heading = rad(-2); plane.pitch = rad(1); plane.bank = rad(-7);
    plane.speed = 64; plane.throttle = 0.74;
    game.fuel = 82;
    game.score = 0;
    say('Ring 1 — line up the gold gate and fly through its heart.');
  } else if (n === 3) {
    game.time = 48.2;
    game.missionTime = 238;
    for (const ring of rings) ring.passed = true;
    game.ringIndex = rings.length;
    game.photos = 6;
    game.score = 6870;
    game.fuel = 47;
    plane.x = 1565; plane.y = 268; plane.z = 760;
    plane.heading = rad(171); plane.pitch = rad(-4); plane.bank = rad(4);
    plane.speed = 44; plane.throttle = 0.34;
    plane.vy = -5;
    say('Final approach — slow, wings level, aim for the piano keys.');
  } else if (n === 4) {
    game.time = 63.9;
    game.missionTime = 141;
    rings[0].passed = true;
    rings[1].passed = true;
    game.ringIndex = 2;
    game.photos = 2;
    game.score = 2150;
    game.fuel = 63;
    plane.x = 430; plane.y = 724; plane.z = 720;
    plane.heading = rad(-29); plane.pitch = rad(3); plane.bank = rad(-22);
    plane.speed = 71; plane.throttle = 0.86;
    plane.vy = 9;
    toast('Photo 2/6 · Palm Shoulder +1080');
    say('Crater Photo ahead — bank left around the smoke column.');
  }
  game.messageUntil = game.time + 999;
  game.toastUntil = game.time + 999;
  plane.propAngle = 0.7;
}

// -------------------------------------------------------------------- loop

function drawWorld() {
  updateCamera();
  drawSky();
  drawOcean();
  drawTerrain();
  drawRunway();
  drawVillageAndBoats();
  drawPalms();
  drawVolcanoDetails();
  drawRings();
  drawClouds();
  drawParticles();
  drawPlaneShadow();
  drawPlane();
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = clamp((now - frame.last) / 1000, 0, 0.05);
  frame.last = now;

  if (!game.shot) {
    game.time += dt;
    if (game.mode === 'flying') updateFlight(dt);
    if (game.mode === 'menu') {
      // A slow scenic drift behind the title.
      plane.heading = START.heading + Math.sin(game.time * 0.11) * rad(9);
      plane.bank = Math.sin(game.time * 0.11 + 0.6) * rad(10);
      plane.pitch = rad(2) + Math.sin(game.time * 0.23) * rad(1.6);
      plane.propAngle += dt * 34;
      plane.x = START.x + Math.sin(game.time * 0.05) * 60;
      plane.y = START.y + 60 + Math.sin(game.time * 0.17) * 16;
    }
    if (game.mode === 'crashed' || game.mode === 'won') {
      plane.propAngle += dt * 2;
    }
  }
  audio.update();

  ctx.save();
  if (game.shake > 0) {
    ctx.translate((Math.random() - 0.5) * game.shake, (Math.random() - 0.5) * game.shake);
  }
  drawWorld();
  ctx.restore();

  if (game.mode === 'menu') drawMenu();
  else {
    drawHud();
    if (game.mode === 'paused') drawPause();
    if (game.mode === 'crashed' || game.mode === 'won') drawEndScreen();
  }
}
frame.last = performance.now();

const shotMatch = /shot=([1-4])/.exec(window.location.hash || '');
if (shotMatch) {
  stageShot(Number(shotMatch[1]));
} else {
  resetFlight();
  game.mode = 'menu';
  plane.y = START.y + 60;
}
requestAnimationFrame(frame);
