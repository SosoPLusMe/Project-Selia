"""
tts.py
======

Turns text into speech with Edge TTS (Microsoft's free online voices, no
account needed). Returns the MP3 bytes plus when each word is spoken, which
the avatar uses for subtitles.
"""

import edge_tts

import settings as cfg

_voices = None                      # the list from Microsoft, fetched once


async def offered_voices():
    """[{"id", "name", "place", "gender"}] for the voice picker. A short list if offline."""
    global _voices
    if _voices is None:
        try:
            found = [v for v in await edge_tts.list_voices() if v["Locale"].split("-")[0] in cfg.VOICE_LANGUAGES]
            _voices = [{
                "id": v["ShortName"],
                "name": v["ShortName"].split("-", 2)[2].replace("MultilingualNeural", " (multilingual)")
                         .replace("ExpressiveNeural", " (expressive)").replace("Neural", ""),
                "place": v.get("LocaleName", v["Locale"]).removeprefix("English (").rstrip(")"),
                "gender": v["Gender"],
            } for v in found]
        except Exception as error:
            print(f"Couldn't get the voice list ({error}); showing a short one")
            return [{"id": f"en-US-{n}Neural", "name": n, "place": "United States", "gender": "Female"}
                    for n in ("Ana", "Ava", "Emma", "Jenny", "Aria", "Michelle")]
    return _voices


async def synthesize(text, voice, rate="+0%", pitch="+0Hz"):
    """
    Returns (mp3_bytes, words), where words is a list of
    [start_seconds, duration_seconds, word]. Raises if Edge TTS fails.
    """
    communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch, boundary="WordBoundary")
    audio = bytearray()
    words = []
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio += chunk["data"]
        elif chunk["type"] == "WordBoundary":
            # Edge reports times in units of 100 nanoseconds.
            words.append([chunk["offset"] / 1e7, chunk["duration"] / 1e7, chunk["text"]])
    if not audio:
        raise RuntimeError("Edge TTS returned no audio")
    return bytes(audio), words


def duration_of(words, text):
    """Roughly how long the clip lasts, for timeouts."""
    if words:
        start, length, _ = words[-1]
        return start + length + 0.5
    return max(1.5, len(text) / 14)
