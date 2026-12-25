"""
server.py
=========

Project Selia: an AI on your stream that reads Discord chat and answers out
loud. Start it with run.bat (or: python server.py), then:
  - OBS Browser Source -> http://localhost:8090          (the avatar)
  - your browser       -> http://localhost:8090/control  (everything else)

What happens:
  1. Discord messages in the channels you chose go into a small queue.
  2. When she isn't talking, she takes the newest message and starts everything
     at once (class Turn): how she feels about it (reactions.py), reading it out
     (optional), and the answer.
  3. The AI answers from a prompt with the persona + old chat about it (in
     "rag" mode) + recent stream chat + memories. Each sentence is spoken as
     soon as it's written, and while she is talking the answer to the next
     message is already being prepared.
  4. Message and answer are checked against the filter, turned into speech with
     Edge TTS in the current voice (voice_settings.py), and sent to the avatar
     page, which adds the voice effects, plays them, moves the mouth and shows
     subtitles. It tells us when it's done.
  5. Every few answers, the AI writes down what's worth remembering.
  6. If chat is quiet for a while, she says something new on her own (idle_talk.py).

"She" is whoever you put on stream: your name, avatar, voice and persona.
"""

import asyncio
import base64
import json
import mimetypes
import os
import random
import re
import shutil
import struct
import sys
import threading
import time
import uuid
from collections import deque
from contextlib import aclosing
from pathlib import Path
from urllib.parse import quote

sys.stdout.reconfigure(line_buffering=True, encoding="utf-8", errors="replace")
print("Starting...")

# Your own copies of the example files, on the first start.
for name, example in {".env": ".env.example", "my_settings.py": "my_settings.example.py", "persona.txt": "persona.example.txt",
                      "filter_words.txt": "filter_words.example.txt"}.items():
    if not Path(__file__).with_name(name).exists():
        shutil.copyfile(Path(__file__).with_name(example), Path(__file__).with_name(name))
        print(f"Made {name} for you to edit")

import settings as cfg

if not cfg.EMBEDDINGS_ON_GPU:
    os.environ["CUDA_VISIBLE_DEVICES"] = "-1"      # this process then never touches the GPU ("" does nothing on Windows)

import discord
from aiohttp import WSMsgType, web
from dotenv import load_dotenv

import brain as brain_module
import embeddings
import reactions
import tts
import voice_settings
from history import History
from idle_talk import IdleTalk
from memory import MemoryStore

# Windows sometimes says .js files are text/plain, which browsers refuse to run.
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("model/gltf-binary", ".vrm")
mimetypes.add_type("application/octet-stream", ".vrma")

load_dotenv(cfg.HERE / ".env")
PORT = int(os.getenv("SELIA_PORT") or cfg.PORT)    # the variable is for trying things on another port
WEB_DIR = cfg.HERE / "web"
AVATARS_DIR = cfg.HERE / "avatars"
ANIMATIONS_DIR = cfg.HERE / "animations"           # .vrma files; their name becomes the move's name
SETTINGS_FILE = cfg.DATA_DIR / "saved_settings.json"
for folder in (cfg.DATA_DIR, AVATARS_DIR, ANIMATIONS_DIR, cfg.HISTORY_DIR):
    folder.mkdir(exist_ok=True)


