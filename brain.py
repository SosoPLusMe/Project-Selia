"""
brain.py
========

Builds the prompts and gets the answers from your AI server (llama.cpp,
Ollama, LM Studio, or anything else that speaks the OpenAI API).

The persona is the system message. The user message has blocks of context,
each line in the same "date | name: message" style, and then the question:

  rag mode: old chat about the question + stream chat + memories + question
  raw mode: stream chat + memories + question
"""

import random
import re
from datetime import date

from openai import APIStatusError, AsyncOpenAI, OpenAI

import history as chat_history
import settings as cfg
from idle_talk import MAX_TRIES

MODEL_NAME = cfg.NAME_FOR_MODEL or cfg.NAME      # what the AI is called in its prompts
# Options only llama.cpp knows: answer straight away, without "thinking" first.
EXTRAS = {"chat_template_kwargs": {"enable_thinking": False}} if cfg.LLAMA_CPP else {}

HISTORY_INSTRUCTIONS = """
You can see excerpts from this community's real chat history, found by searching for the question.
Each line is: date | name: message. They can be jokes, sarcasm or out of context.
Use them if they help, but never quote them word for word. If they don't, just answer as yourself.
The question line says who is asking, so "I", "me" and "my" in it mean them. Today's date is {today}.
"""

MEMORY_PROMPT = """Here is part of a live stream chat:

{transcript}

Given only the chat above, what are the 3 most important things worth remembering about the people and topics in it? Write them as 3 question and answer pairs, one per line, exactly like this:
Q: <question> A: <answer>
Only output the 3 lines, nothing else."""


# Messages that old chats have nothing to add to: no search, and a much shorter prompt.
SMALL_TALK = re.compile(
    r"\W*(hi+|hey+|hello+|hiya|yo+|sup|lo+l|lmf?ao+|rofl|(ha){2,}h?|gg|nice|wow+|ok(ay)?|yes|no|bye+|gm|gn|good (morning|night)"
    rf"|thanks?|thank you|ty|merry christmas|happy new year)(\W+({re.escape(cfg.NAME)}|chat|everyone|every ?body|all|guys|there|you))*\W*", re.I)


def chat_line(name, text):
    return f"{date.today().isoformat()} | {name}: {text}"


class Filter:
    """Never-say list from filter_words.txt (regular expressions, one per line)."""

    def __init__(self, path):
        self.path = path
        self.reload()

    def reload(self):
        lines = self.path.read_text(encoding="utf-8").splitlines() if self.path.exists() else []
        self.patterns = [re.compile(line.strip(), re.IGNORECASE)
                         for line in lines if line.strip() and not line.lstrip().startswith("#")]

    def blocks(self, text):
        return any(p.search(text) for p in self.patterns)


EMOJI = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u200D]+")


def clean_reply(text):
    """Make a reply nice to say out loud."""
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S)
    text = re.sub(rf"^\s*\**\s*{re.escape(MODEL_NAME)}\s*(\*\*\s*:|:\s*\**)\s*", "", text, flags=re.I)
    text = re.sub(r"https?://\S+", "", text)
    text = EMOJI.sub("", text)
    text = re.sub(r"[*_#`~>|]", "", text)
    # Line breaks (songs, poems) become short pauses.
    text = re.sub(r"([^.!?,;:])\s*\n+\s*", r"\1. ", text.strip())
    text = re.sub(r"\s*\n+\s*", " ", text)
    return re.sub(r"\s{2,}", " ", text).strip()


# Where a sentence ends: . ! or ? and a space (not after "Mr." or "3."), or a new line.
SENTENCE_END = re.compile(r"(?<!\bMr)(?<!\bMrs)(?<!\bDr)(?<!\bvs)(?<!\d)[.!?…]+[\"'”’)*]*\s+|\n+")
SHORTEST = 16                                    # letters; "Oh no." waits for the next sentence


class Sentences:
    """Cuts a reply into sentences while it is still being written."""

    def __init__(self):
        self.waiting = ""

    def add(self, text):
        """The new text that is ready to be said, or ""."""
        self.waiting += text
        if "<think>" in self.waiting and "</think>" not in self.waiting:
            return ""
        for end in SENTENCE_END.finditer(self.waiting):
            ready = clean_reply(self.waiting[:end.end()])
            if len(ready) >= SHORTEST:
                self.waiting = self.waiting[end.end():]
                return ready
        return ""

    def rest(self):
        ready, self.waiting = clean_reply(self.waiting), ""
        return ready


