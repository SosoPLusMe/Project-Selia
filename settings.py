"""
settings.py
===========

Every setting and its starting value. Don't edit this file: put the ones you
want to change in my_settings.py (made for you the first time you start), so
updates never overwrite them and they never end up on GitHub.

Things you change on the control page (http://localhost:8090/control) are kept
in the data folder and win over both files.
"""

from pathlib import Path

HERE = Path(__file__).parent
DATA_DIR = HERE / "data"              # everything the server saves by itself

# ---------------------------------------------------------------------------
# Who's on stream
# ---------------------------------------------------------------------------
NAME = "Selia"                        # shown on the control page and told to the AI
NAME_FOR_MODEL = None                 # only if your model was trained under another name, e.g. "MyBot-7B"
PERSONA_FILE = HERE / "persona.txt"   # who they are and how they talk
AVATAR = None                         # a .vrm file in avatars/; None = the first one found

# ---------------------------------------------------------------------------
# Discord. The bot token goes in .env (DISCORD_BOT_TOKEN=...), never in here.
# ---------------------------------------------------------------------------
DISCORD_ENABLED = True
CHANNEL_IDS = []                      # channels to answer, e.g. [123456789012345678]
MAX_MESSAGE_CHARS = 300               # longer messages are ignored

# ---------------------------------------------------------------------------
# The AI: any server that speaks the OpenAI API (llama.cpp, Ollama, LM Studio,
# or an online service, whose key goes in .env as LLM_API_KEY=...)
# ---------------------------------------------------------------------------
LLM_URL = "http://localhost:8080/v1"  # llama.cpp. Ollama: port 11434, LM Studio: port 1234
LLM_MODEL = None                      # None = the first model the server offers
LLM_TEMPERATURE = 0.6
LLM_MAX_TOKENS = 400                  # a long story still fits
LLAMA_CPP = True                      # False if your server isn't llama.cpp: leaves out options only it knows

READ_MESSAGE_ALOUD = True             # read each message out before answering it
READ_ALOUD_AS = "{name} says: {text}"

QUEUE_SIZE = 5                        # chat messages waiting; when it's full the oldest is dropped
MAX_MESSAGE_AGE = 180                 # seconds; older unanswered messages are dropped
SHORT_TERM_LINES = 12                 # recent chat lines (and answers) in every prompt

# Talking when chat goes quiet.
IDLE_TALK = True
PATIENCE = 90                         # seconds of silence first (roughly; it varies)
MAX_IDLE_IN_A_ROW = 3                 # then it waits for chat again
SURPRISE = 50                         # 0-100: how unpredictable the timing and wording are

# ---------------------------------------------------------------------------
# Memory and chat history
# ---------------------------------------------------------------------------
MEMORY_ENABLED = True
MEMORY_EVERY = 10                     # answers between "what should I remember?" passes
MEMORY_RECALL = 5                     # memories put in each prompt

MODE = "rag"                          # "rag" = look things up in chat_history/ first, "raw" = just the AI
HISTORY_DIR = HERE / "chat_history"   # your exported chats, if you want that
HISTORY_MATCHES = 8                   # old messages found per question
HISTORY_NEIGHBOURS = 2                # and this many around each one
HISTORY_DAY_FIRST = True              # WhatsApp dates: True = 25/12/2026, False = 12/25/2026

# Finds memories and old messages by meaning. Needs requirements-search.txt;
# without it, they're found by the words they share, which works less well.
EMBEDDING_MODEL = "Qwen/Qwen3-Embedding-0.6B"
EMBEDDINGS_ON_GPU = False             # True is faster, but takes about 1 GB from the AI and OBS

# ---------------------------------------------------------------------------
# Voice (Edge TTS: free, no account)
# ---------------------------------------------------------------------------
VOICE = "en-US-AnaNeural"             # where it starts; pick others on the control page
VOICE_PITCH = "+2Hz"
VOICE_RATE = "+8%"
VOICE_LANGUAGES = ["en"]              # voices to offer, e.g. ["en", "ja"]

# ---------------------------------------------------------------------------
# Never-say list: anything matching filter_words.txt is never spoken.
# ---------------------------------------------------------------------------
FILTER_FILE = HERE / "filter_words.txt"
FILTERED_REPLY = "Filtered."

# ---------------------------------------------------------------------------
# Web server
# ---------------------------------------------------------------------------
PORT = 8090                           # avatar: http://localhost:8090   control page: /control
HOST = "127.0.0.1"                    # only this computer. "0.0.0.0" = your whole network, which has no password!

try:
    from my_settings import *         # noqa: F403  your own values win
except ModuleNotFoundError as error:
    if error.name != "my_settings":
        raise
