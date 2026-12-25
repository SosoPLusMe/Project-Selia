// The parts of the voice effects that work on individual samples: autotune,
// harmony, synth voice, robot and crunch. Runs on the browser's audio thread.
// web/voicefx.js sets it up and does the rest (tone, echo, room, ...).

const BANDS = 24;

// One band-pass filter (two biquads in a row, so bands don't bleed together).
class Band {
  constructor(freq, q) {
    const w = 2 * Math.PI * freq / sampleRate, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
    this.b0 = alpha / a0; this.a1 = -2 * Math.cos(w) / a0; this.a2 = (1 - alpha) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = this.z1 = this.z2 = 0;
  }
  run(x) {
    const y = this.b0 * (x - this.x2) - this.a1 * this.y1 - this.a2 * this.y2;
    const z = this.b0 * (y - this.y2) - this.a1 * this.z1 - this.a2 * this.z2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y; this.z2 = this.z1; this.z1 = z;
    return z;
  }
}

// Finds the pitch of her voice about 90 times a second (the YIN method).
class PitchTracker {
  constructor() {
    this.step = Math.max(1, Math.round(sampleRate / 12000));
    this.rate = sampleRate / this.step;
    this.min = Math.floor(this.rate / 600); this.max = Math.ceil(this.rate / 75);
    this.window = Math.round(this.rate * 0.032);
    this.size = this.window + this.max + 2;
    this.ring = new Float32Array(this.size); this.line = new Float32Array(this.size);
    this.diff = new Float32Array(this.max + 2);
    this.at = 0; this.sum = 0; this.count = 0; this.wait = 0;
    this.hz = 0; this.voiced = false;
  }
  push(x) {
    this.sum += x;
    if (++this.count < this.step) return;
    this.ring[this.at] = this.sum / this.step;
    this.at = (this.at + 1) % this.size; this.sum = 0; this.count = 0;
    if (++this.wait >= this.rate * 0.011) { this.wait = 0; this.find(); }
  }
  find() {
    const { line, diff, size, window, min, max } = this;
    let energy = 0;
    for (let i = 0; i < size; i++) line[i] = this.ring[(this.at + i) % size];
    for (let i = 0; i < window; i++) energy += line[i] * line[i];
    this.voiced = false;
    if (energy / window < 1e-5) return;
    let running = 0;
    for (let lag = 1; lag <= max; lag++) {
      let d = 0;
      for (let i = 0; i < window; i++) { const e = line[i] - line[i + lag]; d += e * e; }
      running += d;
      diff[lag] = running > 0 ? d * lag / running : 1;
    }
    let best = -1;
    for (let lag = min; lag < max; lag++) {
      if (diff[lag] < 0.2) { while (lag + 1 < max && diff[lag + 1] < diff[lag]) lag++; best = lag; break; }
    }
    if (best < 0) return;
    const a = diff[best - 1], b = diff[best], c = diff[best + 1], bend = a - 2 * b + c;
    const hz = this.rate / (best + (bend ? (a - c) / (2 * bend) : 0));
    this.voiced = true;
    this.hz = this.hz ? this.hz + (hz - this.hz) * 0.6 : hz;
  }
}

const noteToHz = note => 440 * Math.pow(2, (note - 69) / 12);
const hzToNote = hz => 69 + 12 * Math.log2(hz / 440);
const PENTATONIC = [0, 2, 4, 7, 9];
const CHORDS = { major: [0, 4, 7, 12], minor: [0, 3, 7, 12] };

// Rounds off the corner in a saw/square wave so it doesn't hiss.
function polyBlep(t, dt) {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

const SCALES = { all: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], pop: PENTATONIC };