class Brain:
    def __init__(self, old_chats, persona, api_key=None):
        self.old_chats = old_chats                # a history.History
        self.persona = persona.replace("{name}", MODEL_NAME).strip()
        # Windows tries "localhost" as an IPv6 address first, which wastes 2 seconds.
        address = cfg.LLM_URL.replace("//localhost", "//127.0.0.1")
        self.client = OpenAI(base_url=address, api_key=api_key or "not-needed")
        self.live_client = AsyncOpenAI(base_url=address, api_key=api_key or "not-needed")
        self.model = cfg.LLM_MODEL
        self.ready = False                        # is the AI server there?

    async def check(self):
        """Is the AI server there? Returns what's wrong, or "". Also picks a model if none was set."""
        try:
            offered = await self.live_client.with_options(timeout=5, max_retries=0).models.list()
            if not self.model and offered.data:
                self.model = offered.data[0].id
            problem = "" if self.model else f"{cfg.LLM_URL} has no models"
        except APIStatusError as error:
            problem = {401: "the AI service refused the key: check LLM_API_KEY in .env"}.get(error.status_code, "")
            if not problem and not self.model:    # it's there, it just can't list its models
                problem = "set LLM_MODEL in my_settings.py"
        except Exception:
            problem = f"nothing answers at {cfg.LLM_URL}"
        self.ready = not problem
        return problem

    def build_messages(self, question, asker, mode, stream_lines, memories, snippets=None):
        """`snippets`: chat history to use instead of searching for the question."""
        blocks = []
        if mode == "rag":
            if snippets is None:
                snippets = [] if SMALL_TALK.fullmatch(question) else self.old_chats.search(question)
            if snippets:
                blocks.append("Chat history excerpts:\n\n" + chat_history.as_text(snippets))
        if memories:
            blocks.append(f"[Things {MODEL_NAME} remembers]\n" + "\n".join(f"- {m}" for m in memories))
        if stream_lines:
            blocks.append("[Live stream chat, newest last]\n" + "\n".join(stream_lines))

        question_line = f"Question from {asker}" if asker else "Question"
        system = self.persona
        if mode == "rag":                         # always in there, so the server can keep it ready
            system += "\n" + HISTORY_INSTRUCTIONS.format(today=date.today().isoformat())
        user = "\n\n".join([*blocks, f"{question_line}: {question}"])
        if cfg.NAME != MODEL_NAME:
            user = re.sub(rf"\b{re.escape(cfg.NAME)}\b", MODEL_NAME, user, flags=re.I)
        return [{"role": "system", "content": system.strip()}, {"role": "user", "content": user}]

    def complete(self, messages, temperature=None, max_tokens=None):
        response = self.client.chat.completions.create(
            model=self.model,
            messages=messages,
            temperature=cfg.LLM_TEMPERATURE if temperature is None else temperature,
            max_tokens=max_tokens or cfg.LLM_MAX_TOKENS,
            extra_body=EXTRAS,
        )
        return response.choices[0].message.content or ""

    async def write(self, messages, surprise=50):
        """
        Yields the answer one sentence at a time, as soon as each is written.
        Cancelling it makes the AI stop writing too. `surprise` (0-100)
        makes the wording less predictable, a little.
        """
        stream = await self.live_client.chat.completions.create(
            model=self.model, messages=messages, max_tokens=cfg.LLM_MAX_TOKENS, stream=True,
            temperature=cfg.LLM_TEMPERATURE + surprise / 100 * 0.2,
            extra_body=EXTRAS,
        )
        cutter = Sentences()
        async with stream:
            async for chunk in stream:
                text = chunk.choices[0].delta.content if chunk.choices else None
                ready = cutter.add(text) if text else ""
                while ready:
                    yield ready
                    ready = cutter.add("")
        rest = cutter.rest()
        if rest:
            yield rest

    def idle_line(self, idle, mode, stream_lines, memories, surprise=50):
        """
        Something new to say when chat is quiet. `idle` is the IdleTalk that
        picks topics. Returns (text, tries); text is "" if every try was a repeat.
        """
        for attempt in range(1, MAX_TRIES + 1):
            # Half the time (with chat history on) a random old conversation.
            moment = self.old_chats.random_moment() if mode == "rag" and random.random() < 0.5 else None
            prompt = idle.make_prompt(bool(moment))
            messages = self.build_messages(prompt, None, mode, stream_lines, memories,
                                           snippets=[moment] if moment else [])
            temperature = min(1.3, 0.75 + surprise / 100 * 0.4 + (attempt - 1) * 0.1)
            text = clean_reply(self.complete(messages, temperature, max_tokens=200))
            if text and not idle.too_similar(text):
                return text, attempt
        return "", MAX_TRIES

    async def make_memories(self, transcript_lines):
        """Ask the model what's worth remembering. Returns up to 3 'Q? A' strings."""
        prompt = MEMORY_PROMPT.format(transcript="\n".join(transcript_lines))
        response = await self.live_client.chat.completions.create(
            model=self.model, messages=[{"role": "user", "content": prompt}], temperature=0.3, max_tokens=300,
            extra_body=EXTRAS,
        )
        text = response.choices[0].message.content or ""
        memories = []
        for match in re.finditer(r"Q:\s*(.+?)\s*A:\s*(.+)", text):
            question, answer = match.group(1).strip(), match.group(2).strip()
            if len(question) > 5 and len(answer) > 2:
                memories.append(f"{question} {answer}")
        return memories[:3]
