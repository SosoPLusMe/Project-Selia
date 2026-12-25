// The control page. Talks to server.py over a WebSocket.
// She stands on the left as a silent copy of the avatar page. The Voice page
// plays previews right here, through the same effects (voicefx.js) as the
// stream, so nothing goes out until "Use on stream".

import { VoiceFX } from './voicefx.js';
import { MOVES, FEELINGS, label } from './moves.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const send = message => { if (ws?.readyState === 1) ws.send(JSON.stringify(message)); };
let ws, state = {}, toastTimer;
const NAME = (await (await fetch('/api/config')).json()).name;
document.title = NAME + "'s room"; document.querySelectorAll('[data-name]').forEach(node => { node.textContent = NAME; });

function toast(text, action, run) {
  $('toast').replaceChildren(text, ...(action ? [el('button', { textContent: action, onclick: () => { run(); $('toast').hidden = true; } })] : []));
  $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, action ? 8000 : 3500);
}

// ---------------------------------------------------------------- building blocks
let count = 0;
function slider({ text, min, max, step = 1, value, format = v => v, ends, reset, onInput, onChange }) {
  const input = el('input', { type: 'range', min, max, step, id: `s${++count}` });
  const output = el('output', { htmlFor: input.id }), name = el('label', { htmlFor: input.id, textContent: text });
  const show = () => {
    const at = v => (v - min) / (max - min) * 100, now = at(+input.value), zero = min < 0 && max > 0 ? at(0) : 0;
    input.style.setProperty('--from', Math.min(now, zero) + '%'); input.style.setProperty('--to', Math.max(now, zero) + '%');
    output.textContent = format(+input.value); input.setAttribute('aria-valuetext', output.textContent);
  };
  input.oninput = () => { show(); onInput?.(+input.value); };
  input.onchange = () => onChange?.(+input.value);
  if (reset !== undefined) { name.title = 'Double-click to reset'; name.ondblclick = () => { input.value = reset; input.oninput(); input.onchange(); }; }
  const box = el('div', { className: 'slider' }, name, output, input);
  if (ends) box.append(el('div', { className: 'ends' }, el('span', { textContent: ends[0] }), el('span', { textContent: ends[1] })));
  box.set = v => { input.value = v; show(); };
  box.busy = () => input.matches(':active');
  box.set(value ?? min);
  return box;
}
function toggle(text, onToggle) {
  const button = el('button', { type: 'button', className: 'switch' });
  button.setAttribute('role', 'switch'); button.setAttribute('aria-label', text);
  button.set = on => button.setAttribute('aria-checked', !!on);
  button.onclick = () => { const on = button.getAttribute('aria-checked') !== 'true'; button.set(on); onToggle(on); };
  button.set(false);
  return button;
}
function setting(text, onToggle) {                                 // a switch with its text in front
  const power = toggle(text, onToggle), row = el('div', { className: 'setting', onclick: e => { if (e.target !== power) power.click(); } }, el('span', { textContent: text }), power);
  row.set = power.set;
  return row;
}
function choices(options, onPick, className = '') {                // [[value, text], ...]
  const box = el('div', { className: `pick ${className}` }); box.setAttribute('role', 'radiogroup');
  for (const [value, text] of options) {
    const button = el('button', { type: 'button', textContent: text, onclick: () => { box.set(value); onPick(value); } });
    button.dataset.value = value; button.setAttribute('role', 'radio'); box.append(button);
  }
  box.set = value => { for (const b of box.children) b.setAttribute('aria-checked', b.dataset.value === String(value)); };
  return box;
}

// ---------------------------------------------------------------- pages and looks
const PAGES = ['voice', 'chat', 'moves', 'memory', 'settings'];
function openPage(name) {
  for (const page of PAGES) { $('page-' + page).hidden = page !== name; $('tab-' + page).setAttribute('aria-selected', page === name); $('tab-' + page).tabIndex = page === name ? 0 : -1; }
  history.replaceState(null, '', '#' + name);
  if (name === 'chat') $('log').scrollTop = 1e9;
}
PAGES.forEach((page, i) => {
  $('tab-' + page).onclick = () => openPage(page);
  $('tab-' + page).onkeydown = e => { const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (step) { const next = $('tab-' + PAGES[(i + step + PAGES.length) % PAGES.length]); next.focus(); next.click(); } };
});
const looks = document.querySelectorAll('[data-look]');
function setLook(name) { document.documentElement.dataset.theme = name; localStorage.setItem('look', name); looks.forEach(b => b.setAttribute('aria-checked', b.dataset.look === name)); }
looks.forEach(b => { b.onclick = () => setLook(b.dataset.look); });
setLook(document.documentElement.dataset.theme);

