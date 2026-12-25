// Everything she can do with her body and face: moves (gestures and idle
// habits), standing poses, and what each feeling looks like. No 3D code here,
// so the control page reads the same list for its buttons.
//
// A move is { seconds, group, play(m, t, u) }:
//   t = seconds since it started, u = 0..1 progress. Easing in and out is automatic.
//   m.hand(side, point, { fingers, palm, elbow, grip, on })   put a wrist at a point
//   m.head(down, left, tilt)   m.turn(bone, x, y, z)   m.eyes(left, up)
//   m.face({ shape: 0..1 })    m.lids(0..1 closed)     m.shoulders(up)
// Points are [her left, up, forward] in metres on a 1.6 m tall VRoid model and
// scale with the model. `on` is the bone the hand follows (default 'chest').
// 'both' mirrors a hand to the other side.

const { sin, cos, PI, abs, min, max } = Math;
const wave = (t, hz) => sin(t * hz * 2 * PI);
const between = (u, a, b) => { const x = min(1, max(0, (u - a) / (b - a))); return x * x * (3 - 2 * x); };
const pulse = (u, a, b, c, d) => between(u, a, b) * (1 - between(u, c, d));     // up during a-b, down during c-d

const MOVES = {
  // ------------------------------------------------ greetings and answers
  wave: { seconds: 2.8, group: 'gesture', play(m, t) {
    const s = wave(t, 1.9);
    m.hand('right', [-0.25 + s * 0.025, 1.47, 0.1], { fingers: [-0.1 + s * 0.4, 1, 0], palm: [0, 0, 1], elbow: [-1, -0.8, 0], grip: 'open' });
    m.head(0, -0.08, -0.1); m.face({ BRW_Joy: 0.5, MTH_Fun: 0.7 });
  } },
  smallWave: { seconds: 2, group: 'idle', play(m, t) {
    const s = wave(t, 2.6);
    m.hand('right', [-0.15 + s * 0.01, 1.32, 0.17], { fingers: [s * 0.45, 1, 0], palm: [0, 0, 1], grip: 'open' });
    m.head(0, 0, -0.12); m.eyes(0, 0); m.face({ MTH_Fun: 0.8, BRW_Joy: 0.4 });
  } },
  nod: { seconds: 1.3, group: 'gesture', play(m, t, u) { m.head(sin(u * PI * 4) * 0.17 + 0.03, 0, 0); } },
  shake: { seconds: 1.4, group: 'gesture', play(m, t, u) { m.head(0.03, sin(u * PI * 5) * 0.24, 0); } },
  tilt: { seconds: 2, group: 'gesture', play(m) { m.head(0.04, 0, 0.27); } },
  bounce: { seconds: 1.6, group: 'gesture', play(m, t) {
    const b = abs(wave(t, 1.6)); m.lift(b * 0.022); m.shoulders(b * 0.12); m.head(-0.05 + b * 0.08, 0, wave(t, 0.8) * 0.08);
  } },
  shrug: { seconds: 2, group: 'gesture', play(m) {
    m.hand('both', [0.27, 1.13, 0.17], { fingers: [0.75, 0.15, 0.6], palm: [0, 1, 0.1], elbow: [0.5, -1, -0.4], grip: 'open' });
    m.shoulders(0.28); m.head(0.02, 0, 0.17); m.face({ BRW_Surprised: 0.5, MTH_Down: 0.4 });
  } },
  point: { seconds: 1.8, group: 'gesture', play(m, t, u) {
    m.hand('right', [-0.13, 1.25, 0.25 + pulse(u, 0.05, 0.25, 0.8, 1) * 0.07], { fingers: [0.12, 0.1, 1], palm: [0.2, -1, 0], elbow: [-0.35, -1, -0.3], grip: 'point' });
    m.turn('spine', 0.05, 0.08, 0); m.head(0, 0, -0.06);
  } },

  // ------------------------------------------------ reactions
  giggle: { seconds: 2.6, group: 'reaction', play(m, t) {
    const h = abs(wave(t, 2.4));
    m.hand('right', [-0.075, 1.35, 0.135], { on: 'head', fingers: [0.75, 0.6, 0], palm: [0.1, 0, -1], elbow: [-0.8, -1, 0.2], grip: 'soft' });
    m.shoulders(0.1 + h * 0.12); m.head(0.08 + h * 0.03, -0.08, -0.12);
  } },
  bigLaugh: { seconds: 3, group: 'reaction', play(m, t) {
    const h = abs(wave(t, 2.1));
    m.hand('both', [0.075, 1.1, 0.165], { fingers: [-0.9, -0.1, 0.1], palm: [0, 0.1, -1], elbow: [1, -0.4, -0.2], grip: 'soft' });
    m.turn('spine', 0.1 + h * 0.05, 0, 0); m.shoulders(0.08 + h * 0.16); m.head(-0.2 + h * 0.09, 0, 0.07); m.lids(0.5);
  } },
  cheer: { seconds: 2.4, group: 'reaction', play(m, t) {
    const b = abs(wave(t, 1.7));
    m.hand('both', [0.2, 1.47 + b * 0.05, 0.1], { fingers: [0.1, 1, 0], palm: [0, 0, 1], elbow: [1, -1, 0.1], grip: 'fist' });
    m.lift(b * 0.03); m.head(-0.08, 0, wave(t, 0.85) * 0.07);
  } },
  clap: { seconds: 2.2, group: 'reaction', play(m, t) {
    const gap = 0.028 + abs(wave(t, 1.9)) * 0.07;
    m.hand('both', [gap, 1.2, 0.235], { fingers: [-0.1, 0.8, 0.55], palm: [-1, 0, 0], elbow: [1, -0.8, -0.2], grip: 'open' });
    m.lift(abs(wave(t, 1.9)) * 0.008); m.head(0, 0, wave(t, 0.7) * 0.08);
  } },
  fistPump: { seconds: 1.8, group: 'reaction', play(m, t, u) {
    const p = pulse(u, 0.1, 0.3, 0.8, 1);
    m.hand('right', [-0.15, 1.2 + p * 0.13, 0.2 - p * 0.03], { fingers: [0.2, 1, 0], palm: [0.3, 0, -1], elbow: [-0.7, -1, 0], grip: 'fist' });
    m.lift(p * 0.012); m.head(0.06 * p, 0, -0.08);
  } },
  shy: { seconds: 3.4, group: 'reaction', play(m, t) {
    m.hand('both', [0.04, 1.03, 0.175], { fingers: [-0.55, -0.8, 0.1], palm: [0.1, 0.1, -1], elbow: [1, -0.3, -0.5], grip: 'soft' });
    m.turn('spine', 0, wave(t, 0.55) * 0.13, 0); m.shoulders(0.13); m.head(0.17, 0.27, 0.1); m.eyes(0.35, -0.12);
  } },
  handToCheek: { seconds: 3, group: 'reaction', play(m, t) {
    m.hand('both', [0.085, 1.355, 0.105], { on: 'head', fingers: [0.05, 1, 0], palm: [-1, 0.1, -0.2], elbow: [0.6, -1, 0.3], grip: 'soft' });
    m.head(0.05, wave(t, 0.5) * 0.1, wave(t, 0.7) * 0.1);
  } },
  handOnHeart: { seconds: 2.6, group: 'reaction', play(m) {
    m.hand('right', [-0.035, 1.215, 0.172], { fingers: [0.95, 0.3, 0], palm: [0, 0, -1], elbow: [-1, -0.6, 0], grip: 'soft' });
    m.head(0.06, 0, 0.12);
  } },
  hairFlip: { seconds: 2.1, group: 'reaction', play(m, t, u) {
    const go = between(u, 0.35, 0.7);
    m.hand('right', [-0.13 - go * 0.15, 1.36 + sin(u * PI) * 0.04, 0.08 + go * 0.03], { fingers: [0.4 - go * 1.3, 0.8, 0], palm: [0, 0.2, -1 + go * 1.6], elbow: [-1, -0.7, 0], grip: 'open' });
    m.head(-0.08, 0.1 - go * 0.22, -0.1 + go * 0.18); m.eyes(-0.1, -0.05);
  } },
  handsOnHips: { seconds: 3, group: 'reaction', play(m, t) {
    m.hand('both', [0.165, 1.01, 0.045], { on: 'hips', fingers: [-0.35, -0.5, 0.8], palm: [-1, 0, -0.2], elbow: [1, 0, -0.5], grip: 'soft' });
    m.turn('chest', -0.06, 0, 0); m.head(-0.07, wave(t, 0.35) * 0.08, 0.09);
  } },
  crossArms: { seconds: 3.6, group: 'reaction', play(m, t) {
    m.hand('right', [0.075, 1.145, 0.18], { fingers: [1, 0.25, -0.35], palm: [0, 0.1, -1], elbow: [-1, -0.5, 0.2], grip: 'soft' });
    m.hand('left', [-0.07, 1.1, 0.205], { fingers: [-1, 0.2, -0.45], palm: [0, 0.1, -1], elbow: [1, -0.5, 0.2], grip: 'soft' });
    m.turn('chest', -0.04, 0.05, 0); m.head(-0.03, 0.14, 0.04);
  } },
  stomp: { seconds: 1.8, group: 'reaction', play(m, t) {
    const s = wave(t, 2.2);
    m.hand('both', [0.17, 1.03, 0.13], { fingers: [0, -0.3, 1], palm: [-1, 0, 0], elbow: [1, 0, -0.8], grip: 'fist' });
    m.lift(-abs(s) * 0.012); m.turn('spine', 0.09, s * 0.05, 0); m.shoulders(0.15); m.head(0.07, s * 0.06, 0);
  } },
  droop: { seconds: 3.6, group: 'reaction', play(m, t) {
    m.turn('spine', 0.1, 0, 0); m.turn('chest', 0.09, 0, 0); m.shoulders(-0.14); m.head(0.28, wave(t, 0.3) * 0.08, 0.07); m.eyes(0, -0.2);
  } },
  hugSelf: { seconds: 3.4, group: 'reaction', play(m, t) {
    m.hand('right', [0.09, 1.2, 0.15], { fingers: [0.75, 0.25, -0.75], palm: [-0.2, 0, -1], elbow: [-0.8, -1, 0.3], grip: 'soft' });
    m.hand('left', [-0.085, 1.165, 0.18], { fingers: [-0.75, 0.25, -0.8], palm: [0.2, 0, -1], elbow: [0.8, -1, 0.3], grip: 'soft' });
    m.shoulders(0.2); m.turn('spine', 0.07, 0, 0); m.head(0.12, 0, 0.1);
  } },
  gasp: { seconds: 2.4, group: 'reaction', play(m, t, u) {
    const back = pulse(u, 0, 0.12, 0.6, 1);
    m.hand('both', [0.075, 1.345, 0.14], { on: 'head', fingers: [-0.7, 0.65, 0], palm: [-0.1, 0, -1], elbow: [0.8, -1, 0.1], grip: 'soft' });
    m.turn('spine', -0.13 * back, 0, 0); m.shoulders(0.2); m.head(-0.09 * back, 0, 0);
  } },
  recoil: { seconds: 2, group: 'reaction', play(m, t, u) {
    const back = pulse(u, 0, 0.12, 0.6, 1);
    m.hand('both', [0.15, 1.28, 0.24], { fingers: [0.15, 1, 0.1], palm: [0, 0, 1], elbow: [1, -1, 0], grip: 'open' });
    m.turn('spine', -0.17 * back, 0, 0); m.shoulders(0.22 * back); m.head(-0.06, -0.1, 0);
  } },
  tremble: { seconds: 2.6, group: 'reaction', play(m, t) {
    const s = wave(t, 9) * 0.008;
    m.hand('both', [0.045 + s, 1.25, 0.18], { fingers: [-0.35, 0.95, 0], palm: [-0.7, 0, -0.7], elbow: [0.7, -1, 0], grip: 'fist' });
    m.shoulders(0.24); m.turn('spine', 0.05, s * 2, 0); m.head(0.06, s * 3, 0.05);
  } },
  scratchHead: { seconds: 2.8, group: 'reaction', play(m, t) {
    const s = wave(t, 3.2) * 0.012;
    m.hand('right', [-0.155, 1.5 + s, 0.02], { on: 'head', fingers: [0.65, 0.75, -0.1], palm: [0.7, -0.6, 0], elbow: [-1, -0.2, 0], grip: 'soft' });
    m.head(0.05, 0.1, 0.18); m.eyes(0.25, 0.2);
  } },
  leanIn: { seconds: 2.6, group: 'reaction', play(m) {
    m.hand('both', [0.05, 1.02, -0.135], { on: 'hips', fingers: [-0.7, -0.6, 0], palm: [0, 0, -1], elbow: [1, 0, -1], grip: 'soft' });
    m.turn('spine', 0.17, 0, 0.03); m.turn('chest', 0.07, 0, 0); m.head(-0.13, 0, 0.17);
  } },
  pushAway: { seconds: 2.3, group: 'reaction', play(m, t) {
    const s = wave(t, 1.8);
    m.hand('right', [-0.09 + s * 0.045, 1.26, 0.27], { fingers: [s * 0.3, 1, 0.1], palm: [0, 0, 1], elbow: [-1, -1, 0], grip: 'open' });
    m.turn('spine', -0.09, -0.1, 0); m.head(0.03, 0.34, 0.09); m.eyes(-0.3, 0);
  } },
  facepalm: { seconds: 2.8, group: 'reaction', play(m, t) {
    m.hand('right', [-0.07, 1.425, 0.155], { on: 'head', fingers: [0.5, 0.85, -0.05], palm: [0.05, 0, -1], elbow: [-0.7, -1, 0.3], grip: 'open' });
    m.head(0.22, wave(t, 0.8) * 0.06, 0.04); m.lids(0.9);
  } },

  // ------------------------------------------------ idle habits
  lookAround: { seconds: 4.4, group: 'idle', play(m, t, u) {
    const left = pulse(u, 0.02, 0.18, 0.4, 0.55), right = pulse(u, 0.45, 0.62, 0.84, 1);
    m.head(-0.03, (left - right) * 0.42, (left - right) * 0.05); m.eyes((left - right) * 0.5, 0.05); m.turn('chest', 0, (left - right) * 0.09, 0);
  } },
  pocketWatch: { seconds: 5.2, group: 'idle', play(m, t, u) {
    const out = between(u, 0.2, 0.38) * (1 - between(u, 0.78, 0.92));
    m.hand('right', [-0.12 + out * 0.06, 1.08 + out * 0.12, 0.17 + out * 0.055], { fingers: [0.8, -0.1 + out * 0.3, 0.1 + out * 0.4], palm: [0, out, -1 + out * 0.6], elbow: [-1, -0.7, 0], grip: 'hold' });
    m.head(0.2 + out * 0.05, -0.12, 0.06); m.eyes(-0.08, -0.3); m.face({ BRW_Surprised: out * 0.35 });
  } },
  fixBow: { seconds: 3.6, group: 'idle', play(m, t) {
    const s = wave(t, 1.3) * 0.008;
    m.hand('both', [0.075 + s, 1.255 - s, 0.185], { fingers: [-0.7, 0.65, -0.25], palm: [-0.3, 0, -1], elbow: [1, -0.8, 0], grip: 'hold' });
    m.head(0.2, 0, wave(t, 0.5) * 0.05); m.eyes(0, -0.25);
  } },
  twirlHair: { seconds: 4.6, group: 'idle', play(m, t) {
    const a = t * 6.5;
    m.hand('left', [0.13 + cos(a) * 0.01, 1.32 + sin(a) * 0.012, 0.13], { on: 'head', fingers: [-0.1 + cos(a) * 0.2, 1, sin(a) * 0.2], palm: [-0.6, 0, -0.7], elbow: [0.7, -1, 0], grip: 'point' });
    m.head(0.05, 0.1, -0.15); m.eyes(0.2, 0.1);
  } },
  tuckHair: { seconds: 2.6, group: 'idle', play(m, t, u) {
    const back = between(u, 0.3, 0.65);
    m.hand('left', [0.12 + back * 0.02, 1.43 + back * 0.03, 0.1 - back * 0.07], { on: 'head', fingers: [-0.4, 0.8, -0.3 - back * 0.4], palm: [-1, 0, -0.2], elbow: [1, -0.8, 0.1], grip: 'soft' });
    m.head(0.06, -0.12, 0.12);
  } },
  stretch: { seconds: 4.4, group: 'idle', play(m, t, u) {
    const up = pulse(u, 0.05, 0.4, 0.72, 0.95);
    m.hand('both', [0.1, 1.36 + up * 0.13, -0.03 - up * 0.05], { fingers: [-1, 0.05, 0], palm: [0, 0.4, -1], elbow: [1, 0.35, 0.1], grip: 'soft' });
    m.turn('spine', -0.1 * up, 0, wave(t, 0.28) * 0.09 * up); m.lift(up * 0.018); m.head(-0.12 * up, 0, 0); m.lids(up * 0.85); m.face({ MTH_Small: up * 0.6 });
  } },
  yawn: { seconds: 4, group: 'idle', sleepy: true, quiet: true, play(m, t, u) {
    const open = pulse(u, 0.12, 0.4, 0.62, 0.85);
    m.hand('right', [-0.08, 1.355, 0.15], { on: 'head', fingers: [0.75, 0.6, 0], palm: [0.1, 0, -1], elbow: [-0.7, -1, 0.2], grip: 'soft' });
    m.head(-0.14 * open, 0, 0.06); m.shoulders(open * 0.15); m.lids(open * 0.95); m.face({ MTH_A: open * 0.75, BRW_Sorrow: open * 0.7 });
  } },
  sigh: { seconds: 3, group: 'idle', sleepy: true, play(m, t, u) {
    const breathIn = pulse(u, 0, 0.3, 0.35, 0.6), out = pulse(u, 0.4, 0.62, 0.8, 1);
    m.shoulders(breathIn * 0.2 - out * 0.14); m.turn('chest', -breathIn * 0.05 + out * 0.07, 0, 0); m.head(-breathIn * 0.05 + out * 0.14, 0.05, 0.04);
    m.lids(out * 0.5); m.face({ MTH_Small: out * 0.8 });
  } },
  rubEye: { seconds: 3, group: 'idle', sleepy: true, play(m, t) {
    const s = wave(t, 2) * 0.009;
    m.hand('left', [0.075 + s, 1.425, 0.135], { on: 'head', fingers: [-0.5, 0.85, -0.1], palm: [0.1, 0, -1], elbow: [0.8, -1, 0.1], grip: 'fist' });
    m.head(0.08, 0.05, -0.08); m.lids(0.75);
  } },
  hum: { seconds: 6, group: 'idle', play(m, t) {                       // bobbing along to a song in her head
    const b = wave(t, 0.95);
    m.head(abs(b) * 0.05, 0, b * 0.15); m.turn('hips', 0, 0, b * 0.035); m.turn('spine', 0, b * 0.05, -b * 0.03); m.shoulders(abs(b) * 0.05);
    m.lids(0.55); m.face({ MTH_Fun: 0.8, BRW_Joy: 0.5 });
  } },
  sway: { seconds: 5, group: 'idle', play(m, t) {
    const s = wave(t, 0.4);
    m.hand('both', [0.045, 1.0, -0.145], { on: 'hips', fingers: [-0.7, -0.6, 0], palm: [0, 0, -1], elbow: [1, 0, -1], grip: 'soft' });
    m.turn('hips', 0, s * 0.16, s * 0.03); m.turn('spine', 0, s * 0.08, 0); m.head(0, -s * 0.16, s * 0.09);
  } },
  peek: { seconds: 3.4, group: 'idle', play(m, t, u) {                  // leans in to look at chat
    const n = pulse(u, 0, 0.25, 0.75, 1);
    m.turn('spine', 0.18 * n, 0, 0.09 * n); m.turn('chest', 0.06 * n, 0, 0.05 * n); m.head(-0.14 * n, 0.05, 0.16 * n); m.face({ BRW_Surprised: 0.5 * n });
  } },
  checkNails: { seconds: 4, group: 'idle', play(m, t) {
    m.hand('right', [-0.11, 1.225, 0.205], { fingers: [0.35, 0.85, 0.35], palm: [0.15, 0.3, -1], elbow: [-1, -0.9, 0], grip: 'claw' });
    m.head(0.15, -0.13, -0.09 + wave(t, 0.4) * 0.05); m.eyes(-0.12, -0.2); m.face({ EYE_Fun: 0.4 });
  } },
  rollShoulders: { seconds: 2.8, group: 'idle', play(m, t) {
    m.shoulders(0.1 + wave(t, 0.8) * 0.16); m.turn('chest', cos(t * 0.8 * 2 * PI) * 0.06, 0, 0); m.head(0, 0, wave(t, 0.4) * 0.17);
  } },
  tapChin: { seconds: 3.6, group: 'idle', play(m, t) {
    const tap = max(0, wave(t, 1.7)) * 0.01;
    m.hand('right', [-0.06, 1.305 - tap, 0.14], { on: 'head', fingers: [0.4, 0.9, -0.2], palm: [0.4, 0, -0.9], elbow: [-0.6, -1, 0.2], grip: 'point' });
    m.head(-0.06, 0.15, 0.1); m.eyes(0.3, 0.3); m.face({ BRW_Surprised: 0.3, MTH_Small: 0.5 });
  } },
  brushVest: { seconds: 2.8, group: 'idle', play(m, t) {
    const down = (t * 0.9) % 1;
    m.hand('left', [0.075, 1.17 - between(down, 0, 0.6) * 0.1, 0.17], { fingers: [-0.8, -0.3, 0], palm: [0, 0, -1], elbow: [1, -0.6, -0.2], grip: 'soft' });
    m.head(0.2, 0.08, 0); m.eyes(0.05, -0.3);
  } },

  // ------------------------------------------------ while she's working out an answer
  think: { seconds: Infinity, group: 'thinking', play(m, t) {
    m.hand('right', [-0.06, 1.295, 0.14], { on: 'head', fingers: [0.4, 0.9, -0.2], palm: [0.4, 0, -0.9], elbow: [-0.5, -1, 0.3], grip: 'point' });
    m.hand('left', [-0.06, 1.095, 0.165], { fingers: [-1, 0.05, 0.05], palm: [0, 0.4, -0.9], elbow: [1, -0.6, 0], grip: 'soft' });
    m.head(-0.05 + wave(t, 0.17) * 0.05, 0.16 + wave(t, 0.11) * 0.12, 0.09); m.eyes(0.35 + wave(t, 0.13) * 0.2, 0.3); m.face({ BRW_Surprised: 0.25, MTH_Small: 0.45 });
  } },
  ponder: { seconds: Infinity, group: 'thinking', play(m, t) {
    m.hand('both', [0.045, 1.02, -0.14], { on: 'hips', fingers: [-0.7, -0.6, 0], palm: [0, 0, -1], elbow: [1, 0, -1], grip: 'soft' });
    m.turn('hips', 0, wave(t, 0.2) * 0.07, 0); m.head(-0.09, -0.2 + wave(t, 0.14) * 0.1, wave(t, 0.23) * 0.13); m.eyes(-0.35, 0.35); m.face({ BRW_Surprised: 0.2, MTH_Small: 0.4 });
  } },

  // ------------------------------------------------ small ones, used while talking
  openHand: { seconds: 1.7, group: 'talk', play(m, t, u) {
    m.hand('right', [-0.2, 1.12 + sin(u * PI) * 0.04, 0.21], { fingers: [-0.45, 0.25, 0.85], palm: [0.2, 1, 0.1], elbow: [-0.6, -1, -0.2], grip: 'open' });
  } },
  openHands: { seconds: 1.9, group: 'talk', play(m, t, u) {
    m.hand('both', [0.18, 1.1 + sin(u * PI) * 0.04, 0.2], { fingers: [0.4, 0.25, 0.85], palm: [-0.2, 1, 0.1], elbow: [0.6, -1, -0.2], grip: 'open' });
  } },
  raiseFinger: { seconds: 1.8, group: 'talk', play(m, t) {
    m.hand('left', [0.15, 1.27 + wave(t, 1.2) * 0.01, 0.17], { fingers: [0, 1, 0.1], palm: [-0.2, 0, 1], elbow: [0.6, -1, 0], grip: 'point' });
  } },
  chop: { seconds: 1.6, group: 'talk', play(m, t) {
    m.hand('left', [0.13, 1.14 + abs(wave(t, 1.4)) * 0.05, 0.21], { fingers: [-0.2, 0.3, 1], palm: [-1, 0, 0], elbow: [0.6, -1, -0.2], grip: 'open' });
  } },
};