# ===========================================================================
# Shared state
# ===========================================================================
class State:
    def __init__(self):
        self.mode = cfg.MODE
        self.memory_enabled = cfg.MEMORY_ENABLED
        self.idle_talk = cfg.IDLE_TALK
        self.read_aloud = cfg.READ_MESSAGE_ALOUD
        self.paused = False
        self.hidden = False                       # she's not shown on stream, but still talks
        self.surprise = cfg.SURPRISE              # 0-100: how unpredictable she is
        self.patience = cfg.PATIENCE
        self.idle_limit = cfg.MAX_IDLE_IN_A_ROW
        self.load()

        self.queue = deque(maxlen=cfg.QUEUE_SIZE)  # waiting chat messages
        self.stream_lines = deque(maxlen=cfg.SHORT_TERM_LINES)   # short-term memory
        self.memory_lines = []                    # chat since the last memory pass
        self.replies_since_memory = 0
        self.seen_chatters = set()                # for the "wave at new people" gesture
        self.busy = False                         # thinking or speaking
        self.status = "starting"
        self.last_activity = time.time()
        self.idle_in_a_row = 0
        self.idle_wait = self.patience            # this time's wait; a bit different every time
        self.feeling = "neutral"
        self.discord_status = "off" if not cfg.DISCORD_ENABLED else "connecting"
        self.ai_problem = "looking for the AI..."  # "" when the AI server is there
        self.log = deque(maxlen=60)
        self.current_done = None                  # asyncio.Event for the clip being spoken
        self.current_id = None
        self.turn = None                          # the chat message being answered
        self.wake = asyncio.Event()               # set when there's something new to do
        self.lines_to_remember = []               # chat waiting to be turned into memories
        self.remembering = None                   # the task doing that

    def public(self):
        return {
            "mode": self.mode, "memory_enabled": self.memory_enabled, "idle_talk": self.idle_talk,
            "read_aloud": self.read_aloud, "paused": self.paused, "hidden": self.hidden, "surprise": self.surprise,
            "patience": self.patience, "idle_limit": self.idle_limit, "status": self.status,
            "feeling": self.feeling, "busy": self.busy,
            "queue": [f"{m['name']}: {m['text']}" for m in self.queue],
            "avatars": len(hub.avatars), "discord": self.discord_status,
            "name": cfg.NAME, "model": model_name(), "ai_problem": self.ai_problem, "avatar_problem": avatar_problem(),
            "history": old_chats.status, "history_ready": old_chats.ready,
        }

    # What you change on the control page is kept in data/saved_settings.json
    # (except Pause, so she never starts a stream silent).
    def load(self):
        if SETTINGS_FILE.exists():
            try:
                saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
                for key in SETTINGS:
                    if key in saved and key != "paused":
                        setattr(self, key, SETTINGS[key](saved[key]))
            except (ValueError, TypeError) as error:
                print(f"saved_settings.json couldn't be read ({error}); using settings.py")

    def save(self):
        kept = {key: getattr(self, key) for key in SETTINGS if key != "paused"}
        SETTINGS_FILE.write_text(json.dumps(kept, indent=2), encoding="utf-8")

    def rest(self):
        """Start the silence timer again, with a new random length."""
        self.last_activity = time.time()
        swing = self.surprise / 100
        self.idle_wait = self.patience * random.uniform(1 - 0.5 * swing, 1 + 0.7 * swing)


def model_name():
    """Without its folder, which may have your name in it, in case this page is ever on screen."""
    return re.split(r"[\\/]", brain.model or "")[-1]


def number(low, high):
    return lambda value: min(max(int(value), low), high)


# What the control page may change, and how each value is checked.
SETTINGS = {
    "mode": lambda value: "raw" if value == "raw" else "rag",
    "memory_enabled": bool, "idle_talk": bool, "read_aloud": bool, "paused": bool, "hidden": bool,
    "surprise": number(0, 100), "patience": number(15, 600), "idle_limit": number(1, 50),
}
state = State()


# ===========================================================================
# WebSocket hub: avatar pages, control pages, and mirrors (the silent copy of
# her on the control page, which sees everything but never counts as on screen)
# ===========================================================================
class Hub:
    def __init__(self):
        self.avatars = set()
        self.controls = set()
        self.mirrors = set()

    async def _send(self, sockets, message):
        data = json.dumps(message)
        for ws in list(sockets):
            try:
                await ws.send_str(data)
            except Exception:
                for group in (self.avatars, self.controls, self.mirrors):
                    group.discard(ws)

    async def to_avatars(self, message):
        await self._send(self.avatars | self.mirrors, message)

    async def to_controls(self, message):
        await self._send(self.controls, message)

    async def push_state(self):
        await self.to_controls({"type": "state", **state.public()})

    async def push_voices(self):
        await self.to_controls({"type": "voices", **shelf.public()})

    async def push_memories(self):
        await self.to_controls({"type": "memories", "items": memories.items if memories else []})


hub = Hub()


async def log(kind, text, about=None):
    """`about`: the name of the chatter it's about, for the control page."""
    stamp = time.strftime("%H:%M:%S")
    print(f"[{stamp}] {kind}: {text}")
    entry = {"time": stamp, "kind": kind, "text": text, "about": about}
    state.log.append(entry)
    await hub.to_controls({"type": "log", **entry})


async def set_status(text):
    state.status = text
    await hub.push_state()