// ---------------------------------------------------------------- the avatar
let her = null;                                                    // the silent copy of the avatar page
const herself = () => { try { return her?.contentWindow?.avatar; } catch { return null; } };
const page = document.documentElement, top = document.querySelector('.stage-top'), desk = document.querySelector('.desk');
let resting, leaving;
// Slides her panel in or out. While she's away her status, Skip, Pause and
// "Say this on stream" sit above the tabs. She stops being drawn at once and is
// unloaded after a minute, so a quick peek is instant and a long one is free.
function slide(open) {
  localStorage.setItem('her', open ? 'on' : 'off');
  clearTimeout(resting); clearTimeout(leaving);
  page.classList.toggle('away', !open); $('stage').inert = !open;
  $('pull').setAttribute('aria-expanded', open); $('pull').title = open ? `Slide ${NAME} away (only on this page)` : `Bring ${NAME} back`;
  $('pull').setAttribute('aria-label', open ? `Slide ${NAME} away` : `Bring ${NAME} back`);
  if (open) {
    $('stage').insertBefore(top, desk); desk.append($('sayForm')); desk.style.minHeight = '';
    if (!her) { her = el('iframe', { src: '/?mirror&framing=half', title: `${NAME}, live` }); her.allow = 'autoplay'; $('her').append(her); }
    herself()?.rest(false);
  } else {
    desk.style.minHeight = desk.offsetHeight + 'px';                // or she'd change size while sliding out
    document.querySelector('.side').prepend(top); $('hide').before($('sayForm'));
    resting = setTimeout(() => herself()?.rest(true), 600);
    leaving = setTimeout(() => { her = null; $('her').replaceChildren(); }, 60000);
  }
}
$('pull').onclick = () => slide(page.classList.contains('away'));
slide(localStorage.getItem('her') !== 'off');
new ResizeObserver(() => document.querySelector('.stage').style.setProperty('--desk-height', desk.offsetHeight + 'px')).observe(desk);

const BULBS = 17, bulbs = [];
{
  const svg = (tag, attributes) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const key in attributes) node.setAttribute(key, attributes[key]); return node; };
  const sag = x => 8 + 46 * Math.sin(Math.PI * ((x / 300) % 1));       // two loops of string
  $('lights').append(svg('path', { d: 'M' + Array.from({ length: 61 }, (_, i) => `${i * 10} ${sag(i * 10).toFixed(1)}`).join(' L') }));
  for (let i = 0; i < BULBS; i++) { const x = 600 * (i + 0.5) / BULBS, bulb = svg('ellipse', { cx: x, cy: sag(x) + 7, rx: 6, ry: 6 }); bulbs.push(bulb); $('lights').append(bulb); }
  // The drawing stretches with the page, so keep the bulbs round.
  new ResizeObserver(([entry]) => bulbs.forEach(b => b.setAttribute('rx', 6 * 600 / Math.max(1, entry.contentRect.width)))).observe($('lights'));
}
function glow(time) {
  requestAnimationFrame(glow);
  if (time - glow.last < 45) return; glow.last = time;
  const avatar = herself(), trying = !!player.playing, level = avatar?.level ?? 0, lit = Math.ceil(level * (BULBS + 1) / 2), middle = (BULBS - 1) / 2;
  const talking = trying || (avatar ? !!avatar.speaking : /^(speaking|reading)/.test(state.status));
  page.classList.toggle('trying', trying); page.classList.toggle('on-air', talking && !trying);
  her?.classList.toggle('in', !!avatar?.vrm);
  if (page.classList.contains('away')) return;
  bulbs.forEach((bulb, i) => bulb.classList.toggle('lit', talking ? Math.abs(i - middle) < lit : (i * 7 + Math.floor(time / 900)) % 5 === 0));
}
glow.last = 0;

const QUICK = [['Wave', 'gesture', 'wave'], ['Laugh', 'react', 'laughing'], ['Cheer', 'gesture', 'cheer'], ['Shrug', 'gesture', 'shrug'], ['Gasp', 'react', 'shocked'], ['Pout', 'react', 'angry']];
for (const [text, type, name] of QUICK) $('quick').append(el('button', { type: 'button', textContent: text, onclick: () => send({ type, name }) }));

