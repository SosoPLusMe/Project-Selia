"""
voice_settings.py
=================

Every voice setting (its range and starting value) and the voices you save on
the control page.

Your voices, and the one in use on stream, are kept in data/voices.json, so
they survive a restart. What the settings do to the sound is in web/voicefx.js.
"""

import json
import random
import re
import uuid

import settings as cfg

# name: (lowest, highest, start)            numbers
# name: ([choices], start)                  pick one
# name: True/False                          on/off
CONTROLS = {
    # Speaker (done by Edge TTS, except size)
    "pitch": (-60, 100, 0), "rate": (-50, 80, 0), "size": (-7, 7, 0),
    "liveliness": (0, 100, 40), "volume": (0, 160, 100),
    # Tone
    "bass": (-12, 12, 0), "mid": (-12, 12, 0), "treble": (-12, 12, 0),
    # Autotune
    "autotune_on": False, "autotune_mode": (["snap", "tune", "note"], "snap"),
    "autotune_scale": (["pop", "major", "minor", "all"], "pop"), "autotune_key": (0, 11, 0),
    "autotune_note": (45, 80, 66), "autotune_strength": (0, 100, 100), "autotune_glide": (0, 150, 10),
    "autotune_vibrato": (0, 100, 30),
    # Synth
    "synth_on": False, "synth_mix": (0, 100, 70), "synth_clarity": (0, 100, 40),
    "synth_sound": (["saw", "square", "soft", "choir"], "saw"),
    "synth_tune": (["follow", "scale", "tune", "note", "major", "minor"], "follow"),
    "synth_note": (36, 72, 57), "synth_octave": (-2, 1, 0),
    # Effects
    "harmony_on": False, "harmony_steps": (-12, 12, 7), "harmony_mix": (0, 100, 45),
    "thicken_on": False, "thicken": (0, 100, 50),
    "wobble_on": False, "wobble_speed": (0.5, 12, 5), "wobble_depth": (0, 100, 35),
    "robot_on": False, "robot_speed": (10, 200, 50), "robot_mix": (0, 100, 60),
    "crunch_on": False, "crunch": (0, 100, 35),
    "grit_on": False, "grit": (0, 100, 30),
    "radio_on": False, "radio": (0, 100, 80),
    "echo_on": False, "echo_time": (60, 900, 260), "echo_repeat": (0, 85, 35), "echo_mix": (0, 100, 35),
    "room_on": False, "room_size": (0.2, 6, 1.2), "room_mix": (0, 100, 30),
}
VOICE_NAME = re.compile(r"^[A-Za-z]{2,3}-[A-Za-z0-9-]+Neural$")


def _number(text):
    return int(re.sub(r"[^\d+-]", "", str(text)) or 0)


def defaults():
    settings = {"voice": cfg.VOICE}
    for name, spec in CONTROLS.items():
        settings[name] = spec if isinstance(spec, bool) else spec[-1]
    return settings


def clean(settings):
    """A complete, in-range copy of `settings`; anything odd becomes the default."""
    result = defaults()
    if not isinstance(settings, dict):
        return result
    if VOICE_NAME.match(str(settings.get("voice", ""))):
        result["voice"] = settings["voice"]
    for name, spec in CONTROLS.items():
        value = settings.get(name)
        if value is None:
            continue
        if isinstance(spec, bool):
            result[name] = bool(value)
        elif len(spec) == 2:
            result[name] = value if value in spec[0] else spec[1]
        else:
            try:
                result[name] = round(min(max(float(value), spec[0]), spec[1]), 2)
            except (TypeError, ValueError):
                pass
    return result


def make(**changes):
    return clean({**defaults(), **changes})


HER = make(voice=cfg.VOICE, pitch=_number(cfg.VOICE_PITCH), rate=_number(cfg.VOICE_RATE))   # her normal voice


