"""
memory.py
=========

Long-term memory, the way kimjammer's Neuro (and the Stanford "Generative
Agents" paper) do it:

  - Every few replies the model reads the recent stream chat and writes down
    the 3 most important things as question-and-answer notes ("auto" memories).
  - You can add your own notes on the control page ("fixed" memories).
  - Before each reply, the notes most related to the recent chat are found by
    meaning (see embeddings.py) and put in the prompt.

Everything is saved in data/memories.json, so it remembers between streams.
"""

import json
import threading
import time
import uuid

import numpy as np


class MemoryStore:
    def __init__(self, path, embedder):
        self.path = path
        self.embedder = embedder
        self.lock = threading.Lock()
        self.items = []                     # [{"id", "text", "type", "created"}]
        if path.exists():
            self.items = json.loads(path.read_text(encoding="utf-8")).get("memories", [])
        self.vectors = embedder.encode([m["text"] for m in self.items]) if self.items else None

    def save(self):
        self.path.write_text(json.dumps({"memories": self.items}, indent=2, ensure_ascii=False), encoding="utf-8")

    def add(self, text, kind="auto", skip_duplicates=True):
        """Store a memory. Returns it, or None if an almost identical one exists."""
        text = " ".join(text.split())
        if not text:
            return None
        vector = self.embedder.encode([text])
        with self.lock:
            if skip_duplicates and self.items and float((self.vectors @ vector[0]).max()) > 0.92:
                return None
            item = {"id": uuid.uuid4().hex[:8], "text": text, "type": kind,
                    "created": time.strftime("%Y-%m-%d %H:%M")}
            self.items.append(item)
            self.vectors = vector if self.vectors is None else np.vstack([self.vectors, vector])
            self.save()
        return item

    def delete(self, memory_id):
        with self.lock:
            keep = [i for i, m in enumerate(self.items) if m["id"] != memory_id]
            self.items = [self.items[i] for i in keep]
            self.vectors = self.vectors[keep] if keep else None
            self.save()

    def recall(self, query, count):
        """The `count` memories most related to `query`."""
        with self.lock:
            if not self.items or not query.strip():
                return []
            scores = self.vectors @ self.embedder.encode([query], query=True)[0]
            best = np.argsort(-scores)[:count]
            return [self.items[i]["text"] for i in best if scores[i] >= self.embedder.least]