// Autotune: moves her own voice onto notes. It cuts the sound into single
// vibrations and lays them closer together or further apart (PSOLA). Each one
// keeps its shape, so she gets a new pitch but keeps her own mouth.
class Autotune {
  constructor() {
    this.ring = new Float32Array(16384); this.sum = new Float32Array(16384); this.mask = 16383;
    this.at = 0; this.delay = Math.round(0.045 * sampleRate); this.look = Math.round(0.025 * sampleRate);
    this.tracker = new PitchTracker();
    this.center = 0; this.source = 0; this.left = 0; this.wasVoiced = false;   // the last piece laid down
    this.held = null; this.heldFor = 0; this.quietFor = 1; this.note = 60; this.degree = 0; this.vibrato = 0;
  }

  // The note she should be on, for the pitch she is really at.
  pick(note, p, seconds) {
    const newSyllable = this.quietFor > 0.035;
    this.heldFor += seconds;
    if (p.tuneMode === 'note') return p.tuneNote;
    const scale = SCALES[p.tuneScale] || SCALES.pop;
    if (p.tuneMode === 'tune') {                    // a made-up melody: a small step for every syllable
      if (this.held === null || newSyllable) {
        let step = [-2, -1, -1, 0, 1, 1, 2][Math.floor(Math.random() * 7)];
        if (Math.abs(this.degree + step) > 4 || Math.random() < Math.abs(this.degree) / 8) step = -Math.sign(this.degree);   // come back home
        this.degree += step;
        // Count the steps from the allowed note nearest to "around note".
        const from = p.tuneNote - p.tuneKey, octave = Math.floor(from / 12); let near = 0;
        scale.forEach((n, i) => { if (Math.abs(n - from + octave * 12) < Math.abs(scale[near] - from + octave * 12)) near = i; });
        const place = near + this.degree, up = Math.floor(place / scale.length);
        this.held = p.tuneKey + (octave + up) * 12 + scale[place - up * scale.length]; this.heldFor = 0;
      }
      return this.held;
    }
    // Nearest allowed note. She stays on it until she is clearly off it, or it flickers.
    if (this.held !== null && !newSyllable && (this.heldFor < 0.07 || Math.abs(note - this.held) < 0.7)) return this.held;
    let best = Math.round(note), distance = 99;
    for (let n = Math.floor(note) - 3; n <= note + 4; n++) {
      if (scale.includes((((n - p.tuneKey) % 12) + 12) % 12) && Math.abs(n - note) < distance) { best = n; distance = Math.abs(n - note); }
    }
    if (best !== this.held) { this.held = best; this.heldFor = 0; }
    return best;
  }

  // Where the wave around `near` looks most like the wave around `like`.
  align(like, near, period) {
    const { ring, mask } = this, reach = Math.ceil(period * 0.2), half = Math.ceil(period * 0.6), from = Math.round(like), to = Math.round(near);
    let best = to, most = -Infinity;
    for (let shift = -reach; shift <= reach; shift++) {
      let same = 0, power = 1e-9;
      for (let i = -half; i <= half; i += 2) { const v = ring[(to + shift + i) & mask]; same += ring[(from + i) & mask] * v; power += v * v; }
      const score = same / Math.sqrt(power); if (score > most) { most = score; best = to + shift; }
    }
    return best;
  }

  loudest(near, period) {                           // a good first piece: centred on the peak of a vibration
    const half = Math.round(period / 2); let best = Math.round(near), most = -1;
    for (let i = -half; i <= half; i++) { const v = Math.abs(this.ring[(Math.round(near) + i) & this.mask]); if (v > most) { most = v; best = Math.round(near) + i; } }
    return best;
  }

  run(x, p) {
    const { ring, sum, mask } = this;
    ring[this.at & mask] = x; this.tracker.push(x);
    const voiced = this.tracker.voiced && this.tracker.hz > 0;
    const period = voiced ? sampleRate / this.tracker.hz : 0.004 * sampleRate;
    if (this.center + Math.max(period * 2, this.look) <= this.at) this.lay(voiced, period, p);
    const read = (this.at - this.delay) & mask, y = sum[read]; sum[read] = 0;
    this.at++;
    return y;
  }