// How she stands between moves. Changes every now and then.
const STANCES = {
  relaxed: { weight: 4, play() {} },
  leaning: { weight: 2, play(m) { m.turn('hips', 0, 0, 0.045); m.turn('spine', 0, 0, -0.06); m.head(0, 0, 0.04); } },
  clasped: { weight: 2, play(m) { m.hand('both', [0.05, 1.0, 0.165], { on: 'hips', fingers: [-0.7, -0.65, 0.1], palm: [0, 0.1, -1], elbow: [1, -0.1, -0.6], grip: 'soft' }); } },
  behind: { weight: 2, play(m) { m.hand('both', [0.045, 0.99, -0.145], { on: 'hips', fingers: [-0.7, -0.6, 0], palm: [0, 0, -1], elbow: [1, 0, -1], grip: 'soft' }); m.turn('chest', -0.03, 0, 0); } },
  oneHip: { weight: 2, play(m) {
    m.hand('left', [0.165, 1.01, 0.045], { on: 'hips', fingers: [-0.35, -0.5, 0.8], palm: [-1, 0, -0.2], elbow: [1, 0, -0.5], grip: 'soft' });
    m.turn('hips', 0, 0, -0.045); m.turn('spine', 0, 0, 0.055); m.head(0, 0, -0.05);
  } },
};