# ===========================================================================
# Chat in
# ===========================================================================
async def on_chat(name, text):
    """A chat message arrived (from Discord or the control page's test box)."""
    state.stream_lines.append(brain_module.chat_line(name, text))
    state.memory_lines.append(brain_module.chat_line(name, text))
    state.queue.append({"name": name, "text": text, "time": time.time()})
    state.rest()
    state.idle_in_a_row = 0
    state.wake.set()
    if state.remembering:
        state.remembering.cancel()                # answering comes first; it tries again later
    await log("chat", f"{name}: {text}")
    await hub.push_state()


class StreamDiscord(discord.Client):
    def __init__(self):
        intents = discord.Intents.default()
        intents.message_content = True        # needs "Message Content Intent" in the developer portal
        super().__init__(intents=intents)

    async def on_ready(self):
        state.discord_status = f"connected as {self.user}"
        await log("discord", state.discord_status)
        await hub.push_state()

    async def on_message(self, message):
        if message.author.bot or message.channel.id not in cfg.CHANNEL_IDS:
            return
        text = message.clean_content                       # mentions become @names
        text = re.sub(r"<a?:(\w+):\d+>", r"\1", text)   # custom emoji -> its name
        text = re.sub(r"https?://\S+", "", text)
        text = " ".join(text.split())
        if not text or len(text) > cfg.MAX_MESSAGE_CHARS:
            return
        await on_chat(" ".join(message.author.display_name.split()).replace(":", ""), text)


async def run_discord():
    token = os.getenv("DISCORD_BOT_TOKEN")
    missing = "add your bot's token to .env" if not token else "add CHANNEL_IDS to my_settings.py" if not cfg.CHANNEL_IDS else ""
    if missing:
        state.discord_status = f"not set up yet ({missing}, then restart)"
        await log("discord", state.discord_status)
        return
    client = StreamDiscord()
    try:
        await client.start(token)
    except discord.PrivilegedIntentsRequired:
        state.discord_status = "needs Message Content Intent (developer portal > Bot)"
        await log("discord", "Turn on 'Message Content Intent' for the bot in the Discord developer portal, then restart.")
    except discord.LoginFailure:
        state.discord_status = "bad token"
        await log("discord", "Discord rejected the bot token.")
    except Exception as error:
        state.discord_status = f"error: {error}"
        await log("discord", f"stopped: {error}")
    await hub.push_state()


# ===========================================================================
# Speaking
# ===========================================================================
async def make_part(kind, text, feeling):
    """One spoken piece: audio, word times, and the voice settings it needs."""
    voice, rate, pitch, speed = voice_settings.edge_options(shelf.live, feeling)
    part = {"kind": kind, "text": text, "feeling": feeling, "words": [], "audio": None, "speed": speed, "fx": shelf.live}
    try:
        audio, words = await tts.synthesize(text, voice, rate, pitch)
        part.update(words=words, audio=base64.b64encode(audio).decode("ascii"))
        return part, tts.duration_of(words, text) / speed
    except Exception as error:
        await log("error", f"voice failed ({error}); showing text only")
        return part, tts.duration_of([], text)


async def speak(kind, text, feeling="neutral"):
    """Say one thing on the avatar page(s) and wait until it has been spoken."""
    await play([await make_part(kind, text, feeling)], feeling)


async def play(pieces, feeling="neutral", question=None, more=False, get_next=None):
    """
    Play spoken pieces on the avatar page(s) and wait until they're finished.
    `question` keeps the chat message on screen; `more` means the answer follows.
    `get_next` gives later pieces, one at a time, until it returns None.
    """
    done = asyncio.Event()
    state.current_id, state.current_done = speech, _ = uuid.uuid4().hex[:8], done
    ends = time.time() + sum(seconds for _, seconds in pieces)
    kind = pieces[0][0]["kind"]
    await hub.to_avatars({
        "type": "speak", "id": speech, "parts": [part for part, _ in pieces], "feeling": feeling,
        "question": question, "more": more, "open": bool(get_next),
    })
    await set_status(f"reading {question['name']}'s message" if kind == "question" else "speaking")
    while get_next and not done.is_set():
        piece = await get_next()
        if piece is None:
            await hub.to_avatars({"type": "part", "id": speech, "last": True})
            break
        ends = max(ends, time.time()) + piece[1]
        await hub.to_avatars({"type": "part", "id": speech, "part": piece[0]})
    try:
        await asyncio.wait_for(done.wait(), timeout=max(0, ends - time.time()) + 15)
    except asyncio.TimeoutError:
        await log("error", "the avatar never said it finished; carrying on")
    state.current_done = None
    state.current_id = None