  lay(voiced, period, p) {
    const { ring, sum, mask, center } = this;
    let step = period, source = center;
    if (voiced) {
      if (this.wasVoiced) {
        const jump = Math.round((center - this.source) / period);
        source = jump ? this.align(this.source, this.source + jump * period, period) : this.source;
      } else source = this.loudest(center, period);
      const note = hzToNote(this.tracker.hz), seconds = period / sampleRate, fresh = !this.wasVoiced && this.quietFor > 0.035;
      const target = this.pick(note, p, seconds);
      if (fresh) this.note = target;                // a new syllable starts on its note
      this.note += (target - this.note) * (1 - Math.exp(-seconds / Math.max(0.001, p.tuneGlide)));
      this.vibrato = (this.vibrato + 5.8 * seconds) % 1;
      const wave = Math.sin(this.vibrato * 2 * Math.PI) * p.tuneVibrato * 0.8 * Math.min(1, Math.max(0, (this.heldFor - 0.09) / 0.15));
      step = sampleRate / noteToHz(note + (this.note + wave - note) * p.tuneStrength);
      step = Math.max(period * 0.4, Math.min(period * 2.5, step)); this.quietFor = 0;
    } else this.quietFor += period / sampleRate;
    this.wasVoiced = voiced;

    // Lay the piece down: fade in from the last one, fade out towards the next.
    const right = Math.min(step, period * 1.25), left = this.left || right, offset = source - center;
    for (let t = Math.ceil(center - left); t < center + right; t++) {
      const d = t - center, w = 0.5 + 0.5 * Math.cos(Math.PI * d / (d < 0 ? left : right));
      const pos = t + offset, i = Math.floor(pos), f = pos - i;
      let v = ring[i & mask];
      if (f > 1e-6) {                               // between two samples: a smooth curve through four
        const a = ring[(i - 1) & mask], c = ring[(i + 1) & mask], e = ring[(i + 2) & mask];
        v += 0.5 * f * (c - a + f * (2 * a - 5 * v + 4 * c - e + f * (3 * (v - c) + e - a)));
      }
      sum[t & mask] += v * w;
    }
    this.source = source; this.left = right; this.center = center + step;
  }
}

class VoiceFxProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // What the control page asked for, and smoothed copies so changes don't click.
    this.p = { harmony: 0, harmonySteps: 7, synth: 0, synthSound: 'saw', synthTune: 'follow', synthNote: 57,
               synthOctave: 0, synthClarity: 40, robot: 0, robotHz: 50, crush: 0 };
    this.port.onmessage = e => Object.assign(this.p, e.data);
    Object.assign(this.p, { tune: 0, tuneMode: 'snap', tuneScale: 'pop', tuneKey: 0, tuneNote: 66, tuneStrength: 1, tuneGlide: 0.01, tuneVibrato: 0.3 });
    this.now = { tune: 0, harmony: 0, synth: 0, robot: 0, crush: 0 };
    this.autotune = null;

    this.ring = new Float32Array(16384); this.at = 0; this.shift = 0;          // harmony
    this.voiceBands = []; this.synthBands = [];                                 // synth
    for (let i = 0; i < BANDS; i++) {
      const freq = Math.min(100 * Math.pow(80, i / (BANDS - 1)), sampleRate * 0.45);
      this.voiceBands.push(new Band(freq, 3.4)); this.synthBands.push(new Band(freq, 3.4));
    }
    this.env = new Float32Array(BANDS);
    this.attack = 1 - Math.exp(-1 / (0.002 * sampleRate)); this.release = 1 - Math.exp(-1 / (0.018 * sampleRate));
    this.tracker = new PitchTracker();
    this.phase = new Float64Array(12).map(() => Math.random());
    this.hz = 220; this.lastIn = 0; this.lastCarrier = 0; this.vibrato = 0; this.hiss = 0; this.mellow = 0;
    this.high1 = 0; this.high2 = 0;
    this.dryPower = 1e-6; this.synthPower = 1e-6; this.match = 1;
    this.loud = 0; this.wasQuiet = true; this.step = 2; this.held = null;
    this.robotPhase = 0; this.holdCount = 0; this.holdValue = 0;                // robot, crunch
  }

  // The notes the synth should be playing right now.
  synthNotes() {
    const p = this.p;
    if (CHORDS[p.synthTune]) return CHORDS[p.synthTune].map(step => noteToHz(p.synthNote + step));
    if (p.synthTune === 'note') return [noteToHz(p.synthNote)];
    if (p.synthTune === 'tune') {
      const up = Math.floor(this.step / 5), degree = this.step - up * 5;
      return [noteToHz(p.synthNote + up * 12 + PENTATONIC[degree])];
    }
    let hz = this.tracker.hz || 220;
    if (p.synthTune === 'scale') {                  // snap to the nearest note, and hold it a little
      const note = hzToNote(hz);
      if (this.held === null || Math.abs(note - this.held) > 0.8) {
        let best = Math.round(note), distance = 99;
        for (let n = Math.floor(note) - 3; n <= note + 3; n++) {
          if (PENTATONIC.includes(((n % 12) + 12) % 12) && Math.abs(n - note) < distance) { best = n; distance = Math.abs(n - note); }
        }
        this.held = best;
      }
      hz = noteToHz(this.held);
    }
    return [hz * Math.pow(2, p.synthOctave)];
  }

  carrier(notes, glide) {
    const { phase } = this, sound = this.p.synthSound;
    const copies = sound === 'choir' ? 3 : 1;
    let sum = 0, v = 0;
    this.vibrato += 5.2 / sampleRate; if (this.vibrato > 1) this.vibrato -= 1;
    const vib = sound === 'choir' ? 1 + Math.sin(this.vibrato * 2 * Math.PI) * 0.005 : 1;
    for (const note of notes) {
      for (let c = 0; c < copies; c++, v++) {
        const dt = Math.min(note * glide * vib * (1 + (c - (copies - 1) / 2) * 0.009) / sampleRate, 0.4);
        let t = phase[v] + dt; if (t >= 1) t -= 1; phase[v] = t;
        if (sound === 'square') { const u = t < 0.5 ? t + 0.5 : t - 0.5; sum += (t < 0.5 ? 1 : -1) + polyBlep(t, dt) - polyBlep(u, dt); }
        else sum += 2 * t - 1 - polyBlep(t, dt);
      }
    }
    sum /= Math.sqrt(v);
    // Saw and square get brighter (so consonants stay clear), soft and choir stay mellow.
    const bright = sound === 'soft' ? 0.35 : sound === 'choir' ? 0.75 : 0.93;
    const out = sum - this.lastCarrier * bright; this.lastCarrier = sum;
    return out * 2;
  }

  process(inputs, outputs) {
    const input = inputs[0][0], out = outputs[0][0], p = this.p, now = this.now, n = out.length;
    for (const key in now) { now[key] += (p[key] - now[key]) * 0.08; if (Math.abs(p[key] - now[key]) < 1e-4) now[key] = p[key]; }
    const ring = this.ring, mask = ring.length - 1;
    const grain = 0.05 * sampleRate, ratio = Math.pow(2, p.harmonySteps / 12);
    if (now.tune > 1e-4) this.autotune ??= new Autotune(); else this.autotune = null;
    const synthOn = now.synth > 1e-4;
    const notes = synthOn ? this.synthNotes() : null;
    let glide = 1;
    if (synthOn && notes.length === 1) {            // slide between notes instead of jumping
      this.hz += (notes[0] - this.hz) * (1 - Math.exp(-n / sampleRate / 0.018)); glide = this.hz / notes[0];
    }
    const bits = Math.pow(2, 11 - now.crush * 8), hold = 1 + now.crush * 11;

    for (let i = 0; i < n; i++) {
      let dry = input ? input[i] : 0;
      if (now.tune > 1e-4) {                        // everything after this hears the tuned voice
        const tuned = this.autotune.run(dry, p);
        dry = dry * (1 - now.tune) + tuned * now.tune;
      }
      let x = dry;

      ring[this.at & mask] = dry;
      if (now.harmony > 1e-4) {                     // a second voice, some notes up or down
        this.shift = (this.shift + (1 - ratio) / grain) % 1; if (this.shift < 0) this.shift += 1;
        let voice = 0;
        for (let k = 0; k < 2; k++) {
          const f = (this.shift + k * 0.5) % 1, back = this.at - f * grain - 2, whole = Math.floor(back), part = back - whole;
          const a = ring[whole & mask], b = ring[(whole + 1) & mask], s = Math.sin(Math.PI * f);
          voice += (a + (b - a) * part) * s * s;
        }
        x = (dry + voice * now.harmony * 1.3) / Math.sqrt(1 + now.harmony * now.harmony);
      }
      this.at = (this.at + 1) & 0x3fffffff;

      if (synthOn) {
        this.tracker.push(dry);
        const loud = Math.abs(dry); this.loud += (loud - this.loud) * (loud > this.loud ? 0.004 : 0.0006);
        if (this.loud < 0.02) this.wasQuiet = true;
        else if (this.wasQuiet && this.loud > 0.035) {   // a new syllable: next note of the made-up tune
          this.wasQuiet = false;
          this.step = Math.max(0, Math.min(6, this.step + [-2, -1, -1, 1, 1, 2, 3][Math.floor(Math.random() * 7)]));
        }
        const bright = dry - this.lastIn * 0.9; this.lastIn = dry;   // lift the highs, as phones do for speech
        // "s" and "f" need noise rather than a note, but noise in a vowel sounds hoarse.
        this.hiss += ((this.tracker.voiced ? 0.04 : 1) - this.hiss) * 0.002;
        const noise = (Math.random() * 2 - 1) * this.hiss;
        const wave = this.carrier(notes, glide);
        let talk = 0;
        for (let b = 0; b < BANDS; b++) {
          const level = Math.abs(this.voiceBands[b].run(bright));
          this.env[b] += (level - this.env[b]) * (level > this.env[b] ? this.attack : this.release);
          talk += this.synthBands[b].run(b > 15 ? wave + noise : wave + noise * 0.05) * this.env[b];
        }
        talk = this.mellow = talk + this.mellow * 0.88;           // undo the lifted highs
        // Match the synth's loudness to her voice.
        const a = 1.5e-4;
        if (loud > 0.01) { this.dryPower += (dry * dry - this.dryPower) * a; this.synthPower += (talk * talk - this.synthPower) * a; }
        this.match += (Math.min(Math.sqrt(this.dryPower / (this.synthPower + 1e-9)), 60) - this.match) * 0.0005;
        // Clarity: the crisp top of the real voice on top of the synth.
        this.high1 += (dry - this.high1) * 0.36; const h = dry - this.high1;
        this.high2 += (h - this.high2) * 0.36; const crisp = h - this.high2;
        const synth = talk * this.match * 0.9 + crisp * p.synthClarity / 100 * 1.6;
        x = x * Math.cos(now.synth * Math.PI / 2) + synth * Math.sin(now.synth * Math.PI / 2);
      }

      if (now.robot > 1e-4) {
        this.robotPhase += p.robotHz / sampleRate; if (this.robotPhase > 1) this.robotPhase -= 1;
        x = x * (1 - now.robot) + x * Math.sin(this.robotPhase * 2 * Math.PI) * now.robot * 1.5;
      }
      if (now.crush > 1e-4) {
        if (++this.holdCount >= hold) { this.holdCount -= hold; this.holdValue = Math.round(x * bits) / bits; }
        x = this.holdValue;
      }
      out[i] = Number.isFinite(x) ? x : 0;
    }
    return true;
  }
}

registerProcessor('voice-fx', VoiceFxProcessor);
