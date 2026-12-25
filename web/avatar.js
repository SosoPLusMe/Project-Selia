// The avatar page: shows the VRM model with a transparent background and speaks
// whatever the stream server sends it, with the voice effects (voicefx.js),
// moving the mouth from the audio itself. How she moves is in motion.js, and
// the list of moves, poses and feelings is in moves.js.
//
// URL options (add to the OBS Browser Source URL):
//   ?framing=bust|half|full   how much of the body the camera shows (default half)
//   ?subs=0                   hide subtitles      ?question=0   hide the question card
//   ?obs                      act as if inside OBS (no checkerboard / debug box)
//   ?mirror                   a silent copy that only watches, for the control page

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from '@pixiv/three-vrm-animation';
import { Motion } from './motion.js';
import { MOVES } from './moves.js';
import { VoiceFX } from './voicefx.js';

const params = new URLSearchParams(location.search);
const IN_OBS = !!window.obsstudio || params.has('obs');
const MIRROR = params.has('mirror');
const SHOW_SUBS = params.get('subs') !== '0';
const SHOW_QUESTION = params.get('question') !== '0';

const subsEl = document.getElementById('subs');
const questionEl = document.getElementById('question');
const hudEl = document.getElementById('hud');
const unlockEl = document.getElementById('unlock');
if (MIRROR) document.body.classList.add('mirror');
else if (!IN_OBS) { document.body.classList.add('checker'); hudEl.hidden = false; }

// ---------------------------------------------------------------- scene
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setClearColor(0x000000, 0);          // fully transparent background
renderer.setPixelRatio(MIRROR ? Math.min(window.devicePixelRatio, 1.5) : window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();               // no scene.background: stays transparent
const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.1, 20);
const light = new THREE.DirectionalLight(0xffffff, Math.PI);
light.position.set(0.5, 1.5, 2);
scene.add(light);
scene.add(new THREE.AmbientLight(0xffffff, 0.4));

const lookTarget = new THREE.Object3D();       // what the eyes follow (near the camera)
scene.add(lookTarget);

let cameraTarget = new THREE.Vector3(0, 1.2, 0);
window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  frameCamera();
});

// ---------------------------------------------------------------- state
let vrm = null;
let motion = null;
let mixer = null;
let activeAction = null;                       // a .vrma animation that is playing
const clock = new THREE.Clock();
let hudText = 'loading model...';

const mouth = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
let mouthLevel = 0;
let ratioAvg = 0;
let speaking = null;                           // {id, part, words, wordEnds, text}