async def feel(text, is_reply=False):
    """How she feels about a chat message, or about her own line."""
    if not brain.ready:
        return reactions.from_words(text)
    return await asyncio.to_thread(reactions.pick, brain.client, brain.model, text, is_reply)


async def set_feeling(feeling):
    state.feeling = feeling
    await hub.push_state()


# ===========================================================================
# The main loop: answer chat, talk when it's quiet, remember things
# ===========================================================================
def mode_now():
    return "rag" if state.mode == "rag" and old_chats.ready else "raw"


def build_prompt(question, asker):
    """The whole prompt for an answer: looks up chat history and memories (in a thread)."""
    recent = list(state.stream_lines)
    question_line = brain_module.chat_line(asker, question)
    # Leave out the question itself (it gets its own line), and messages still
    # waiting for their own answer, or she mixes up who said what.
    waiting = [brain_module.chat_line(m["name"], m["text"]) for m in list(state.queue)]
    for line in [question_line, *waiting]:
        if line in recent:
            del recent[len(recent) - 1 - recent[::-1].index(line)]
    remembered = []
    if state.memory_enabled and memories:
        query = " ".join(recent[-4:] + [question_line])
        remembered = memories.recall(query, cfg.MEMORY_RECALL)
    return brain.build_messages(question, asker, mode_now(), recent, remembered)


class Turn:
    """
    One chat message and the answer to it. Creating it starts all the slow work
    at once: her feeling about it, the audio for reading it out, and the answer,
    which is turned into speech sentence by sentence while it's being written.
    """

    def __init__(self, message):
        self.message = message
        self.name, self.text = message["name"], message["text"]
        self.card = {"name": self.name, "text": self.text} if state.read_aloud else None
        self.blocked = bool(self.card) and text_filter.blocks(f"{self.name} {self.text}")
        self.sentences = []                       # what she'll have said
        self.mood = "neutral"                     # how she feels about her own answer
        self.written = asyncio.Event()            # the answer's text is complete
        self.tasks = []
        if self.blocked:
            self.written.set()
            return
        self.to_say, self.pieces = asyncio.Queue(), asyncio.Queue(maxsize=3)      # text -> speech
        self.feeling = self.start(feel(self.text))
        # Her voice for reading it out can't wait for the model, so it goes by the words in it.
        self.reading = self.start(make_part("question", cfg.READ_ALOUD_AS.format(name=self.name, text=self.text), reactions.from_words(self.text))) if self.card else None
        self.start(self.write())
        self.start(self.voice())

    def start(self, job):
        task = asyncio.create_task(job)
        self.tasks.append(task)
        return task

    async def write(self):
        """The answer, checked against the filter before any of it can be spoken."""
        try:
            messages = await asyncio.to_thread(build_prompt, self.text, self.name)
            await self.feeling                    # first, or it would have to wait for the long prompt
            async with aclosing(brain.write(messages, state.surprise)) as answer:
                async for sentence in answer:
                    blocked = text_filter.blocks(" ".join([*self.sentences, sentence]))
                    if blocked:
                        await log("filter", f"blocked part of a reply: {sentence[:60]}...")
                        if self.sentences:
                            break                 # leave it at what she has said already
                        sentence = cfg.FILTERED_REPLY
                    self.sentences.append(sentence)
                    self.to_say.put_nowait(sentence)
                    if blocked:
                        break
        except Exception as error:
            await log("error", f"the AI didn't answer: {error}")
        finally:
            self.to_say.put_nowait(None)
            if self.sentences:
                reply = " ".join(self.sentences)
                after_reply(reply)
                await log("reply", reply, self.name)
            self.written.set()
            state.wake.set()

    async def voice(self):
        """Turns sentences into speech. Ones that are already waiting are said in one go."""
        ended, first = False, True
        while not ended:
            text = await self.to_say.get()
            if text is None:
                break
            while not first and not self.to_say.empty() and len(text) < 220:
                extra = self.to_say.get_nowait()
                if extra is None:
                    ended = True
                    break
                text += " " + extra
            if first:
                self.mood = await feel(text, is_reply=True)
                first = False
            await self.pieces.put(await make_part("reply", text, self.mood))
        await self.pieces.put(None)

    async def stop(self):
        """Skipped: stop writing, and don't say the rest."""
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        while not self.pieces.empty():
            self.pieces.get_nowait()
        self.pieces.put_nowait(None)
        self.written.set()


