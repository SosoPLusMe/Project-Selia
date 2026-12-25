// Voice effects, shared by the avatar page (what the stream hears) and the
// control page (what you hear when you preview). Same code, same sound.
//
//   const fx = await VoiceFX.create(audioContext);
//   source.connect(fx.input); fx.output.connect(audioContext.destination);
//   fx.set(voiceSettings);         // the names are in voice_settings.py
//
// Path: worklet (autotune, harmony, synth, robot, crunch) -> tone -> grit -> radio ->
//       thicken -> wobble -> + echo + room -> volume -> limiter

const clamp01 = v => Math.max(0, Math.min(1, v));

// Her "size" plays the clip faster or slower, like a tape: smaller means
// higher. The server asks Edge for the opposite speed, so the pace stays.
export const sizeToRate = size => Math.pow(2, (size || 0) / 12);

function curve(amount) {                        // soft distortion
  const points = new Float32Array(2049), k = 1 + amount * 24, top = Math.tanh(k);
  for (let i = 0; i < points.length; i++) points[i] = Math.tanh((i / 1024 - 1) * k) / top;
  return points;
}

// Distortion also makes things much louder. This is how much to turn it back
// down, worked out at the level her voice usually has.
const curveLevel = amount => { const k = 1 + amount * 24, usual = 0.15; return usual / (Math.tanh(k * usual) / Math.tanh(k)); };

function roomSound(ctx, seconds) {              // a made-up room: noise that fades away
  const length = Math.ceil(ctx.sampleRate * seconds), buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    let smooth = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length, soft = 0.75 - t * 0.6;       // walls soak up the highs over time
      smooth += ((Math.random() * 2 - 1) - smooth) * soft;
      data[i] = smooth * Math.pow(10, -3 * t) * Math.min(1, i / (ctx.sampleRate * 0.004));
    }
  }
  return buffer;
}