// ---------------------------------------------------------------- live settings and status
const minutes = s => (s < 60 ? `${s} seconds` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`);
const set = key => value => send({ type: 'set', key, value });
const switches = {
  read_aloud: setting('Read each message out first', set('read_aloud')),
  memory_enabled: setting('Remember things about people', set('memory_enabled')),
  idle_talk: setting('Talk without being asked', set('idle_talk')),
};
const dials = {
  surprise: slider({ text: 'Surprise', min: 0, max: 100, reset: 50, format: v => v + '%', ends: ['Predictable', 'Anything goes'], onChange: set('surprise') }),
  patience: slider({ text: 'Starts talking after about', min: 15, max: 600, step: 15, reset: 90, format: minutes, onChange: set('patience') }),
  idle_limit: slider({ text: 'Then stops after', min: 1, max: 20, reset: 3, format: v => (v === 1 ? '1 line' : `${v} lines`), onChange: set('idle_limit') }),
};
const idleNow = el('button', { type: 'button', textContent: 'Say something now', onclick: () => send({ type: 'idle_now' }) });
$('answering').append(switches.read_aloud, switches.memory_enabled, dials.surprise);
$('quiet').append(switches.idle_talk, dials.patience, dials.idle_limit, el('div', {}, idleNow));
document.querySelectorAll('[data-mode]').forEach(b => { b.onclick = () => set('mode')(b.dataset.mode); });
$('pause').onclick = () => set('paused')(!state.paused);
$('hide').onclick = () => set('hidden')(!state.hidden);
$('skip').onclick = () => send({ type: 'skip' });
$('reloadFilter').onclick = () => { send({ type: 'reload_filter' }); toast('Never-say list reloaded.'); };
$('reloadAvatar').onclick = () => { send({ type: 'reload_avatar' }); toast('Reloading the avatar.'); };
$('sayForm').onsubmit = e => { e.preventDefault(); const text = $('sayText').value.trim(); if (!text) return; if (state.busy) { toast(`${NAME} is still talking. Try again in a moment, or press Skip.`); return; } send({ type: 'say', text }); $('sayText').value = ''; };

function showState(s) {
  if (s.name !== NAME) { location.reload(); return; }              // renamed while this page was open
  state = s;
  const mood = s.feeling && s.feeling !== 'neutral' ? `, feeling ${s.feeling}` : '';
  $('status').textContent = (s.paused ? 'Paused: not answering chat' : s.status[0].toUpperCase() + s.status.slice(1) + mood) + (s.hidden ? '. Hidden on stream' : '');
  $('hide').textContent = s.hidden ? 'Show' : 'Hide'; $('hide').setAttribute('aria-pressed', s.hidden);
  $('pause').textContent = s.paused ? 'Resume' : 'Pause'; $('pause').setAttribute('aria-pressed', s.paused);
  $('skip').disabled = !s.busy; idleNow.disabled = s.busy || !s.avatars;
  for (const key in switches) switches[key].set(s[key]);
  for (const key in dials) if (!dials[key].busy()) dials[key].set(s[key]);
  document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-checked', b.dataset.mode === s.mode));
  $('model').textContent = s.model ? `AI: ${s.model}` : '';
  $('historyState').textContent = s.history_ready ? `Looks things up in ${s.history}` : `Not yet: ${s.history}`;
  $('queue').hidden = !s.queue.length; $('queue').textContent = `Next up: ${[...s.queue].reverse().join('   ·   ')}`;
  const notices = [];
  if (s.ai_problem) notices.push([`The AI isn't connected: ${s.ai_problem}. Messages wait until it is.`]);
  if (s.avatar_problem) notices.push([`About the avatar: ${s.avatar_problem}.`]);
  if (!s.avatars) notices.push([`${NAME} isn't in OBS yet, so nothing gets answered. Add this as a Browser Source: `, el('a', { href: '/', target: '_blank', textContent: location.origin })]);
  if (s.avatars > 1) notices.push([`${NAME} is open in ${s.avatars} places, so you may hear every line ${s.avatars === 2 ? 'twice' : s.avatars + ' times'}. Close the extra tab or OBS source.`]);
  if (!s.discord.startsWith('connected') && s.discord !== 'connecting') notices.push([s.discord === 'off' ? 'Discord is off, so only test messages get through.' : `Discord: ${s.discord}`]);
  const key = notices.map(n => n[0]).join();
  if (showState.notices !== key) { showState.notices = key; $('notices').replaceChildren(...notices.map(n => el('div', { className: 'notice' }, ...n))); }
}