async def react(turn):
    """Her face and body for the message, as soon as the model has picked a feeling."""
    feeling = await turn.feeling
    is_new = turn.name not in state.seen_chatters
    state.seen_chatters.add(turn.name)
    gesture = "wave" if is_new and feeling in ("neutral", "happy", "curious", "excited") else None
    await set_feeling(feeling)
    await log("feeling", f"{feeling} about {turn.name}'s message", turn.name)
    await hub.to_avatars({"type": "react", "feeling": feeling, "gesture": gesture})


async def handle_message(turn):
    state.busy, state.turn = True, turn
    waited, reacting = [], None
    since = lambda: time.time() - turn.message["time"]
    try:
        if turn.blocked:
            await log("filter", f"skipped a chat message from {turn.name}")
            return
        await set_status(f"thinking about {turn.name}'s message")
        reacting = asyncio.create_task(react(turn))
        if turn.reading:
            piece = await turn.reading
            waited.append(f"started reading after {since():.1f} s")
            await play([piece], reactions.from_words(turn.text), turn.card, more=True)
        else:
            await hub.to_avatars({"type": "thinking", "on": True})
        await set_status(f"thinking about {turn.name}'s message")
        first = await turn.pieces.get()
        await asyncio.wait([reacting])            # her answer's mood comes after her reaction
        if first is None:
            return
        waited.append(f"answered after {since():.1f} s")
        await log("speed", ", ".join(waited))
        await set_feeling(turn.mood)
        await play([first], turn.mood, turn.card, get_next=turn.pieces.get)
    except asyncio.CancelledError:
        if not turn.written.is_set():
            raise                                 # we're shutting down, this wasn't a skip
    finally:
        state.turn = None
        if reacting:
            reacting.cancel()
        await go_quiet()


async def handle_idle():
    state.busy = True
    try:
        await set_status("chat is quiet, thinking of something to say")
        # Her own lines are left out, or she copies them.
        recent = [line for line in state.stream_lines if f"| {brain_module.MODEL_NAME}:" not in line][-6:]
        remembered = []
        if state.memory_enabled and memories and memories.items and random.random() < 0.35:
            remembered = [random.choice(memories.items)["text"]]
        line, tries = await asyncio.to_thread(brain.idle_line, idle, mode_now(), recent, remembered, state.surprise)
        if not line:
            await log("idle", f"threw away {tries} ideas that were too close to old ones; staying quiet for now")
            return
        if text_filter.blocks(line):
            await log("filter", f"blocked an idle line: {line[:60]}...")
            return
        if state.queue:                           # someone spoke up while she was thinking
            return
        idle.remember(line)
        await log("reply (idle)", line)
        mood = await feel(line, is_reply=True)
        await set_feeling(mood)
        await speak("reply", line, mood)
        after_reply(line)
    except Exception as error:
        await log("error", f"idle talk failed: {error}")
    finally:
        state.idle_in_a_row += 1
        await go_quiet()


async def go_quiet():
    """Back to listening after saying something."""
    state.busy = False
    state.feeling = "neutral"
    state.rest()
    await hub.to_avatars({"type": "thinking", "on": False})
    await set_status("listening")


def after_reply(reply):
    line = brain_module.chat_line(brain_module.MODEL_NAME, reply)
    state.stream_lines.append(line)
    state.memory_lines.append(line)
    state.replies_since_memory += 1
    if state.memory_enabled and memories and state.replies_since_memory >= cfg.MEMORY_EVERY:
        state.lines_to_remember, state.memory_lines, state.replies_since_memory = state.memory_lines[-40:], [], 0


async def remember():
    """Runs when chat is quiet for a moment, because it keeps the model busy for a while."""
    try:
        new = await brain.make_memories(state.lines_to_remember)
        state.lines_to_remember = []
        for text in new:
            item = await asyncio.to_thread(memories.add, text, "auto")
            if item:
                await log("memory", text)
        await hub.push_memories()
    except Exception as error:
        state.lines_to_remember = []
        await log("error", f"making memories failed: {error}")
    finally:
        state.remembering = None