def surprise(speakers):
    """A random voice (one of `speakers`) that should still be understandable."""
    s = make(voice=random.choice(speakers or [cfg.VOICE]),
             pitch=random.randint(-15, 45), rate=random.randint(-10, 15), size=random.choice([-4, -2, 0, 0, 1, 2, 3, 5]),
             bass=random.randint(-4, 5), treble=random.randint(-4, 4), liveliness=random.randint(25, 80))
    if random.random() < 0.4:
        s.update(autotune_on=True, autotune_mode=random.choice(["snap", "snap", "tune"]), autotune_key=random.randint(0, 11),
                 autotune_scale=random.choice(CONTROLS["autotune_scale"][0]), autotune_note=random.randint(58, 70),
                 autotune_glide=random.randint(0, 60), autotune_vibrato=random.randint(0, 70))
    elif random.random() < 0.6:
        s.update(synth_on=True, synth_mix=random.randint(40, 75), synth_clarity=random.randint(45, 65),
                 synth_sound=random.choice(CONTROLS["synth_sound"][0]), synth_tune=random.choice(CONTROLS["synth_tune"][0]),
                 synth_note=random.randint(45, 64))
    recipes = [
        {"harmony_on": True, "harmony_steps": random.choice([-12, -5, 4, 7, 12]), "harmony_mix": random.randint(25, 60)},
        {"thicken_on": True, "thicken": random.randint(25, 70)},
        {"wobble_on": True, "wobble_speed": round(random.uniform(1.5, 7), 1), "wobble_depth": random.randint(15, 45)},
        {"robot_on": True, "robot_speed": random.randint(25, 110), "robot_mix": random.randint(20, 45)},
        {"crunch_on": True, "crunch": random.randint(15, 45)},
        {"grit_on": True, "grit": random.randint(10, 35)},
        {"echo_on": True, "echo_time": random.randint(120, 420), "echo_repeat": random.randint(15, 45), "echo_mix": random.randint(15, 35)},
        {"room_on": True, "room_size": round(random.uniform(0.4, 3.5), 1), "room_mix": random.randint(12, 35)},
    ]
    for recipe in random.sample(recipes, random.randint(1, 3)):
        s.update(recipe)
    return clean(s)


class VoiceShelf:
    """The voice in use on stream plus your saved ones (voices.json)."""

    def __init__(self, path):
        self.path = path
        self.mine = [{"id": "first", "name": cfg.NAME, "settings": dict(HER)}]      # until you save others
        self.live, self.live_id = dict(HER), "first"
        if path.exists():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                self.mine = [{"id": str(v["id"]), "name": str(v["name"])[:40], "settings": clean(v["settings"])}
                             for v in data.get("mine", [])]
                self.live = clean(data.get("live"))
                self.live_id = data.get("live_id") if self.find(data.get("live_id")) else None
            except (ValueError, KeyError, TypeError) as error:
                broken = path.with_suffix(".broken.json")
                path.replace(broken)
                print(f"voices.json couldn't be read ({error}); kept it as {broken.name} and started fresh")

    def write(self):
        data = {"live_id": self.live_id, "live": self.live, "mine": self.mine}
        fresh = self.path.with_suffix(".tmp")
        fresh.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        fresh.replace(self.path)                     # never leaves a half-written file

    def public(self):
        return {"live": self.live, "live_id": self.live_id, "mine": self.mine}

    def find(self, voice_id):
        return next((v for v in self.mine if v["id"] == voice_id), None)

    def use(self, settings, voice_id=None):
        self.live, self.live_id = clean(settings), voice_id
        self.write()

    def save(self, name, settings, voice_id=None):
        """Save over one of yours (with its id) or as a new one. Returns it."""
        name = " ".join(str(name).split())[:40] or "My voice"
        voice = self.find(voice_id)
        if voice:
            voice.update(name=name, settings=clean(settings))
        else:
            voice = {"id": uuid.uuid4().hex[:8], "name": name, "settings": clean(settings)}
            self.mine.append(voice)
        self.write()
        return voice

    def delete(self, voice_id):
        voice = self.find(voice_id)
        if voice:
            self.mine.remove(voice)
            if self.live_id == voice_id:
                self.live_id = None                  # keeps sounding the same, just isn't saved
            self.write()
        return voice


# How each feeling bends her voice at full liveliness: (pitch in Hz, speed in %).
MOODS = {
    "happy": (8, 4), "laughing": (14, 6), "excited": (22, 14), "flattered": (10, -4), "smug": (-6, -5),
    "sad": (-14, -16), "angry": (-6, 10), "shocked": (24, 8), "confused": (6, -6), "curious": (8, 0),
    "scared": (16, 12), "disgusted": (-10, -6), "bored": (-14, -18),
}


def edge_options(settings, feeling="neutral"):
    """
    (voice, rate, pitch, playback speed) for one line. Liveliness adds the
    feeling and a little chance, so no two lines sound exactly alike.
    """
    lively = settings["liveliness"] / 100
    mood_pitch, mood_rate = MOODS.get(feeling, (0, 0))
    pitch = settings["pitch"] + lively * (mood_pitch + random.gauss(0, 5))
    rate = settings["rate"] + lively * (mood_rate + random.gauss(0, 3))
    speed = 2 ** (settings["size"] / 12)
    # A smaller voice is played faster, so ask Edge to speak that much slower.
    rate = ((1 + rate / 100) / speed - 1) * 100
    pitch, rate = round(min(max(pitch, -90), 120)), round(min(max(rate, -60), 120))
    return settings["voice"], f"{rate:+d}%", f"{pitch:+d}Hz", speed
