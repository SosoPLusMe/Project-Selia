"""
idle_talk.py
============

What to say when chat goes quiet, without repeating itself.

A fixed "say something" prompt gives the same answer every time: the search
finds the same old messages, and the model copies its own last line. So each
time this picks, at random:

  - a KIND of thing to say (a question, a tiny story, a hot take, ...)
  - a SUBJECT to say it about, or a random moment from the old chat history

Both come from shuffled "bags", so nothing comes up twice until everything
has had a turn. The last things it said are saved in data/idle_history.json, and
a line that is too close to one of them is thrown away and tried again.

Add your own kinds and subjects to the two lists below.
"""

import json
import random
import re

# {subject} is filled in from SUBJECTS.
KINDS = [
    "Ask chat one fun, specific question about {subject}.",
    "Give chat a silly 'would you rather' about {subject}.",
    "Share a strong, slightly ridiculous opinion about {subject}.",
    "Tell a tiny made-up story, three sentences at most, about {subject}.",
    "Complain dramatically about {subject}, as if it ruined your day.",
    "Describe a strange dream you had about {subject}.",
    "Invent a conspiracy theory about {subject}.",
    "Give chat some confident but useless advice about {subject}.",
    "Make up a two-line rhyme about {subject}.",
    "Rate {subject} out of ten and explain the score.",
    "Read out a fake breaking news headline about {subject}.",
    "Admit a small embarrassing secret that involves {subject}.",
    "Make a prediction about the future of {subject}.",
    "Pitch a terrible business idea based on {subject}.",
    "Wonder out loud what {subject} must be like for an AI like you.",
    "Tell chat why {subject} deserves more respect.",
    "Challenge chat to a small game about {subject}.",
    "Say what you would do with {subject} if you had a real body for one day.",
]

# Used with a random bit of real chat history instead of a subject.
MOMENT_KINDS = [
    "The old chat above just popped into your head. Tease the people in it a little.",
    "The old chat above just popped into your head. Ask chat what on earth was going on there.",
    "The old chat above just popped into your head. Say what you think about it now.",
    "The old chat above just popped into your head. Pick one thing from it and go off on a tangent.",
    "The old chat above just popped into your head. Retell it as if it were a legendary event.",
]

SUBJECTS = [
    "rain", "vending machines", "seagulls", "group projects", "toast", "buses that never come", "socks",
    "the moon", "pigeons", "instant noodles", "alarm clocks", "elevators", "cats", "cereal", "deadlines",
    "haunted houses", "umbrellas", "garlic bread", "video game tutorials", "tea", "lost chargers", "dinosaurs",
    "karaoke", "the ocean", "loading screens", "blankets", "ghosts", "Mondays", "sandwiches",
    "roommates", "robots", "sleeping in", "pirates", "houseplants", "awkward silences", "snow", "pancakes",
    "time travel", "passwords", "frogs", "final bosses", "airports", "candles", "hiccups", "aliens", "libraries",
    "bad haircuts", "pizza toppings", "early mornings", "sandcastles", "wizards", "headphones", "left-handed people",
    "board games", "autocorrect", "bees", "secret tunnels", "hot chocolate", "traffic lights", "villains",
    "shopping trolleys", "thunderstorms", "tiny hats", "midnight snacks", "bugs in code", "old photos",
]

HISTORY_SIZE = 60           # lines remembered between streams
MAX_TRIES = 3

COMMON_WORDS = set("""a about all am an and are as at be been but by can could did do does for from get got had has
have he her him his how i if in is it its just like me more my no not of on one or our out she so some than that
the their them then there they this to too up us was we were what when which who why will with would you your im
ive its dont chat stream really think thinking know""".split())


class Bag:
    """Gives the items back in random order; everything once before anything twice."""

    def __init__(self, items):
        self.items = list(items)
        self.left = []

    def pick(self):
        if not self.left:
            self.left = random.sample(self.items, len(self.items))
        return self.left.pop()


def key_words(text):
    return {w for w in re.findall(r"[a-z]+", text.lower().replace("'", "")) if w not in COMMON_WORDS}


def opening(text, count=4):
    return " ".join(re.findall(r"[a-z']+", text.lower())[:count])


class IdleTalk:
    def __init__(self, path):
        self.path = path
        self.kinds, self.moments, self.subjects = Bag(KINDS), Bag(MOMENT_KINDS), Bag(SUBJECTS)
        self.history = []
        if path.exists():
            try:
                self.history = json.loads(path.read_text(encoding="utf-8"))["said"]
            except (ValueError, KeyError):
                pass                                # a broken file just means a fresh start

    def too_similar(self, text):
        """Is this (nearly) something it already said?"""
        words = key_words(text)
        for old in self.history:
            if opening(text, 6) == opening(old, 6):
                return True
            old_words = key_words(old)
            smaller = min(len(words), len(old_words))
            if smaller >= 4 and len(words & old_words) / smaller > 0.5:
                return True
        return False

    def make_prompt(self, use_moment):
        if use_moment:
            task = self.moments.pick()
        else:
            task = self.kinds.pick().format(subject=self.subjects.pick())
        prompt = ("Chat is quiet, so you are talking to the stream on your own. " + task +
                  " Keep it to one to three sentences.")
        starts = list(dict.fromkeys(opening(line, 3) for line in self.history[-6:]))
        if starts:
            prompt += " Do not start with: " + "; ".join(f'"{s}"' for s in starts) + "."
        return prompt

    def remember(self, text):
        self.history = (self.history + [text])[-HISTORY_SIZE:]
        self.path.write_text(json.dumps({"said": self.history}, indent=2, ensure_ascii=False), encoding="utf-8")