def next_turn():
    """Start on the newest waiting message (like a streamer reading chat), if there is one."""
    while state.queue and time.time() - state.queue[0]["time"] > cfg.MAX_MESSAGE_AGE:
        state.queue.popleft()
    return Turn(state.queue.pop()) if state.queue else None


async def something_new():
    """Wait for a message, or a moment."""
    try:
        await asyncio.wait_for(state.wake.wait(), timeout=0.25)
    except asyncio.TimeoutError:
        pass
    state.wake.clear()


async def watch_ai():
    """Keeps an eye on the AI server, so the control page can say when it's missing."""
    misses = 0
    while True:
        problem = await brain.check()
        misses = misses + 1 if problem else 0
        if problem and misses == 1 and not state.ai_problem:
            brain.ready = True                    # it may just be busy: look again first
        elif problem != state.ai_problem:
            state.ai_problem = problem
            await log("ai", problem or f"connected: {model_name()}")
            await hub.push_state()
        await asyncio.sleep(4 if problem else 20)


async def main_loop():
    await set_status("listening")
    ahead = None                                  # the next answer, prepared while she was talking
    while True:
        await something_new()
        if state.busy or state.paused or not hub.avatars or not brain.ready:
            continue
        if ahead and time.time() - ahead.message["time"] > cfg.MAX_MESSAGE_AGE:
            await ahead.stop()
            ahead = None
        turn, ahead = ahead or next_turn(), None
        now = time.time()
        if turn:
            await hub.push_state()
            answering = asyncio.create_task(handle_message(turn))
            while not answering.done():
                if not ahead and turn.written.is_set() and not state.paused:
                    ahead = next_turn()
                    if ahead:
                        await hub.push_state()
                await something_new()
            if not answering.cancelled() and answering.exception():
                await log("error", f"answering failed: {answering.exception()}")
        elif state.lines_to_remember and not state.remembering and now - state.last_activity > 5:
            state.remembering = asyncio.create_task(remember())
        elif (state.idle_talk and not state.remembering and state.idle_in_a_row < state.idle_limit
              and now - state.last_activity > state.idle_wait):
            await handle_idle()


# ===========================================================================
# Web server
# ===========================================================================
async def avatar_page(request):
    return web.FileResponse(WEB_DIR / "avatar.html")


async def control_page(request):
    return web.FileResponse(WEB_DIR / "control.html")


async def api_config(request):
    avatar = avatar_file()
    return web.json_response({"name": cfg.NAME, "version": page_version(),
                              "model_url": f"/avatars/{quote(avatar.name)}" if avatar else None})


def avatar_file():
    if cfg.AVATAR:
        return AVATARS_DIR / cfg.AVATAR if (AVATARS_DIR / cfg.AVATAR).exists() else None
    return next(iter(sorted(AVATARS_DIR.glob("*.vrm"))), None)


def avatar_problem():
    """What's wrong with the avatar, in words for the control page, or ""."""
    path = avatar_file()
    if not path:
        return f"there is no {cfg.AVATAR} in the avatars folder" if cfg.AVATAR else "put a .vrm file in the avatars folder"
    stamp = (path, path.stat().st_mtime)
    if stamp not in _checked:
        try:
            with open(path, "rb") as file:
                size = struct.unpack("<12xI4x", file.read(20))[0]
                made_with = json.loads(file.read(size)).get("extensions", {})
            _checked[stamp] = ("" if "VRMC_vrm" in made_with else "it was exported as VRM 0.x, so it moves wrongly: export it as VRM 1.0"
                               if "VRM" in made_with else f"{path.name} isn't a VRM model")
        except (OSError, ValueError, struct.error):
            _checked[stamp] = f"{path.name} can't be read"
    return _checked[stamp]


_checked = {}


def page_version():
    """Changes when the avatar page or model does, so an old page in OBS can be told to reload."""
    scripts = [path for path in WEB_DIR.glob("*.js") if not path.name.startswith(("control", "_"))]
    files = [*scripts, WEB_DIR / "avatar.html", *filter(None, [avatar_file()])]
    return "-".join(str(int(path.stat().st_mtime)) for path in sorted(files))