// ---------------------------------------------------------------- chat page
$('testForm').onsubmit = e => { e.preventDefault(); const text = $('testText').value.trim(); if (text) { send({ type: 'test', name: $('testName').value.trim(), text }); $('testText').value = ''; } };
$('details').onchange = () => { $('log').classList.toggle('details', $('details').checked); $('log').scrollTop = 1e9; };
const chatLines = [];                                              // messages nobody has reacted to yet
function addLog({ time, kind, text, about }) {
  const box = $('log'), atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 40, stamp = el('time', { textContent: time.slice(0, 5) });
  if (kind === 'feeling') {
    const at = chatLines.findLastIndex(chat => chat.name === about);
    if (at >= 0) chatLines.splice(at, 1)[0].line.querySelector('time').before(el('i', { textContent: text.split(' ')[0] }));
    return;
  }
  let line;
  if (kind === 'chat') {
    const cut = text.indexOf(': '); line = el('div', { className: 'line' }, el('b', { textContent: text.slice(0, cut) + ' ' }), text.slice(cut + 2), stamp);
    chatLines.push({ name: text.slice(0, cut), line }); if (chatLines.length > 30) chatLines.shift();
  } else if (kind.startsWith('reply')) line = el('div', { className: 'line her' }, el('b', { textContent: NAME + ' ' }), ...(about ? [el('span', { className: 'to', textContent: `to ${about} ` })] : []), text, ...(kind.includes('(') ? [el('i', { textContent: kind.includes('idle') ? 'unprompted' : 'your words' })] : []), stamp);
  else line = el('div', { className: `line ${kind === 'error' || kind === 'filter' ? 'error' : 'tech'}` }, `${kind}: ${text}`, stamp);
  if (!line.classList.contains('tech')) box.querySelector('.empty')?.remove();
  box.append(line);
  while (box.children.length > 300) box.firstChild.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ---------------------------------------------------------------- voice page
const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const signed = unit => v => (v > 0 ? '+' : '') + v + unit, percent = v => v + '%', noteName = v => NOTES[v % 12] + (Math.floor(v / 12) - 1);
const steps = v => (v === 0 ? 'same note' : v === 12 ? 'one octave up' : v === -12 ? 'one octave down' : `${Math.abs(v)} notes ${v > 0 ? 'up' : 'down'}`);
const LOOK = {                                                     // how each setting is shown
  pitch: { text: 'Pitch', format: signed(' Hz'), ends: ['Lower', 'Higher'] },
  rate: { text: 'Speed', format: signed('%'), ends: ['Slower', 'Faster'] },
  size: { text: 'Size', format: v => (v === 0 ? 'normal' : `${Math.abs(v)} ${v > 0 ? 'smaller' : 'bigger'}`), ends: ['Giant', 'Tiny'] },
  liveliness: { text: 'Emotion', format: percent, ends: ['Always the same', 'Changes with the mood'] },
  volume: { text: 'Volume', format: percent },
  bass: { text: 'Warmth', format: signed(' dB') }, mid: { text: 'Body', format: signed(' dB') }, treble: { text: 'Sparkle', format: signed(' dB') },
  autotune_strength: { text: 'Strength', format: percent, ends: ['Just a touch', 'Exactly on the note'] },
  autotune_glide: { text: 'Between notes', format: v => v + ' ms', step: 5, ends: ['Jumps', 'Slides'] },
  autotune_vibrato: { text: 'Vibrato on long notes', format: percent }, autotune_note: { text: 'Around note', format: noteName },
  synth_mix: { text: 'Amount', format: percent, ends: ['Mostly voice', 'All synth'] }, synth_clarity: { text: 'Clear consonants', format: percent },
  synth_note: { text: 'Note', format: noteName }, synth_octave: { text: 'Octave', format: v => (v === 0 ? 'same' : `${Math.abs(v)} ${v > 0 ? 'up' : 'down'}`) },
  harmony_steps: { text: 'Distance', format: steps }, harmony_mix: { text: 'Loudness', format: percent }, thicken: { text: 'Amount', format: percent },
  wobble_speed: { text: 'Speed', format: v => v.toFixed(1) + ' a second', step: 0.1 }, wobble_depth: { text: 'Depth', format: percent },
  robot_speed: { text: 'Buzz', format: v => v + ' Hz' }, robot_mix: { text: 'Amount', format: percent },
  crunch: { text: 'Amount', format: percent }, grit: { text: 'Amount', format: percent }, radio: { text: 'Amount', format: percent },
  echo_time: { text: 'Gap', format: v => v + ' ms', step: 10 }, echo_repeat: { text: 'Repeats', format: percent }, echo_mix: { text: 'Loudness', format: percent },
  room_size: { text: 'Size', format: v => v.toFixed(1) + ' s', step: 0.1 }, room_mix: { text: 'Amount', format: percent },
};
const EFFECTS = [                                                  // 12, so the grid is always full
  ['autotune', 'Autotune', 'Puts the voice on musical notes, like Vocaloids and pop songs.'],
  ['synth', 'Synth', 'A synthesizer that speaks the words.'],
  ['harmony', 'Harmony', 'A second voice sings along, some notes away.', ['harmony_steps', 'harmony_mix']],
  ['thicken', 'Thicken', 'Like two voices, left and right.', ['thicken']],
  ['wobble', 'Wobble', 'The pitch sways up and down.', ['wobble_speed', 'wobble_depth']],
  ['robot', 'Robot', 'A metallic buzz.', ['robot_speed', 'robot_mix']],
  ['crunch', 'Crunch', 'Like an old game console.', ['crunch']],
  ['grit', 'Grit', 'Rough and growling.', ['grit']],
  ['radio', 'Radio', 'A small speaker, far away.', ['radio']],
  ['echo', 'Echo', 'Repeats, fading out.', ['echo_time', 'echo_repeat', 'echo_mix']],
  ['room', 'Room', 'From a cupboard to a cathedral.', ['room_size', 'room_mix']],
  ['tone', 'Tone', 'The colour of the voice, and how loud it is.', ['bass', 'mid', 'treble', 'volume']],
];
const SPEAKER_KEYS = ['voice', 'pitch', 'rate', 'size', 'liveliness'];   // these need new speech, the rest changes instantly
let voices = { mine: [] }, controls = null, fields = {}, tiles = {}, draft = null, source = null;   // source = the voice the draft started from

const same = (a, b) => !!a && !!b && Object.keys(a).every(key => a[key] === b[key]);
const isMine = voice => !!voice && voices.mine.some(v => v.id === voice.id);
const changedFromSaved = () => !same(draft, source?.settings);

function change(key, value) {
  draft[key] = value; fx?.set(draft);
  if (SPEAKER_KEYS.includes(key)) player.stale();
  refreshVoice();
}
function openVoice(voice, play = true) {
  source = voice; draft = { ...voice.settings };
  for (const key in fields) fields[key].set(draft[key]);
  fx?.set(draft); player.stale(); refreshVoice();
  openEffect(EFFECTS.find(([key]) => draft[key + '_on'])?.[0] || 'autotune');
  if (play) player.play();
}
function openEffect(name) { for (const key in tiles) { tiles[key].box.classList.toggle('open', key === name); tiles[key].inside.hidden = key !== name; } }

function buildEditor(data) {
  controls = data.controls;
  const make = key => fields[key] = slider({ ...LOOK[key], min: controls[key][0], max: controls[key][1], value: controls[key][2], reset: controls[key][2], onInput: v => change(key, v) });
  const text = (words, className = 'label') => el('p', { className, textContent: words });

  const picker = el('select', { id: 'speaker', onchange: () => change('voice', picker.value) }), places = {};
  for (const v of data.speakers) (places[v.place] ??= []).push(v);
  for (const place of Object.keys(places).sort((a, b) => (b === 'United States') - (a === 'United States') || a.localeCompare(b))) {
    picker.append(el('optgroup', { label: place }, ...places[place].sort((a, b) => a.name.localeCompare(b.name)).map(v => el('option', { value: v.id, textContent: `${v.name}, ${v.gender.toLowerCase()}` }))));
  }
  fields.voice = { set(id) { if (![...picker.options].some(o => o.value === id)) picker.append(el('option', { value: id, textContent: id })); picker.value = id; } };
  $('basics').replaceChildren(el('div', { className: 'speaker' }, el('label', { htmlFor: 'speaker', textContent: 'Speaker' }), picker),
    el('div', { className: 'pair' }, make('pitch'), make('rate'), make('size'), make('liveliness')));

  const pick = (key, options, className) => fields[key] = choices(options, v => change(key, key === 'autotune_key' ? +v : v), className);
  const special = {
    autotune: () => {
      fields.scaleRow = el('div', {}, text('Notes to use'), pick('autotune_scale', [['pop', 'Pop'], ['major', 'Happy'], ['minor', 'Sad'], ['all', 'Every note']]),
        text('Key'), pick('autotune_key', NOTES.map((name, i) => [i, name]), 'keys')); fields.scaleRow.set = () => {};
      return [text('What it sings'), pick('autotune_mode', [['snap', 'Its own melody'], ['tune', 'Make up a tune'], ['note', 'One note']]), fields.scaleRow,
        el('div', { className: 'pair' }, make('autotune_strength'), make('autotune_glide'), make('autotune_vibrato'), make('autotune_note'))];
    },
    synth: () => [text('What it sings'), pick('synth_tune', [['follow', 'Follow the voice'], ['scale', 'Snap to notes'], ['tune', 'Make up a tune'], ['note', 'One note'], ['major', 'Happy chord'], ['minor', 'Sad chord']]),
      text('Sound'), pick('synth_sound', [['saw', 'Bright'], ['square', 'Hollow'], ['soft', 'Soft'], ['choir', 'Choir']]),
      el('div', { className: 'pair' }, make('synth_mix'), make('synth_clarity'), make('synth_note'), make('synth_octave'))],
  };
  $('tiles').replaceChildren(); $('detail').replaceChildren();
  for (const [key, title, hint, keys] of EFFECTS) {
    const inside = el('div', {}, el('div', { className: 'head' }, el('h2', { textContent: title }), text(hint, 'hint')), ...(special[key] ? special[key]() : [el('div', { className: 'pair' }, ...keys.map(make))]));
    const name = el('button', { type: 'button', className: 'name', textContent: title, onclick: () => openEffect(key) }), box = el('div', { className: 'tile' }, name);
    if (key === 'tone') box.append(tiles.toneNote = el('small'));   // always there, so no switch
    else {
      const power = toggle(title, on => { change(key + '_on', on); openEffect(key); }), flip = power.set;
      power.set = on => { flip(on); box.classList.toggle('on', !!on); }; power.set(false);
      fields[key + '_on'] = power; box.append(power);
    }
    $('tiles').append(box); $('detail').append(inside);
    tiles[key] = { box, inside };
  }
  const note = tiles.toneNote; delete tiles.toneNote; tiles.tone.note = note;
}

function refreshVoice() {
  if (!draft || !controls) return;
  fields.autotune_note.hidden = draft.autotune_mode === 'snap'; fields.scaleRow.hidden = draft.autotune_mode === 'note';
  const follows = ['follow', 'scale'].includes(draft.synth_tune);
  fields.synth_note.hidden = follows; fields.synth_octave.hidden = !follows;
  const toned = ['bass', 'mid', 'treble', 'volume'].some(key => draft[key] !== controls[key][2]);
  tiles.tone.box.classList.toggle('on', toned); tiles.tone.note.textContent = toned ? 'changed' : 'normal';
  const live = same(draft, voices.live), changed = changedFromSaved(), name = source?.name || 'this voice';
  $('voiceState').textContent = live ? `The stream hears ${source?.name && !changed ? name : 'this voice'}` : changed && source?.name ? `${name}, with your changes. Only you hear it` : `Trying ${name}. Only you hear it`;
  $('voiceState').classList.toggle('on', live);
  $('useVoice').disabled = live; $('undoVoice').hidden = !changed || !source?.id;
  drawShelf();
}
function drawShelf() {
  const cards = voices.mine.map(voice => {
    const onAir = same(voices.live, voice.settings) && (voices.live_id === voice.id || !voices.live_id), open = source?.id === voice.id;
    const card = el('button', { type: 'button', className: `card ${open ? 'open can-delete' : ''} ${onAir ? 'on' : ''}`, onclick: () => pick(voice) }, el('b', { textContent: voice.name }), el('span', { textContent: onAir ? 'On stream' : open ? 'Trying it' : 'Click to try' }));
    const box = el('div', {}, card);
    if (open) { const bin = el('button', { type: 'button', className: 'delete', textContent: 'Delete', onclick: () => remove(voice) }); bin.setAttribute('aria-label', `Delete ${voice.name}`); box.append(bin); }
    return box;
  });
  if (draft && !source?.id) cards.push(el('div', {}, el('button', { type: 'button', className: `card open ${same(draft, voices.live) ? 'on' : ''}`, onclick: () => player.play() }, el('b', { textContent: 'Not saved yet' }), el('span', { textContent: same(draft, voices.live) ? 'On stream' : 'Press Save to keep it' }))));
  cards.push(el('div', {}, el('button', { type: 'button', className: 'card new', onclick: surprise }, el('b', { textContent: 'Surprise me' }), el('span', { textContent: 'A random voice' }))));
  const focused = [...$('shelf').querySelectorAll('button')].indexOf(document.activeElement);
  $('shelf').replaceChildren(...cards);
  if (focused >= 0) $('shelf').querySelectorAll('button')[focused]?.focus();
}
function pick(voice) {
  if (source?.id === voice.id && voice.id && !changedFromSaved()) { player.play(); return; }
  const lost = draft && changedFromSaved() && !same(draft, voices.live) ? { source, draft } : null;
  openVoice(voice);
  if (lost) toast('Your unsaved changes were put away.', 'Bring back', () => { openVoice({ ...lost.source, settings: lost.draft }); source = lost.source; refreshVoice(); });
}
async function surprise() { pick({ id: null, name: '', settings: await (await fetch('/api/surprise')).json() }); }
function remove(voice) {
  send({ type: 'voice_delete', id: voice.id });
  if (source?.id === voice.id) source = { id: null, name: '', settings: null };
  toast(`Deleted ${voice.name}.`, 'Undo', () => {
    onSaved = id => { if (!source?.id && same(draft, voice.settings)) source = voices.mine.find(v => v.id === id) || source; refreshVoice(); };
    send({ type: 'voice_save', name: voice.name, settings: voice.settings, key: me });
  });
}
function showVoices(data) {
  const first = !voices.live;
  voices = data;
  if (first && controls) start(); else if (source?.id) source = voices.mine.find(v => v.id === source.id) || source;
  refreshVoice();
}
function start() {                                                 // open what's on stream
  openVoice(voices.mine.find(v => v.id === voices.live_id && same(voices.live, v.settings)) || voices.mine.find(v => same(voices.live, v.settings)) || { id: null, name: '', settings: voices.live }, false);
}

$('useVoice').onclick = () => { const clean = !changedFromSaved(); send({ type: 'voice_use', settings: draft, id: clean ? source.id : null, name: clean ? source.name : null }); toast('In use from the next line.'); };
$('undoVoice').onclick = () => openVoice(source);
$('saveVoice').onclick = () => {
  const mine = isMine(source);
  $('saveName').value = mine ? source.name : ''; $('saveName').placeholder = 'My voice';
  $('saveOver').hidden = !mine; $('saveOver').className = 'main'; $('saveNew').className = mine ? '' : 'main'; $('saveDialog').showModal(); $('saveName').select();
};
$('saveName').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('saveDialog').querySelector('form').requestSubmit($(isMine(source) ? 'saveOver' : 'saveNew')); } };
$('saveDialog').querySelector('form').onsubmit = event => {
  const how = event.submitter?.value; if (how !== 'new' && how !== 'over') return;
  const name = $('saveName').value.trim() || $('saveName').placeholder, saved = { ...draft };
  onSaved = id => {
    if (same(draft, saved)) source = voices.mine.find(v => v.id === id) || source;
    if (same(saved, voices.live)) send({ type: 'voice_use', settings: saved, id, name });
    refreshVoice(); toast(`Saved ${name}.`);
  };
  send({ type: 'voice_save', name, settings: draft, id: how === 'over' ? source.id : null, key: me });
};
const me = Math.random().toString(36).slice(2); let onSaved = null;

