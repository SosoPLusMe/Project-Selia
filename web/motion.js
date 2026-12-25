// Turns the moves in moves.js into bone and face movement, and decides what
// she does when nobody tells her: breathing, blinking, glancing around, idle
// habits, changing how she stands, small hand movements while talking.

import * as THREE from 'three';
import { MOVES, STANCES, FEELINGS, TALK_MOVES } from './moves.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'];
// How curled each finger is (thumb, index, middle, ring, little).
const GRIPS = {
  rest: [0.05, 0.2, 0.3, 0.3, 0.32], soft: [0.1, 0.18, 0.22, 0.26, 0.3], open: [0, 0.03, 0.03, 0.05, 0.08],
  fist: [0.8, 1.35, 1.4, 1.4, 1.4], point: [0.75, 0.05, 1.3, 1.35, 1.35], hold: [0.35, 0.6, 0.75, 0.8, 0.85], claw: [0.2, 0.7, 0.7, 0.7, 0.7],
};
const REST = { hips: 0.941, chest: 1.214, head: 1.425 };        // heights the points in moves.js were measured from
const ANCHORS = { hips: 'hips', chest: 'upperChest', head: 'head' };

const random = (low, high) => low + Math.random() * (high - low);
const ease = x => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

// Everything once, in random order, before anything comes up again.
class Bag {
  constructor(names) { this.names = names; this.left = []; }
  pick() {
    if (!this.left.length) this.left = [...this.names].sort(() => Math.random() - 0.5);
    return this.left.pop();
  }
}