async def api_voice(request):
    """Everything the voice page needs once: the settings' ranges and Edge's voices."""
    return web.json_response({"controls": voice_settings.CONTROLS, "defaults": voice_settings.defaults(),
                              "speakers": await tts.offered_voices()})


async def api_preview(request):
    """Speech for the control page only: it never goes to the stream."""
    data = await request.json()
    settings = voice_settings.clean(data.get("settings"))
    text = " ".join(str(data.get("text", "")).split())[:300]
    if not text:
        raise web.HTTPBadRequest(text="nothing to say")
    voice, rate, pitch, speed = voice_settings.edge_options(settings, reactions.from_words(text))
    try:
        audio, _ = await tts.synthesize(text, voice, rate, pitch)
    except Exception as error:
        raise web.HTTPBadGateway(text=f"Edge TTS didn't answer: {error}")
    return web.Response(body=audio, content_type="audio/mpeg", headers={"X-Speed": str(speed)})


async def api_surprise(request):
    return web.json_response(voice_settings.surprise([voice["id"] for voice in await tts.offered_voices()]))


def animation_names():
    return sorted(path.stem for path in ANIMATIONS_DIR.glob("*.vrma"))


async def websocket(request):
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)
    role = request.query.get("role", "control")
    group = {"avatar": hub.avatars, "mirror": hub.mirrors}.get(role, hub.controls)
    group.add(ws)
    if role == "avatar":
        await log("avatar", "avatar page connected")
    if role in ("avatar", "mirror"):
        if request.query.get("v") != page_version():      # an older page is still open (OBS keeps them)
            await ws.send_str(json.dumps({"type": "reload"}))
        await ws.send_str(json.dumps({"type": "hidden", "on": state.hidden}))
    else:
        await ws.send_str(json.dumps({"type": "state", **state.public()}))
        await ws.send_str(json.dumps({"type": "memories", "items": memories.items if memories else []}))
        await ws.send_str(json.dumps({"type": "animations", "names": animation_names()}))
        await ws.send_str(json.dumps({"type": "voices", **shelf.public()}))
        for entry in state.log:
            await ws.send_str(json.dumps({"type": "log", **entry}))
    await hub.push_state()

    try:
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                continue
            await handle_ws(json.loads(msg.data), role)
    finally:
        group.discard(ws)
        if role == "avatar":
            await log("avatar", "avatar page disconnected")
            if state.current_done and not hub.avatars:
                state.current_done.set()          # nobody left to tell us she finished
        await hub.push_state()
    return ws


async def handle_ws(data, role):
    kind = data.get("type")
    if kind == "done":
        if role == "avatar" and state.current_done and data.get("id") == state.current_id:
            state.current_done.set()
        return
    if role != "control":
        return

    if kind == "set":
        key = data["key"]
        if key in SETTINGS:
            value = SETTINGS[key](data["value"])
            setattr(state, key, value)
            state.save()
            if key == "hidden":
                await hub.to_avatars({"type": "hidden", "on": value})
            if key in ("idle_talk", "patience", "idle_limit"):
                state.idle_in_a_row = 0
                state.rest()
            await log("setting", f"{key} = {value}")
    elif kind == "voice_use":
        shelf.use(data["settings"], data.get("id"))
        await hub.to_avatars({"type": "voice", "fx": shelf.live})
        await log("voice", f"now on stream: {str(data.get('name') or 'unsaved voice')[:40]}")
        await hub.push_voices()
    elif kind == "voice_save":
        voice = shelf.save(data.get("name", ""), data["settings"], data.get("id"))
        await log("voice", f"saved {voice['name']}")
        await hub.push_voices()
        await hub.to_controls({"type": "voice_saved", "id": voice["id"], "key": data.get("key")})
    elif kind == "voice_delete":
        voice = shelf.delete(data["id"])
        if voice:
            await log("voice", f"deleted {voice['name']}")
        await hub.push_voices()
    elif kind == "idle_now":
        if not state.busy and brain.ready:
            asyncio.create_task(handle_idle())
    elif kind == "react":
        if data.get("name") in reactions.FEELINGS:
            await hub.to_avatars({"type": "react", "feeling": data["name"], "gesture": None, "hold": 4})
    elif kind == "skip":
        if state.turn:
            await state.turn.stop()
        await hub.to_avatars({"type": "stop"})
        if state.current_done:
            state.current_done.set()
    elif kind == "test":
        await on_chat(str(data.get("name") or "Viewer")[:40], str(data["text"])[:cfg.MAX_MESSAGE_CHARS])
    elif kind == "say" and data.get("text"):
        if not state.busy:
            asyncio.create_task(say_exact(data["text"]))
    elif kind == "gesture":
        await hub.to_avatars({"type": "gesture", "name": data["name"]})
    elif kind == "memory_add" and memories:
        item = await asyncio.to_thread(memories.add, data["text"], "fixed", False)
        if item:
            await log("memory", f"added: {item['text']}")
        await hub.push_memories()
    elif kind == "memory_delete" and memories:
        await asyncio.to_thread(memories.delete, data["id"])
        await hub.push_memories()
    elif kind == "reload_filter":
        text_filter.reload()
        await log("setting", f"filter reloaded ({len(text_filter.patterns)} patterns)")
    elif kind == "reload_avatar":
        await hub.to_avatars({"type": "reload"})
    await hub.push_state()