// ---------------------------------------------------------------- preview player
let audio = null, fx = null, ear = null;
const LINES = [`Hi chat, it's me, ${NAME}. How do I sound today?`, 'Okay, who left their tea on my keyboard again?', 'Once upon a time there was a very small robot with a very big secret.', 'Wow, that is the best thing I have heard all week!'];
const player = {
  clip: null, speed: 1, made: '', playing: null, job: 0, timer: 0,
  key() { return JSON.stringify([$('previewText').value.trim(), ...SPEAKER_KEYS.map(k => draft[k])]); },
  stale() { if (this.playing && $('loop').checked) { clearTimeout(this.timer); this.timer = setTimeout(() => this.play(), 450); } },
  label(text, on) { $('hear').querySelector('.text').textContent = text; $('hear').classList.toggle('playing', on); },
  async play() {
    if (!draft) return;
    const job = ++this.job;
    this.silence(); this.label('One sec…', false);
    try {
      if (!audio) {
        audio = new AudioContext(); ear = audio.createAnalyser(); ear.fftSize = 1024; ear.smoothingTimeConstant = 0.4;
        const made = await VoiceFX.create(audio); ear.connect(made.input); made.output.connect(audio.destination); fx = made;
      }
      await audio.resume();
      const key = this.key();
      if (this.made !== key || draft.liveliness > 0) {             // emotional voices come out a bit different each time
        const response = await fetch('/api/preview', { method: 'POST', body: JSON.stringify({ text: $('previewText').value.trim() || LINES[0], settings: draft }) });
        if (!response.ok) throw new Error(await response.text());
        const speed = +response.headers.get('X-Speed') || 1, clip = await audio.decodeAudioData(await response.arrayBuffer());
        if (job !== this.job) return;
        this.clip = clip; this.speed = speed; this.made = key;
      }
      if (job !== this.job) return;
      fx.set(draft);
      const node = audio.createBufferSource(); node.buffer = this.clip; node.playbackRate.value = this.speed; node.connect(ear); node.start();
      node.onended = () => { if (this.playing !== node) return; if ($('loop').checked) setTimeout(() => { if (this.playing === node) this.play(); }, 500); else this.stop(false); };
      this.playing = node; this.label('Stop', true); herself()?.hear?.(ear);      // her copy on this page mouths along
    } catch (error) {
      if (job === this.job) { this.label('Hear it', false); toast(`That didn't work. ${error.message}`); }
    }
  },
  silence() { const node = this.playing; this.playing = null; herself()?.hear?.(null); if (node) { node.onended = null; node.stop(); } },
  stop(hush = true) { this.job++; this.silence(); if (hush) fx?.hush(); this.label('Hear it', false); },
};
$('hear').onclick = () => (player.playing ? player.stop() : player.play());
$('previewText').onkeydown = e => { if (e.key === 'Enter') player.play(); };
$('previewText').value = LINES[Math.floor(Math.random() * LINES.length)];
requestAnimationFrame(glow);

