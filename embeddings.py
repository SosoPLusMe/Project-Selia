"""
embeddings.py
=============

Turns text into numbers, so memories and old messages can be found.

With requirements-search.txt installed, a small AI model does it by meaning:
"my dog is sick" finds "Rex threw up again". Without it, text is matched by
the words it shares, which needs no download and no waiting.
"""

import re
import threading
import zlib

import numpy as np

import settings as cfg

COMMON = set("""a about all am an and any are as at be been but by can could did do does for from get got had has have
he her him his how i if in is it its just like me my no not of on one or our out she so some than that the their them
then there they this to too up us was we were what when where which who why will with would you your im ive dont whats
thats really think know""".split())


class ByWords:
    """Texts that share uncommon words end up close together."""

    name = "words"
    least = 0.2           # how close a memory must be to count (0-1)
    least_history = 0     # and an old message; the best few of a lot are used anyway
    SIZE = 1024

    def encode(self, texts, query=False):
        vectors = np.zeros((len(texts), self.SIZE), dtype="float32")
        for row, text in enumerate(texts):
            for word in re.findall(r"\w+", text.lower().replace("'", "")):
                if word in COMMON or len(word) < 2:
                    continue
                if len(word) > 4 and word.endswith("s"):
                    word = word[:-1]
                vectors[row, zlib.crc32(word.encode()) % self.SIZE] += 1
        lengths = np.linalg.norm(vectors, axis=1, keepdims=True)
        return vectors / np.where(lengths == 0, 1, lengths)


class ByMeaning:
    least = 0.35
    least_history = 0.3

    def __init__(self, name):
        import torch
        from sentence_transformers import SentenceTransformer

        gpu = cfg.EMBEDDINGS_ON_GPU and torch.cuda.is_available()
        self.name = name
        self.model = SentenceTransformer(name, device="cuda" if gpu else "cpu",
                                         model_kwargs={"dtype": torch.float16} if gpu else {})
        self.model.max_seq_length = 512
        # Some models want questions marked as such.
        self.query_prompt = "query" if "query" in (self.model.prompts or {}) else None
        self.lock = threading.Lock()

    def encode(self, texts, query=False):
        with self.lock:
            return self.model.encode(texts, prompt_name=self.query_prompt if query else None,
                                     normalize_embeddings=True, convert_to_numpy=True,
                                     show_progress_bar=False).astype("float32")


def load():
    try:
        import sentence_transformers  # noqa: F401
    except ImportError:
        print("Searching memories by words (install requirements-search.txt to search by meaning)")
        return ByWords()
    print(f"Loading {cfg.EMBEDDING_MODEL} (the first time, this downloads it)...")
    return ByMeaning(cfg.EMBEDDING_MODEL)