// ---------------------------------------------------------------- loading
async function loadModel() {
  const config = await configReady;
  if (!config.model_url) { hudText = 'no avatar yet: put a .vrm file in the avatars folder, then reload'; return; }
  const loader = new GLTFLoader();
  loader.register(parser => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(config.model_url);
  vrm = gltf.userData.vrm;
  if (MIRROR) await shrinkTextures(gltf.scene);
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(vrm);                    // old VRM 0.x models face the other way
  vrm.scene.traverse(obj => { obj.frustumCulled = false; });
  scene.add(vrm.scene);
  vrm.lookAt.target = lookTarget;
  mixer = new THREE.AnimationMixer(vrm.scene);
  mixer.addEventListener('finished', () => { activeAction?.stop(); activeAction = null; });

  frameCamera();
  motion = new Motion(vrm);
  for (let i = 0; i < 30; i++) motion.update(0.1, 0);    // arms down before the first frame
  motion.fading = motion.current = null;
  vrm.update(0);
  hudText = `avatar: ${decodeURIComponent(config.model_url.split('/').pop())}`;
}

// The small copy doesn't need full-size textures: this saves about 100 MB of
// graphics memory, which the language model and OBS are short of.
async function shrinkTextures(root) {
  const found = new Set();
  root.traverse(({ material }) => { for (const m of [].concat(material || [])) for (const value of Object.values(m)) if (value?.isTexture && value.image?.width > 1024) found.add(value.source); });
  await Promise.all([...found].map(async source => {
    const big = source.data;
    source.data = await createImageBitmap(big, { resizeWidth: big.width / 2, resizeHeight: big.height / 2, resizeQuality: 'high' });
    source.needsUpdate = true;
    big.close?.();
  }));
}

function frameCamera() {
  if (!vrm) return;
  const head = new THREE.Vector3();
  vrm.humanoid.getNormalizedBoneNode('head').getWorldPosition(head);
  const top = head.y + 0.3;                    // the head bone is at the neck end; leave room for hair
  const framing = params.get('framing') || 'half';
  const viewHeight = { bust: 0.62, half: 1.05, full: top * 1.12 }[framing] || 1.05;
  cameraTarget.set(0, top - viewHeight / 2, 0);
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const distance = (viewHeight / 2) / Math.tan(halfFov);
  camera.position.set(0, cameraTarget.y, distance);
  camera.lookAt(cameraTarget);
  camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------- gestures
const vrmaCache = {};
async function playGesture(name) {
  if (!name || !vrm) return;
  if (MOVES[name]) { motion.play(name); return; }         // anything else is a .vrma file
  try {
    if (!vrmaCache[name]) {
      const loader = new GLTFLoader();
      loader.register(parser => new VRMAnimationLoaderPlugin(parser));
      const gltf = await loader.loadAsync(`/animations/${encodeURIComponent(name)}.vrma`);
      vrmaCache[name] = createVRMAnimationClip(gltf.userData.vrmAnimations[0], vrm);
    }
    activeAction?.stop();
    activeAction = mixer.clipAction(vrmaCache[name]);
    activeAction.reset();
    activeAction.setLoop(THREE.LoopOnce, 1);
    activeAction.play();
  } catch (err) {
    console.warn(`No gesture or animation called "${name}"`, err);
  }
}

// ---------------------------------------------------------------- audio + lip sync
const audioEl = new Audio();
audioEl.preservesPitch = false;                // her "size" plays the clip faster or slower
let audioCtx = null, analyser = null, timeData = null, freqData = null, fx = null, audioReady = null;

function ensureAudioGraph() {
  audioReady ??= (async () => {
    audioCtx = new AudioContext();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.4;
    timeData = new Float32Array(analyser.fftSize);
    freqData = new Uint8Array(analyser.frequencyBinCount);
    const source = audioCtx.createMediaElementSource(audioEl);
    source.connect(analyser);                    // the mouth follows the clean voice, without echoes
    if (MIRROR) {                                // moves its mouth, but makes no sound
      const mute = audioCtx.createGain(); mute.gain.value = 0;
      analyser.connect(mute); mute.connect(audioCtx.destination);
      return;
    }
    fx = await VoiceFX.create(audioCtx);
    source.connect(fx.input);
    fx.output.connect(audioCtx.destination);
  })();
  return audioReady;
}

function bandLevel(ear, fromHz, toHz) {
  const hzPerBin = ear.context.sampleRate / ear.fftSize;
  const a = Math.floor(fromHz / hzPerBin), b = Math.ceil(toHz / hzPerBin);
  let sum = 0;
  for (let i = a; i <= b; i++) sum += freqData[i];
  return sum / (b - a + 1);
}

let preview = null;                             // the control page's own preview sound, when it plays one
function hear(node) {
  preview = node;
  if (node) { timeData ??= new Float32Array(1024); freqData ??= new Uint8Array(512); }
  if (motion && !speaking) motion.speaking = !!node;
}

function updateMouth(dt) {
  let level = 0, vowel = 'aa';
  const ear = preview || (speaking && analyser && !audioEl.paused && audioCtx.state === 'running' ? analyser : null);
  if (ear) {
    ear.getFloatTimeDomainData(timeData);
    let sumSquares = 0;
    for (const v of timeData) sumSquares += v * v;
    const rms = Math.sqrt(sumSquares / timeData.length);
    level = Math.min(Math.max((rms - 0.012) * 9, 0), 1);
    // Rough vowel guess from where the energy is: bright sounds -> "ee/ih",
    // dark sounds -> "oh/ou", in between -> "aa". Good enough to look alive.
    ear.getByteFrequencyData(freqData);
    const low = bandLevel(ear, 250, 900), high = bandLevel(ear, 1800, 4200);
    const ratio = high / (low + 1);
    // Compare with this voice's own average, so any voice gets a mix of shapes.
    if (level > 0.05) ratioAvg += (ratio - ratioAvg) * 0.02;
    const rel = ratio / (ratioAvg || ratio || 1);
    vowel = rel > 1.3 ? 'ee' : rel > 1.1 ? 'ih' : rel < 0.7 ? 'ou' : rel < 0.88 ? 'oh' : 'aa';
  } else if (speaking && (speaking.silent || audioCtx?.state !== 'running')) {
    level = 0.35 + Math.sin(performance.now() / 90) * 0.3;   // no audio: flap gently
  }
  const up = 1 - Math.exp(-dt * 30), down = 1 - Math.exp(-dt * 14);
  mouthLevel += (level - mouthLevel) * (level > mouthLevel ? up : down);
  for (const name of Object.keys(mouth)) {
    // The chosen vowel, plus a bit of "aa" so the mouth always opens.
    const target = name === vowel ? mouthLevel * 0.85 : name === 'aa' ? mouthLevel * 0.3 : 0;
    mouth[name] += (target - mouth[name]) * up;
  }
}

// ---------------------------------------------------------------- speaking
let currentId = null;
let subsHideTimer = null;

function b64ToUrl(b64) {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
}

// For subtitles: where in the text each spoken word ends.
function wordEnds(text, words) {
  const ends = [];
  let cursor = 0;
  const lower = text.toLowerCase();
  for (const [, , word] of words) {
    const at = lower.indexOf(String(word).toLowerCase(), cursor);
    if (at >= 0) cursor = at + String(word).length;
    ends.push(cursor);
  }
  return ends;
}

// Only the sentence being spoken, so the subtitle never grows huge.
function currentSentence(text, end) {
  const before = text.slice(0, end);
  const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('\n'));
  return before.slice(start + 1).trim();
}

function updateSubs() {
  if (!speaking || speaking.kind !== 'reply' || !SHOW_SUBS) return;
  let end = speaking.text.length;
  if (speaking.words.length && !speaking.silent) {
    const t = audioEl.currentTime;
    let i = -1;
    while (i + 1 < speaking.words.length && speaking.words[i + 1][0] <= t) i++;
    end = i >= 0 ? speaking.wordEnds[i] : 0;
  }
  const line = currentSentence(speaking.text, end);
  if (subsEl.textContent !== line) subsEl.textContent = line;
  subsEl.classList.toggle('show', line.length > 0);
}

async function playPart(part, id) {
  if (part.audio) {
    await ensureAudioGraph();
    if (part.fx) fx?.set(part.fx);
  }
  return new Promise(resolve => {
    if (currentId !== id) return resolve();
    speaking = {
      id, kind: part.kind, text: part.text || '', words: part.words || [],
      wordEnds: wordEnds(part.text || '', part.words || []), silent: !part.audio, resolve,
    };
    if (!part.audio) {                         // TTS failed: show the text for a while
      setTimeout(resolve, Math.max(1500, speaking.text.length * 65));
      return;
    }
    audioCtx.resume();
    // The clips end in almost a second of silence. Stop waiting right after her last word.
    const last = speaking.words.at(-1);
    if (last) speaking.endAt = last[0] + last[1] + 0.25;
    const url = b64ToUrl(part.audio), finish = () => { resolve(); setTimeout(() => URL.revokeObjectURL(url), 5000); };
    audioEl.src = url;
    speaking.resolve = audioEl.onended = audioEl.onerror = finish;
    audioEl.playbackRate = part.speed || 1;
    audioEl.play().catch(error => {
      if (error.name === 'AbortError') return;    // skipped before it started
      // A normal browser blocks sound until you click once. OBS doesn't.
      if (!MIRROR) unlockEl.style.display = 'flex';
      speaking.silent = true;
      setTimeout(resolve, Math.max(1500, speaking.text.length * 65));
    });
  });
}

let line = null;                               // pieces still to say; `open` = more are on their way

async function speak(msg) {
  stopSpeaking(false);
  currentId = msg.id;
  const mine = line = { parts: [...msg.parts], open: !!msg.open, wake: null };
  clearTimeout(subsHideTimer);

  if (SHOW_QUESTION && msg.question) {
    questionEl.innerHTML = '';
    const name = document.createElement('b');
    name.textContent = msg.question.name + ': ';
    questionEl.append(name, document.createTextNode(msg.question.text));
    questionEl.classList.add('show');
  }
  for (let first = true; ; first = false) {
    while (!mine.parts.length && mine.open) {    // the next sentence isn't ready yet
      if (motion) motion.speaking = false;
      await new Promise(resolve => { mine.wake = resolve; });
      if (currentId !== msg.id) return;
    }
    const part = mine.parts.shift();
    if (!part) break;
    // While reading a message out she's already reacting to it; her answer has its own mood.
    if (first && part.kind === 'reply') { motion?.setThinking(false); motion?.feel(msg.feeling, msg.gesture); }
    if (motion) motion.speaking = true;
    await playPart(part, msg.id);
    if (currentId !== msg.id) return;
    speaking = null;
  }
  finishSpeaking(msg);
}

function finishSpeaking(msg) {
  speaking = null;
  currentId = null;
  if (motion) motion.speaking = false;
  if (msg.more) motion?.setThinking(true);       // the answer is still being written
  else {
    motion?.calm();
    subsHideTimer = setTimeout(hideText, 2500);
  }
  send({ type: 'done', id: msg.id });
}

function hideText() { subsEl.classList.remove('show'); questionEl.classList.remove('show'); }

function stopSpeaking(report = true) {
  if (motion) motion.speaking = false;
  if (!currentId) return;
  const id = currentId, was = speaking;
  audioEl.pause();
  if (report) fx?.hush();                        // Skip: no echoes left ringing
  speaking = null;
  currentId = null;
  was?.resolve?.();
  line?.wake?.();
  motion?.calm();
  hideText();
  if (report) send({ type: 'done', id });
}

unlockEl.addEventListener('click', () => {
  unlockEl.style.display = 'none';
});
document.addEventListener('click', () => { ensureAudioGraph().then(() => audioCtx.resume()); unlockEl.style.display = 'none'; });

// ---------------------------------------------------------------- server connection
let ws = null;
let calmTimer = null;
function send(obj) { if (!MIRROR && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }

async function connect() {
  const { version } = await configReady;         // the server reloads this page when it's out of date
  ws = new WebSocket(`ws://${location.host}/ws?role=${MIRROR ? 'mirror' : 'avatar'}&v=${encodeURIComponent(version)}`);
  ws.onopen = () => { hudText = hudText.replace(/ \| .*$/, '') + ' | connected'; };
  ws.onclose = () => { hudText = hudText.replace(/ \| .*$/, '') + ' | server offline, retrying'; setTimeout(connect, 2000); };
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.type === 'speak') speak(msg);
    else if (msg.type === 'part') { if (msg.id === currentId) { if (msg.part) line.parts.push(msg.part); if (msg.last) line.open = false; line.wake?.(); } }
    else if (msg.type === 'stop') stopSpeaking(true);
    else if (msg.type === 'gesture') playGesture(msg.name);
    else if (msg.type === 'thinking') { motion?.setThinking(msg.on); if (!msg.on && !speaking) { motion?.calm(); subsHideTimer ??= setTimeout(hideText, 2500); } }
    else if (msg.type === 'react') {
      motion?.feel(msg.feeling, msg.gesture);
      clearTimeout(calmTimer);
      if (msg.hold) calmTimer = setTimeout(() => { if (!speaking) motion?.calm(); }, msg.hold * 1000);
    }
    else if (msg.type === 'voice') fx?.set(msg.fx);
    else if (msg.type === 'hidden') hide(msg.on);
    else if (msg.type === 'reload') location.reload();
  };
}