// What each feeling looks like (the names match reactions.py on the server).
//   face: VRoid face shapes, mixed. "preset" is for models that don't have them.
//   then: the face after a few seconds (nobody laughs with shut eyes for a whole reply).
//   moves: one is picked at random. lean/energy change how she stands and moves.
const FEELINGS = {
  neutral:   { face: {}, moves: ['nod', 'tilt', null, null], preset: null },
  happy:     { face: { BRW_Joy: 0.5, EYE_Fun: 0.45, MTH_Fun: 0.85 }, moves: ['bounce', 'nod', 'tilt', 'clap', 'handOnHeart'], preset: 'relaxed', energy: 1.3 },
  laughing:  { face: { BRW_Joy: 0.8, EYE_Joy: 0.85, MTH_Joy: 0.6 }, then: { BRW_Joy: 0.7, EYE_Fun: 0.6, MTH_Joy: 0.5 }, moves: ['giggle', 'bigLaugh', 'giggle'], preset: 'happy', energy: 1.6 },
  excited:   { face: { BRW_Surprised: 0.6, EYE_Spread: 0.35, MTH_Joy: 0.6 }, moves: ['cheer', 'fistPump', 'clap', 'bounce'], preset: 'relaxed', energy: 2 },
  flattered: { face: { BRW_Sorrow: 0.45, EYE_Joy: 0.3, MTH_Fun: 1 }, moves: ['shy', 'handToCheek', 'handOnHeart', 'twirlHair'], preset: 'relaxed' },
  smug:      { face: { BRW_Angry: 0.35, EYE_Fun: 0.85, MTH_Fun: 0.9 }, moves: ['hairFlip', 'handsOnHips', 'checkNails', 'crossArms'], preset: 'relaxed', lean: -0.04 },
  sad:       { face: { BRW_Sorrow: 1, EYE_Sorrow: 0.8, MTH_Sorrow: 0.6 }, moves: ['droop', 'hugSelf', 'sigh'], preset: 'sad', lean: 0.07, energy: 0.6 },
  angry:     { face: { BRW_Angry: 1, EYE_Angry: 0.8, MTH_Angry: 0.6 }, moves: ['crossArms', 'stomp', 'handsOnHips', 'shake'], preset: 'angry', lean: 0.03, energy: 1.4 },
  shocked:   { face: { BRW_Surprised: 1, EYE_Surprised: 0.8, MTH_Surprised: 0.7 }, moves: ['gasp', 'recoil', 'gasp'], preset: 'surprised', lean: -0.05 },
  confused:  { face: { BRW_Sorrow: 0.5, BRW_Surprised: 0.4, MTH_Small: 0.7 }, moves: ['scratchHead', 'shrug', 'tilt'], preset: 'surprised' },
  curious:   { face: { BRW_Surprised: 0.6, EYE_Spread: 0.25, MTH_Small: 0.3 }, moves: ['leanIn', 'tapChin', 'tilt'], preset: null, lean: 0.03 },
  scared:    { face: { BRW_Sorrow: 1, EYE_Surprised: 0.55, MTH_Sorrow: 0.8 }, moves: ['tremble', 'hugSelf', 'recoil'], preset: 'surprised', lean: -0.05, energy: 1.8 },
  disgusted: { face: { BRW_Angry: 0.6, EYE_Fun: 0.5, MTH_Down: 0.9, MTH_Angry: 0.3 }, moves: ['pushAway', 'shake', 'facepalm'], preset: 'angry', lean: -0.06 },
  bored:     { face: { BRW_Sorrow: 0.2, MTH_Down: 0.35 }, lids: 0.42, moves: ['sigh', 'checkNails', 'rubEye'], preset: null, lean: 0.05, energy: 0.6 },
};

const TALK_MOVES = ['openHand', 'openHands', 'raiseFinger', 'chop', 'nod', 'tilt', 'handOnHeart'];
const label = name => name.replace(/([A-Z])/g, ' $1').toLowerCase();

export { MOVES, STANCES, FEELINGS, TALK_MOVES, label };