async def say_exact(text):
    state.busy = True
    try:
        if text_filter.blocks(text):
            text = cfg.FILTERED_REPLY
        await log("reply (your words)", text)
        mood = await feel(text, is_reply=True)
        await set_feeling(mood)
        await speak("reply", text, mood)
    finally:
        await go_quiet()


async def watch_history():
    """Reads the old chats in the background and shows how far it is."""
    if not old_chats.files:
        return
    worker = threading.Thread(target=old_chats.load, daemon=True)
    worker.start()
    shown = ""
    while worker.is_alive() or shown != old_chats.status:
        if shown != old_chats.status:
            shown = old_chats.status
            await hub.push_state()
        await asyncio.sleep(1)


async def start_background(app):
    app["tasks"] = [asyncio.create_task(main_loop()), asyncio.create_task(watch_ai()), asyncio.create_task(watch_history())]
    if cfg.DISCORD_ENABLED and not os.getenv("SELIA_NO_DISCORD"):   # set it to test without Discord
        app["tasks"].append(asyncio.create_task(run_discord()))
    else:
        state.discord_status = "off"


@web.middleware
async def only_us(request, handler):
    """Other websites open in your browser may not read your chat or make her talk."""
    origin = request.headers.get("Origin")
    here = request.host.rsplit(":", 1)[0]
    if (origin and origin.split("://")[-1] != request.host) or (
            cfg.HOST == "127.0.0.1" and here not in ("localhost", "127.0.0.1", "[::1]")):
        raise web.HTTPForbidden(text="Only this computer can use this page.")
    return await handler(request)


@web.middleware
async def no_cache(request, handler):
    """So edits to the page (and a new model) show up on reload, in OBS too."""
    response = await handler(request)
    if not request.path.startswith("/web/vendor/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def make_app():
    app = web.Application(middlewares=[only_us, no_cache])
    app.router.add_get("/", avatar_page)
    app.router.add_get("/control", control_page)
    app.router.add_get("/api/config", api_config)
    app.router.add_get("/api/voice", api_voice)
    app.router.add_get("/api/surprise", api_surprise)
    app.router.add_post("/api/preview", api_preview)
    app.router.add_get("/ws", websocket)
    app.router.add_static("/web/", WEB_DIR)
    app.router.add_static("/avatars/", AVATARS_DIR)
    app.router.add_static("/animations/", ANIMATIONS_DIR)
    app.on_startup.append(start_background)
    return app


# ===========================================================================
# Start
# ===========================================================================
embedder = embeddings.load()
old_chats = History(embedder)
brain = brain_module.Brain(old_chats, cfg.PERSONA_FILE.read_text(encoding="utf-8"), os.getenv("LLM_API_KEY"))
memories = MemoryStore(cfg.DATA_DIR / "memories.json", embedder)
text_filter = brain_module.Filter(cfg.FILTER_FILE)
idle = IdleTalk(cfg.DATA_DIR / "idle_history.json")
shelf = voice_settings.VoiceShelf(cfg.DATA_DIR / "voices.json")
print(f"Ready: {len(memories.items)} memories, {len(text_filter.patterns)} never-say patterns")
print(f"Avatar (OBS Browser Source): http://localhost:{PORT}")
print(f"Control page:                http://localhost:{PORT}/control")

if __name__ == "__main__":
    web.run_app(make_app(), host=cfg.HOST, port=PORT, print=None)