export class VoiceFX {
  static async create(ctx) {
    let worklet = null;
    try {
      await ctx.audioWorklet.addModule('/web/voicefx-worklet.js');
      worklet = new AudioWorkletNode(ctx, 'voice-fx', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: 1, channelCountMode: 'explicit',
      });
    } catch (error) {
      console.warn('Autotune, synth, harmony, robot and crunch are off: no AudioWorklet here.', error);
    }
    return new VoiceFX(ctx, worklet);
  }

  constructor(ctx, worklet) {
    this.ctx = ctx; this.worklet = worklet;
    const gain = v => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const filter = (type, hz, q = 0.7) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = hz; f.Q.value = q; return f; };
    const chain = (...nodes) => { nodes.reduce((a, b) => { a.connect(b); return b; }); return nodes.at(-1); };

    this.input = gain(1); this.output = gain(1);
    this.bass = filter('lowshelf', 220); this.mid = filter('peaking', 1300, 0.8); this.treble = filter('highshelf', 4200);
    let node = worklet ? chain(this.input, worklet, this.bass, this.mid, this.treble) : chain(this.input, this.bass, this.mid, this.treble);

    // Effects that fade between untouched and changed sound.
    const blend = (from, makeWet) => {
      const dry = gain(1), wet = gain(0), sum = gain(1);
      from.connect(dry); dry.connect(sum); makeWet(from).connect(wet); wet.connect(sum);
      return { dry, wet, sum };
    };
    this.gritShape = ctx.createWaveShaper(); this.gritShape.oversample = '4x'; this.gritShape.curve = curve(0.3);
    this.grit = blend(node, from => chain(from, this.gritShape, filter('lowpass', 7500)));
    const radioShape = ctx.createWaveShaper(); radioShape.curve = curve(0.12);
    this.radio = blend(this.grit.sum, from => chain(from, filter('highpass', 480), filter('highpass', 480), radioShape, filter('lowpass', 2900), filter('peaking', 1700, 1.2)));
    node = this.radio.sum;

    // Thicken: two slightly wandering copies, left and right.
    this.thickWet = gain(0); const thickSum = gain(1);
    node.connect(thickSum);
    [[0.017, 0.7, -0.8], [0.026, 0.9, 0.8]].forEach(([time, hz, side]) => {
      const delay = ctx.createDelay(0.1), lfo = ctx.createOscillator(), depth = gain(0.0028), pan = ctx.createStereoPanner();
      delay.delayTime.value = time; lfo.frequency.value = hz; pan.pan.value = side;
      lfo.connect(depth); depth.connect(delay.delayTime); lfo.start();
      chain(node, delay, pan, this.thickWet);
    });
    this.thickWet.connect(thickSum);

    // Wobble: a delay that breathes in and out bends the pitch.
    const wobble = ctx.createDelay(0.1); wobble.delayTime.value = 0.012;
    this.wobbleLfo = ctx.createOscillator(); this.wobbleDepth = gain(0);
    this.wobbleLfo.connect(this.wobbleDepth); this.wobbleDepth.connect(wobble.delayTime); this.wobbleLfo.start();
    thickSum.connect(wobble);

    const mix = gain(1);
    wobble.connect(mix);
    this.echoSend = gain(0); this.echoDelay = ctx.createDelay(1.5); this.echoRepeat = gain(0);
    chain(wobble, this.echoSend, this.echoDelay, filter('lowpass', 3600), this.echoRepeat, this.echoDelay);
    this.echoDelay.connect(mix);
    this.roomSend = gain(0); this.room = ctx.createConvolver();
    chain(wobble, this.roomSend, this.room, mix);

    this.volume = gain(1);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4; limiter.knee.value = 3; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.12;
    chain(mix, this.volume, limiter, this.output);
  }

  set(v) {
    const at = this.ctx.currentTime, to = (param, value, time = 0.03) => param.setTargetAtTime(value, at, time);
    const on = (key, amount) => (v[`${key}_on`] ? clamp01(v[amount] / 100) : 0);

    this.worklet?.port.postMessage({
      tune: v.autotune_on ? 1 : 0, tuneMode: v.autotune_mode, tuneScale: v.autotune_scale, tuneKey: v.autotune_key, tuneNote: v.autotune_note,
      tuneStrength: clamp01(v.autotune_strength / 100), tuneGlide: v.autotune_glide / 1000, tuneVibrato: clamp01(v.autotune_vibrato / 100),
      harmony: on('harmony', 'harmony_mix'), harmonySteps: v.harmony_steps,
      synth: on('synth', 'synth_mix'), synthSound: v.synth_sound, synthTune: v.synth_tune,
      synthNote: v.synth_note, synthOctave: v.synth_octave, synthClarity: v.synth_clarity,
      robot: on('robot', 'robot_mix'), robotHz: v.robot_speed, crush: on('crunch', 'crunch'),
    });
    to(this.bass.gain, v.bass); to(this.mid.gain, v.mid); to(this.treble.gain, v.treble);

    const grit = on('grit', 'grit'), radio = on('radio', 'radio');
    if (grit && this.gritAmount !== grit) { this.gritShape.curve = curve(grit); this.gritAmount = grit; }
    to(this.grit.wet.gain, grit ? curveLevel(grit) * 0.9 : 0); to(this.grit.dry.gain, grit ? 0.15 * (1 - grit) : 1);
    to(this.radio.wet.gain, radio * curveLevel(0.12) * 1.25); to(this.radio.dry.gain, 1 - radio);
    to(this.thickWet.gain, on('thicken', 'thicken') * 0.8);
    to(this.wobbleLfo.frequency, v.wobble_speed);
    // Same bend in pitch at any speed: a faster wobble needs a smaller swing.
    to(this.wobbleDepth.gain, v.wobble_on ? Math.min(0.011, v.wobble_depth / 100 * 0.05 / (2 * Math.PI * v.wobble_speed)) : 0);
    to(this.echoSend.gain, on('echo', 'echo_mix') * 0.9); to(this.echoRepeat.gain, v.echo_on ? v.echo_repeat / 100 : 0);
    to(this.echoDelay.delayTime, v.echo_time / 1000, 0.08);
    const room = on('room', 'room_mix');
    if (room && this.roomSize !== v.room_size) { this.room.buffer = roomSound(this.ctx, v.room_size); this.roomSize = v.room_size; }
    to(this.roomSend.gain, room * 1.4);
    to(this.volume.gain, v.volume / 100);
  }

  // Cut the sound dead, echoes included (Skip), then open up again.
  hush() {
    const g = this.output.gain, at = this.ctx.currentTime;
    g.cancelScheduledValues(at); g.setTargetAtTime(0, at, 0.02); g.setTargetAtTime(1, at + 0.5, 0.05);
  }
}
