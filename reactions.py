"""
reactions.py
============

Decides how she feels about a message, so her face and body match it.

It's used twice per message: once for how she reacts when she reads it, and
once for the mood of her own answer. The AI picks the feeling from the list
below (llama.cpp is told it may only answer with one of these words, so it's
quick). If that fails, simple word spotting is used.

What each feeling looks like is in web/moves.js, under the same names.
"""

import re

import settings as cfg

FEELINGS = {
    "neutral": "plain or factual, nothing emotional",
    "happy": "nice, friendly or good news",
    "laughing": "a joke, a meme or something funny",
    "excited": "hype, celebration, something thrilling",
    "flattered": "a compliment, affection or flirting aimed at the streamer",
    "smug": "bragging, teasing or a playful comeback",
    "sad": "bad news, loss, loneliness or feeling down",
    "angry": "an insult, rudeness or something infuriating",
    "shocked": "something unbelievable or a wild confession",
    "confused": "nonsense, or something that makes no sense",
    "curious": "a question that asks for information or an opinion",
    "scared": "something creepy, threatening or dangerous",
    "disgusted": "something gross, smelly or cringe",
    "bored": "something dull, tired or sleepy",
}

# A shorter version of this was only 0.3 s faster and got a third of new
# messages wrong, so the explanations and examples are worth it.
PROMPT = """Pick the one feeling that best fits a streamer's face {moment}.

Feelings:
{feelings}

Examples:
"my sock has a hole and my toe is freezing haha" = laughing
"you sound so pretty today" = flattered
"i licked the bus window" = disgusted
"i drove my dad's car into the sea" = shocked
"knock knock, who's there, your bad code" = laughing
"what year did it come out?" = curious
"the shop closes at nine" = neutral

Answer with one word from the list."""

GRAMMAR = "root ::= " + " | ".join(f'"{name}"' for name in FEELINGS)

# Backup when the model can't be asked.
WORDS = {
    "laughing": r"\b(l+o+l+|lmf?ao+|rofl|(ha){2,}|funny|joke|💀|😂)\b",
    "flattered": r"\b(love you|ily|cute|pretty|beautiful|marry me|best (ai|streamer))\b",
    "excited": r"(!{2,}|\b(let'?s go+|yay|woo+|hype|won|passed)\b)",
    "sad": r"\b(sad|died|miss|crying?|lonely|sorry|failed|rip)\b",
    "angry": r"\b(hate|shut up|stupid|idiot|worst|annoying|trash|useless)\b",
    "shocked": r"\b(omg|no way|what the|wtf|seriously)\b",
    "scared": r"\b(scary|creepy|ghost|behind you|kill|haunted)\b",
    "disgusted": r"\b(gross|ew+|disgusting|cringe|yuck)\b",
    "bored": r"\b(bored|boring|tired|sleepy|zzz+|meh)\b",
    "happy": r"\b(thanks|thank you|nice|great|good|glad|awesome|happy)\b",
    "curious": r"\?\s*$",
}


# These are so clear that the model doesn't need asking.
OBVIOUS = {
    "laughing": r"\b(l+o+l+|lmf?ao+|rofl|(ha){3,})\b|💀|😂|🤣",
    "flattered": r"\b(i )?(love|luv) (you|u)\b(?! (all|guys))|\bily\b",
}


def from_words(text):
    lower = text.lower()
    for name, pattern in WORDS.items():
        if re.search(pattern, lower):
            return name
    return "neutral"


def build_messages(text, is_reply=False):
    """
    The part that never changes goes first, as its own message: the AI server
    remembers it, so only the chat message is new to it, which is much faster.
    """
    feelings = "\n".join(f"- {name}: {meaning}" for name, meaning in FEELINGS.items())
    text = text[:400]
    if is_reply:
        moment, line = "while saying this line out loud", f'The streamer says: "{text}"'
    else:
        moment, line = "when reading this chat message", f'A viewer says to the streamer: "{text}"'
    return [{"role": "system", "content": PROMPT.format(moment=moment, feelings=feelings)},
            {"role": "user", "content": line}]


def pick(client, model, text, is_reply=False):
    """The feeling (a name from FEELINGS) for a chat message or for her own line."""
    if not is_reply:
        for name, pattern in OBVIOUS.items():
            if re.search(pattern, text.lower()):
                return name
    try:
        response = client.with_options(timeout=20, max_retries=0).chat.completions.create(
            model=model,
            messages=build_messages(text, is_reply),
            temperature=0,
            max_tokens=8,
            extra_body={"grammar": GRAMMAR, "chat_template_kwargs": {"enable_thinking": False}} if cfg.LLAMA_CPP else {},
        )
        answer = (response.choices[0].message.content or "").lower()
        named = [word for word in re.findall(r"[a-z]+", answer) if word in FEELINGS]
        if named:
            return named[0]
    except Exception as error:
        print(f"[reactions] the model couldn't pick a feeling ({error}); using word spotting")
    return from_words(text)