// ---------------------------------------------------------------- main loop
let fpsFrames = 0, fpsTime = 0, fps = 0;
// Hidden: she fades out but keeps talking, with subtitles. Once she's gone she
// isn't drawn at all, which leaves the graphics card to everything else.
let hiddenAt = Infinity, drawn = 0, resting = false;           // resting: the control page slid her away
function hide(on) {
  renderer.domElement.style.transition = vrm ? '' : 'none';     // still loading: no fade, so she never flashes up
  document.body.classList.toggle('hidden', on);
  hiddenAt = on && !MIRROR ? (vrm ? performance.now() + 600 : 0) : Infinity;
}

let lastFrame = 0;
function tick(now = 0) {
  requestAnimationFrame(tick);
  if (MIRROR && now - lastFrame < 30) return;    // 30 frames a second is plenty here, and leaves the GPU to OBS
  lastFrame = now;
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  if (vrm) {
    updateMouth(dt);
    mixer.update(dt);
    if (!activeAction) {
      const look = motion.update(dt, mouthLevel);
      lookTarget.position.set(camera.position.x + look.x, camera.position.y + look.y, camera.position.z);
    }
    for (const [name, value] of Object.entries(mouth)) vrm.expressionManager.setValue(name, Math.max(value, name === 'aa' ? motion.mouthOpen : 0));
    updateSubs();
    if (speaking?.endAt && audioEl.currentTime >= speaking.endAt) speaking.resolve();
    vrm.update(dt);
  }
  if (now < hiddenAt && !resting) { renderer.render(scene, camera); drawn++; }

  fpsFrames++; fpsTime += dt;
  if (fpsTime > 1) { fps = Math.round(fpsFrames / fpsTime); fpsFrames = 0; fpsTime = 0; }
  if (!IN_OBS) hudEl.textContent = `${hudText} | ${fps} fps`;
}

const configReady = fetch('/api/config').then(response => response.json());
loadModel().catch(err => { hudText = 'model failed to load: ' + err; console.error(err); });
connect();
tick();

// Handy from the browser console: avatar.gesture('wave'), avatar.motion.feel('smug')
window.avatar = { gesture: playGesture, hear, rest(on) { resting = on; }, get drawn() { return drawn; }, get level() { return mouthLevel; }, get speaking() { return !!speaking; }, get audio() { return audioCtx?.state; }, get motion() { return motion; }, get vrm() { return vrm; }, get fx() { return fx; }, renderer, scene, camera };