export class Motion {
  constructor(vrm) {
    this.vrm = vrm;
    this.bones = {};
    const names = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head'];
    for (const side of ['left', 'right']) {
      names.push(...['Shoulder', 'UpperArm', 'LowerArm', 'Hand'].map(n => side + n));
      for (const finger of FINGERS) for (const joint of finger === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal']) names.push(side + finger + joint);
    }
    for (const name of names) {
      const node = vrm.humanoid.getNormalizedBoneNode(name);
      if (node) this.bones[name] = { node, target: new THREE.Quaternion() };
    }
    this.root = vrm.humanoid.normalizedHumanBonesRoot;
    this.root.updateWorldMatrix(true, true);
    this.start = {};                                             // where bones are in the T-pose
    for (const name in this.bones) this.start[name] = this.bones[name].node.getWorldPosition(V());
    this.hipsHeight = this.bones.hips.node.position.y;
    const length = (a, b) => this.start[a].distanceTo(this.start[b]);
    this.upper = length('leftUpperArm', 'leftLowerArm'); this.lower = length('leftLowerArm', 'leftHand');
    this.scale = this.start.head.y / REST.head;

    // Face shapes that can be mixed freely (VRoid models have them).
    this.faceMeshes = [];
    vrm.scene.traverse(mesh => { if (mesh.morphTargetDictionary && 'Fcl_BRW_Angry' in mesh.morphTargetDictionary) this.faceMeshes.push(mesh); });
    this.faceNow = {};

    this.time = 0;
    this.feeling = 'neutral'; this.feelingWeight = 0; this.feelingFor = 0;
    this.current = null; this.fading = null;                     // the move being played, and the one fading out
    this.stance = 'relaxed'; this.lastStance = 'relaxed'; this.stanceMix = 1; this.stanceTimer = random(8, 20);
    this.idleBag = new Bag(Object.keys(MOVES).filter(n => MOVES[n].group === 'idle' && !MOVES[n].sleepy));
    this.sleepyBag = new Bag(Object.keys(MOVES).filter(n => MOVES[n].sleepy));
    this.talkBag = new Bag(TALK_MOVES);
    this.idleTimer = random(2, 5); this.talkTimer = 1; this.quietFor = 0;
    this.speaking = false; this.thinking = false;
    this.glance = { yaw: 0, pitch: 0, toYaw: 0, toPitch: 0, timer: 1 };
    this.blinkTimer = random(1, 4); this.blink = -1;
    this.beat = random(0, 100);                                  // so no two starts look the same
  }

  // ---------------------------------------------------------------- orders
  play(name, soft = false) {
    if (!MOVES[name]) return false;
    if (soft && this.current) return false;
    this.fading = this.current ? { ...this.current, from: this.current.weight, out: 0 } : this.fading;
    this.current = { name, move: MOVES[name], t: 0, weight: 0 };
    return true;
  }
  stop() { if (this.current) { this.fading = { ...this.current, from: this.current.weight, out: 0 }; this.current = null; } }

  // Show a feeling: the face, plus one of its moves (or the move you name).
  feel(name, move) {
    this.feeling = FEELINGS[name] ? name : 'neutral'; this.feelingFor = 0;
    const options = FEELINGS[this.feeling].moves.filter(option => option !== this.lastReaction);
    const choice = move || options[Math.floor(Math.random() * options.length)];
    if (choice) { this.lastReaction = choice; this.play(choice); }
    this.quietFor = 0; this.idleTimer = random(4, 9);
  }
  calm() { this.feeling = 'neutral'; this.idleTimer = random(3, 8); }
  setThinking(on) {
    this.thinking = on;
    if (!on && this.current?.move.group === 'thinking') this.stop();
  }

  // ---------------------------------------------------------------- what moves can use
  turn(bone, x, y, z) {
    const b = this.bones[bone]; if (!b) return;
    b.target.multiply(this.q1.setFromEuler(this.e1.set(x * this.w, y * this.w, z * this.w)));
  }
  head(down, left, tilt) { this.turn('neck', down * 0.4, left * 0.4, tilt * 0.4); this.turn('head', down * 0.6, left * 0.6, tilt * 0.6); }
  shoulders(up) { this.turn('leftShoulder', 0, 0, up); this.turn('rightShoulder', 0, 0, -up); }
  lift(metres) { this.rise += metres * this.w * this.scale; }
  eyes(left, up) { this.gaze.x += left * this.w; this.gaze.y += up * this.w; }
  lids(closed) { this.lidsNow = Math.max(this.lidsNow, closed * this.w); }
  face(shapes) { for (const key in shapes) this.faceGoal[key] = Math.max(this.faceGoal[key] || 0, shapes[key] * this.w); }

  hand(side, point, options = {}) {
    if (side === 'both') {
      this.hand('left', point, options);
      const flip = v => v && [-v[0], v[1], v[2]];
      this.hand('right', flip(point), { ...options, fingers: flip(options.fingers), palm: flip(options.palm), elbow: flip(options.elbow) });
      return;
    }
    if (this.w < 0.001) return;
    const solved = this.solveArm(side, point, options);
    for (const part of ['UpperArm', 'LowerArm', 'Hand']) this.bones[side + part]?.target.slerp(solved[part], this.w);
    this.grip(side, options.grip || 'rest', this.w);
  }
  grip(side, name, weight) {
    const sign = side === 'left' ? -1 : 1, curls = GRIPS[name];
    FINGERS.forEach((finger, i) => {
      const joints = finger === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal'];
      joints.forEach((joint, j) => {
        const b = this.bones[side + finger + joint]; if (!b) return;
        // Fingers curl towards the palm, the thumb across it.
        finger === 'Thumb' ? this.e1.set(0, -sign * curls[i] * (j ? 0.9 : 0.7), sign * curls[i] * (j ? 0 : 0.5)) : this.e1.set(0, 0, sign * curls[i]);
        b.target.slerp(this.q1.setFromEuler(this.e1), weight);
      });
    });
  }

  // Bends the arm so the wrist lands on a point (two-bone IK).
  solveArm(side, point, { fingers, palm, elbow = [side === 'left' ? 0.6 : -0.6, -1, -0.2], on = 'chest' }) {
    const out = side === 'left' ? 1 : -1;
    const anchor = this.bones[ANCHORS[on]] ? ANCHORS[on] : 'chest', bone = this.bones[anchor].node;
    const target = V(point[0], point[1], point[2]).multiplyScalar(this.scale).sub(this.start[anchor]).applyMatrix4(bone.matrixWorld);
    const from = this.bones[side + 'UpperArm'].node.getWorldPosition(V());
    const line = target.clone().sub(from);
    const reach = THREE.MathUtils.clamp(line.length(), Math.abs(this.upper - this.lower) + 0.01, (this.upper + this.lower) * 0.998);
    line.normalize();
    const along = (this.upper ** 2 + reach ** 2 - this.lower ** 2) / (2 * reach);
    const away = Math.sqrt(Math.max(0, this.upper ** 2 - along ** 2));
    const pole = V(...elbow).applyQuaternion(this.bones.chest.node.getWorldQuaternion(new THREE.Quaternion()));
    pole.addScaledVector(line, -pole.dot(line)).normalize();
    const elbowAt = from.clone().addScaledVector(line, along).addScaledVector(pole, away);
    const upperDir = elbowAt.clone().sub(from).normalize();
    const lowerDir = from.clone().addScaledVector(line, reach).sub(elbowAt).normalize();
    const hinge = V().crossVectors(upperDir, lowerDir);
    if (hinge.lengthSq() < 1e-6) hinge.crossVectors(upperDir, pole).negate();
    hinge.normalize();

    const facing = (dir, normal, restNormal) => {                // rotation from the T-pose to these directions
      const basis = (d, n) => { const s = V().crossVectors(d, n).normalize(), m = V().crossVectors(s, d); return new THREE.Matrix4().makeBasis(d, m, s); };
      const rest = basis(V(out, 0, 0), restNormal), now = basis(dir.clone().normalize(), normal);
      return new THREE.Quaternion().setFromRotationMatrix(now.multiply(rest.transpose()));
    };
    const upperWorld = facing(upperDir, hinge, V(0, -out, 0)), lowerWorld = facing(lowerDir, hinge, V(0, -out, 0));
    const shoulder = this.bones[side + 'UpperArm'].node.parent.getWorldQuaternion(new THREE.Quaternion());
    const UpperArm = shoulder.invert().multiply(upperWorld);
    const LowerArm = upperWorld.clone().invert().multiply(lowerWorld);
    const Hand = new THREE.Quaternion();
    if (fingers) {
      const turnWith = bone.getWorldQuaternion(new THREE.Quaternion());
      const handWorld = facing(V(...fingers).applyQuaternion(turnWith), V(...(palm || [0, -1, 0])).applyQuaternion(turnWith), V(0, -1, 0));
      Hand.copy(lowerWorld).invert().multiply(handWorld);
      if (Hand.w < 0) Hand.set(-Hand.x, -Hand.y, -Hand.z, -Hand.w);
      // A wrist can't twist: the forearm does most of it.
      const twist = THREE.MathUtils.clamp(2 * Math.atan2(Hand.x, Hand.w), -1.9, 1.9);
      const share = new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), twist * 0.75);
      LowerArm.multiply(share); Hand.premultiply(share.invert());
      const angle = 2 * Math.acos(Math.min(1, Math.abs(Hand.w)));
      if (angle > 1.25) Hand.slerp(new THREE.Quaternion(), 1 - 1.25 / angle);
    }
    return { UpperArm, LowerArm, Hand };
  }

  // ---------------------------------------------------------------- every frame
  // `voice` is how open her mouth is (0-1); returns where her eyes should look.
  update(dt, voice) {
    this.q1 ??= new THREE.Quaternion(); this.e1 ??= new THREE.Euler();
    this.time += dt;
    this.gaze = { x: 0, y: 0 }; this.rise = 0; this.lidsNow = 0; this.faceGoal = {};
    const look = FEELINGS[this.feeling], energy = look.energy || 1;
    this.beat += dt * (0.7 + energy * 0.3);
    const t = this.beat;
    this.direct(dt);
    this.root.updateWorldMatrix(true, true);

    // 1. Standing still, breathing.
    for (const name in this.bones) this.bones[name].target.identity();
    this.w = 1;
    const breath = Math.sin(t * 1.4), sway = Math.sin(t * 0.45), drift = Math.sin(t * 0.31 + 1);
    this.turn('hips', 0, drift * 0.03, sway * 0.015); this.turn('spine', breath * 0.012, 0, -sway * 0.012);
    this.turn('chest', breath * 0.018, 0, 0); this.shoulders(breath * 0.012);
    for (const [side, sign] of [['left', 1], ['right', -1]]) {
      this.turn(side + 'UpperArm', 0, 0, sign * (-1.22 + breath * 0.015 + drift * 0.01)); this.turn(side + 'LowerArm', 0, -0.25 * sign, 0);
      this.turn(side + 'Hand', 0, 0, -0.1 * sign); this.grip(side, 'rest', 1);
    }
    // 2. The way she's standing, fading from the last one.
    this.stanceMix = Math.min(1, this.stanceMix + dt / 1.4);
    if (this.stanceMix < 1) { this.w = 1 - ease(this.stanceMix); STANCES[this.lastStance].play(this); }
    this.w = ease(this.stanceMix); STANCES[this.stance].play(this);

    // 3. The feeling: face and posture.
    this.feelingWeight += ((this.feeling === 'neutral' ? 0 : 1) - this.feelingWeight) * (1 - Math.exp(-dt * 6));
    this.w = this.feelingWeight;
    this.feelingFor += dt;
    this.face(look.then && this.feelingFor > 2.5 ? look.then : look.face); if (look.lids) this.lids(look.lids);
    if (look.lean) { this.turn('spine', look.lean, 0, 0); this.head(-look.lean * 0.6, 0, 0); }

    // 4. The move being played.
    for (const slot of ['fading', 'current']) {
      const playing = this[slot]; if (!playing) continue;
      playing.t += dt;
      const { move, t: at } = playing;
      if (slot === 'fading') { playing.out += dt / 0.3; if (playing.out >= 1) { this.fading = null; continue; } this.w = playing.from * (1 - ease(playing.out)); }
      else {
        playing.weight = this.w = ease(at / 0.45) * (Number.isFinite(move.seconds) ? ease((move.seconds - at) / 0.45) : 1);
        if (at >= move.seconds) { this.current = null; continue; }
      }
      move.play(this, at, Number.isFinite(move.seconds) ? at / move.seconds : 0);
    }

    // 5. Head: glances, and small nods that follow her voice.
    this.w = 1;
    const g = this.glance, follow = 1 - Math.exp(-dt * 3);
    g.yaw += (g.toYaw - g.yaw) * follow; g.pitch += (g.toPitch - g.pitch) * follow;
    const talk = voice * 0.06 * Math.sqrt(energy);
    this.head(g.pitch + Math.sin(this.time * 7.3) * talk + Math.sin(this.time * 2.1) * talk * 0.6, g.yaw, Math.sin(t * 0.8) * 0.04 + Math.sin(this.time * 3.1) * talk * 0.5);

    const k = 1 - Math.exp(-dt * 16);
    for (const name in this.bones) this.bones[name].node.quaternion.slerp(this.bones[name].target, k);
    const hips = this.bones.hips.node.position;
    hips.y += (this.hipsHeight + this.rise - hips.y) * k;
    this.updateFace(dt, voice);
    return { x: g.yaw * 0.6 + this.gaze.x + Math.sin(this.time * 1.7) * 0.02, y: -g.pitch * 0.6 + this.gaze.y + Math.sin(this.time * 2.3) * 0.015 };
  }

  // Chooses the next thing to do by herself.
  direct(dt) {
    const g = this.glance; g.timer -= dt;
    if (g.timer <= 0) {
      const atCamera = this.speaking || Math.random() < 0.5;
      g.toYaw = atCamera ? random(-0.05, 0.05) : random(-0.3, 0.3); g.toPitch = atCamera ? 0 : random(-0.1, 0.1); g.timer = random(1.2, 5);
    }
    this.stanceTimer -= dt;
    if (this.stanceTimer <= 0 && !this.current) {
      const others = Object.entries(STANCES).filter(([name]) => name !== this.stance);
      let pick = Math.random() * others.reduce((sum, [, s]) => sum + s.weight, 0);
      this.lastStance = this.stance; this.stanceMix = 0;
      this.stance = others.find(([, s]) => (pick -= s.weight) <= 0)[0]; this.stanceTimer = random(12, 40);
    }
    if (this.speaking) {
      this.quietFor = 0; this.talkTimer -= dt;
      if (this.talkTimer <= 0 && !this.current) {
        const own = FEELINGS[this.feeling].moves.filter(Boolean);
        this.play(own.length && Math.random() < 0.3 ? own[Math.floor(Math.random() * own.length)] : this.talkBag.pick());
        this.talkTimer = random(2, 5.5);
      }
    } else if (this.thinking) {
      if (!this.current) this.play(Math.random() < 0.65 ? 'think' : 'ponder');
    } else if (this.feeling === 'neutral') {
      this.quietFor += dt; this.idleTimer -= dt;
      if (this.idleTimer <= 0 && !this.current) {
        // The longer chat is quiet, the sleepier she gets.
        const sleepy = Math.random() < Math.min(0.3, Math.max(0.06, (this.quietFor - 60) / 600));
        this.play((sleepy ? this.sleepyBag : this.idleBag).pick()); this.idleTimer = random(3, 12);
      }
    }
  }

  updateFace(dt, voice) {
    const em = this.vrm.expressionManager;
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0 && this.blink < 0) this.blink = 0;
    let blink = 0;
    if (this.blink >= 0) {
      this.blink += dt; blink = Math.sin(Math.min(this.blink / 0.16, 1) * Math.PI);
      if (this.blink >= 0.16) { this.blink = -1; this.blinkTimer = Math.random() < 0.15 ? 0.25 : random(1.8, 6); }
    }
    const k = 1 - Math.exp(-dt * 9), now = this.faceNow;
    for (const key of new Set([...Object.keys(now), ...Object.keys(this.faceGoal)])) now[key] = (now[key] || 0) + ((this.faceGoal[key] || 0) - (now[key] || 0)) * k;
    this.lidsShown = (this.lidsShown || 0) + (this.lidsNow - (this.lidsShown || 0)) * k;

    if (this.faceMeshes.length) {
      // Smiles make way for speech, or the mouth shapes add up to a gape.
      const quietMouth = 1 - Math.min(1, voice * 2.2) * 0.8;
      for (const mesh of this.faceMeshes) {
        for (const key in now) {
          const index = mesh.morphTargetDictionary['Fcl_' + key];
          if (index !== undefined && !SPEECH.has(key)) mesh.morphTargetInfluences[index] = now[key] * (key.startsWith('MTH_') ? quietMouth : 1);
        }
      }
    } else {
      const preset = FEELINGS[this.feeling].preset;
      for (const name of ['happy', 'angry', 'sad', 'relaxed', 'surprised']) em.setValue(name, name === preset ? this.feelingWeight * 0.55 : 0);
    }
    // Eyes that are already squeezed into a smile don't need to close as far.
    const smiling = Math.min(1, (now.EYE_Joy || 0) + (now.EYE_Fun || 0) * 0.35);
    em.setValue('blink', Math.max(blink, this.lidsShown) * (1 - smiling));
  }

  // Extra "aa" from moves like yawning; speech is added to it by avatar.js.
  get mouthOpen() { return this.faceNow.MTH_A || 0; }
}
const SPEECH = new Set(['MTH_A', 'MTH_I', 'MTH_U', 'MTH_E', 'MTH_O']);   // these belong to the lip sync