// ---------------------------------------------------------------- moves and memory
for (const name in FEELINGS) $('feelings').append(el('button', { type: 'button', textContent: name, onclick: () => send({ type: 'react', name }) }));
function moveGroup(title, hint, names) {
  if (names.length) $('moves').append(el('h2', { textContent: title }), el('p', { className: 'hint', textContent: hint }), el('div', { className: 'grid' }, ...names.map(name => el('button', { type: 'button', textContent: label(name), onclick: () => send({ type: 'gesture', name }) }))));
}
const group = name => Object.keys(MOVES).filter(key => MOVES[key].group === name);
moveGroup('Gestures', 'For whenever you want one.', group('gesture'));
moveGroup('Reactions', 'What a message can set off.', group('reaction'));
moveGroup('Idle habits', 'These happen by themselves in between.', group('idle'));

$('memForm').onsubmit = e => { e.preventDefault(); const text = $('memText').value.trim(); if (text) { send({ type: 'memory_add', text }); $('memText').value = ''; } };
function showMemories(items) {
  $('memories').replaceChildren(...(items.length ? [...items].reverse().map(m => {
    const bin = el('button', { type: 'button', textContent: 'Forget', onclick: () => { send({ type: 'memory_delete', id: m.id }); toast('Forgotten.', 'Undo', () => send({ type: 'memory_add', text: m.text })); } });
    return el('li', {}, el('div', {}, m.text, el('small', { textContent: `${m.type === 'fixed' ? 'Added by you' : 'Noticed in chat'}, ${m.created}` })), bin);
  }) : [el('li', { className: 'empty', textContent: `No memories yet. ${NAME} writes some down along the way, and you can add your own below.` })]));
}

// ---------------------------------------------------------------- connection
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws?role=control`);
  ws.onopen = () => { $('log').replaceChildren(el('p', { className: 'empty', textContent: 'Nobody has said anything yet. Messages from Discord and the answers show up here.' })); chatLines.length = 0; };
  ws.onclose = () => { $('status').textContent = 'Switched off. Start the server again to come back.'; setTimeout(connect, 2000); };
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.type === 'state') showState(message);
    else if (message.type === 'log') addLog(message);
    else if (message.type === 'voices') showVoices(message);
    else if (message.type === 'voice_saved' && message.key === me) { onSaved?.(message.id); onSaved = null; }
    else if (message.type === 'memories') showMemories(message.items);
    else if (message.type === 'animations' && message.names.length && !connect.files) { connect.files = true; moveGroup('Your animation files', 'From the animations folder.', message.names); }
  };
}
openPage(PAGES.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'voice');
connect();
fetch('/api/voice').then(r => r.json()).then(data => { buildEditor(data); if (voices.live) start(); }).catch(() => toast('The voice settings didn\'t load. Reload this page.'));
