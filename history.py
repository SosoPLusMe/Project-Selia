"""
history.py
==========

Optional: lets the AI look things up in your old chats. Put exports in the
chat_history folder and restart. It reads:

  - Discord:   .json files from DiscordChatExporter
  - WhatsApp:  .txt files from "Export chat"
  - Anything:  .txt files with lines like   2026-05-01 | Sam: hello there

The first time (and when the files change) every message is indexed in the
background, which can take a while. The result is kept in the data folder.
Nothing is uploaded, except that the lines it finds go into the prompt, so
with an online AI service they do leave your computer.
"""

import hashlib
import json
import random
import re

import numpy as np

import settings as cfg

LONGEST = 800                             # letters of one old message shown to the AI
BATCH = 32

PLAIN = re.compile(r"^(\d{4}-\d\d-\d\d) \| ([^:]{1,60}): (.+)$")
WHATSAPP = re.compile(r"^\u200e?\[?(\d{1,2})[/.](\d{1,2})[/.](\d{2,4}),? \d{1,2}[:.]\d\d(?:[:.]\d\d)?"
                      r"(?:[\s\u202f]?[APap]\.?[Mm]\.?)?\]?(?: -)? ([^:]{1,60}): (.+)$")


def read_text(path):
    rows = []
    for line in path.read_text(encoding="utf-8-sig", errors="replace").splitlines():
        plain, whatsapp = PLAIN.match(line), WHATSAPP.match(line)
        if plain:
            rows.append(list(plain.groups()))
        elif whatsapp:
            first, second, year, name, text = whatsapp.groups()
            day, month = (first, second) if cfg.HISTORY_DAY_FIRST else (second, first)
            rows.append([f"{int(year) % 100 + 2000}-{int(month):02}-{int(day):02}", name.strip(), text])
        elif rows and line.strip() and not re.match(r"^\u200e?\[?\d{1,2}[/.]\d", line):
            rows[-1][2] += " " + line.strip()                   # the message went on to another line
    rows = [[day, name, text.strip("\u200e ")] for day, name, text in rows]
    return [row for row in rows if row[2] and not re.search(r"omitted>?$|^<attached", row[2])]


def read_discord(path):
    messages = json.loads(path.read_text(encoding="utf-8-sig")).get("messages", [])
    return [[m["timestamp"][:10], m["author"].get("nickname") or m["author"]["name"], " ".join(m["content"].split())]
            for m in messages if m.get("content", "").strip() and not m["author"].get("isBot")]


class History:
    def __init__(self, embedder):
        self.embedder = embedder
        self.records, self.vectors = [], None
        self.status = "no chats in chat_history"
        self.files = sorted(p for p in cfg.HISTORY_DIR.glob("*") if p.suffix in (".json", ".txt") and p.stem.lower() != "readme")

    @property
    def ready(self):
        return self.vectors is not None

    def load(self):
        """Read the chats, and index them if they changed. Slow: run it in a thread."""
        for path in self.files:
            try:
                rows = read_discord(path) if path.suffix == ".json" else read_text(path)
            except (ValueError, KeyError, TypeError) as error:
                print(f"[history] couldn't read {path.name}: {error!r}")
                continue
            print(f"[history] {path.name}: {len(rows)} messages")
            self.records += [{"file": path.stem, "at": at, "day": day, "name": name, "text": text}
                             for at, (day, name, text) in enumerate(rows)]
        if not self.records:
            return
        texts = [f"{r['name']}: {r['text'][:LONGEST]}" for r in self.records]
        stamp = hashlib.sha256("\n".join([self.embedder.name, *texts]).encode()).hexdigest()
        cache = cfg.DATA_DIR / "history_index.npz"
        vectors = None
        if cache.exists():
            with np.load(cache) as saved:
                if str(saved["stamp"]) == stamp:
                    vectors = saved["vectors"].astype("float32")
        if vectors is None:
            parts = []
            for start in range(0, len(texts), BATCH):
                parts.append(self.embedder.encode(texts[start:start + BATCH]))
                self.status = f"reading your chats: {min(100, 100 * (start + BATCH) // len(texts))}%"
            vectors = np.vstack(parts)
            np.savez(cache, stamp=stamp, vectors=vectors.astype("float16"))
        self.vectors = vectors
        self.status = f"{len(self.records):,} old messages"
        print(f"[history] ready: {self.status}")

    def around(self, row, count):
        """The rows near this one, from the same chat and day."""
        middle = self.records[row]
        return [r for r in range(max(0, row - count), min(len(self.records), row + count + 1))
                if self.records[r]["file"] == middle["file"] and self.records[r]["day"] == middle["day"]]

    def search(self, question):
        """Snippets of old chat about the question: lists of records, oldest first."""
        scores = self.vectors @ self.embedder.encode([question], query=True)[0]
        best = [row for row in np.argsort(-scores)[:cfg.HISTORY_MATCHES] if scores[row] > self.embedder.least_history]
        rows = sorted({near for row in best for near in self.around(int(row), cfg.HISTORY_NEIGHBOURS)})
        snippets = []
        for row in rows:
            record = self.records[row]
            last = snippets[-1][-1] if snippets else None
            if last and last["file"] == record["file"] and last["at"] == record["at"] - 1 and last["day"] == record["day"]:
                snippets[-1].append(record)
            else:
                snippets.append([record])
        return sorted(snippets, key=lambda snippet: snippet[0]["day"])

    def random_moment(self, tries=20):
        """A random stretch of old chat, for something to talk about."""
        for _ in range(tries):
            snippet = [self.records[r] for r in self.around(random.randrange(len(self.records)), 3)]
            if len(snippet) >= 3 and sum(len(r["text"]) for r in snippet) > 120:
                return snippet
        return None


def as_text(snippets):
    return "\n\n".join(f"[{snippet[0]['file']}]\n" + "\n".join(f"{r['day']} | {r['name']}: {r['text'][:LONGEST]}" for r in snippet)
                       for snippet in snippets)
