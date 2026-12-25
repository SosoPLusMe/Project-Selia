# Project Selia

An AI for your stream: a 3D avatar in OBS that reads your Discord chat, answers out loud, and moves
and reacts while it talks. Bring your own AI model, avatar and personality. Everything except the
voice runs on your own computer, and nothing in it costs money.

- **Any AI**: llama.cpp, Ollama, LM Studio, or any service that speaks the OpenAI API
- **Any VRM avatar**, with a transparent background, lip sync, subtitles and 50 built-in moves
- **14 feelings**: the AI picks one for every message, and it sets the face, the move and the tone of voice
- **A voice you can shape**: 40+ English voices (and other languages), with autotune, synth, harmony,
  echo and more, saved as presets
- **Memory** between streams, and optionally your old Discord and WhatsApp chats to look things up in
- **Talks by itself** when chat goes quiet, without repeating itself
- **Fast**: every sentence is spoken as soon as it's written, while the next answer is being prepared
- **A control page** to run it all live

"Selia" is just the default name. In the code, "she" means whoever you put on stream.

## What you need

- Windows, macOS or Linux, and [Python](https://www.python.org/downloads/) 3.10 or newer (made and tested on Windows with 3.14)
- An AI model. An 8 GB graphics card runs a 4B to 8B model next to OBS
- An avatar: a `.vrm` file exported as VRM 1.0. [VRoid Studio](https://vroid.com/en/studio) makes one for free
- A Discord bot, to read chat
- An internet connection, for the voice

## Setting up

1. **Download** this repository (Code > Download ZIP, or `git clone`) and run `setup.bat`.
2. **Avatar**: put your `.vrm` file in the `avatars` folder.
3. **AI**: start one of these.

   | AI server | What to do |
   |---|---|
   | llama.cpp | Install it with `winget install llama.cpp`, then run `start-model.bat`. Change the model inside that file |
   | Ollama | In `my_settings.py`: `LLM_URL = "http://localhost:11434/v1"` and `LLAMA_CPP = False` |
   | LM Studio | Start its server. In `my_settings.py`: `LLM_URL = "http://localhost:1234/v1"` and `LLAMA_CPP = False` |
   | Online service | Its address as `LLM_URL`, `LLAMA_CPP = False`, a model name as `LLM_MODEL`, and the key in `.env` as `LLM_API_KEY` |

4. **Start it**: run `run.bat`. The first start makes `my_settings.py`, `persona.txt`,
   `filter_words.txt` and `.env` for you.
5. **Discord**:
   1. Make a bot at the [Discord developer portal](https://discord.com/developers/applications). Under **Bot**, turn on
      **Message Content Intent** and copy the token into `.env`.
   2. Under **OAuth2**, make an invite link with the `bot` scope and the "View Channels" permission, and
      invite it to your server.
   3. In Discord, turn on Developer Mode (Settings > Advanced), right-click the channel, choose **Copy Channel ID**, and
      put it in `my_settings.py`: `CHANNEL_IDS = [123456789012345678]`.
6. **Restart** `run.bat` and open the control page: http://localhost:8090/control. It tells you if something is still missing.

On macOS and Linux, use this in place of the `.bat` files:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python server.py
```

You can try everything without Discord or OBS: open http://localhost:8090 in a browser tab, click it once
for sound, and send a test message on the control page's **Chat** tab.

## OBS

Sources > + > Browser:

| Setting | Value |
|---|---|
| URL | `http://localhost:8090` |
| Width / Height | for example `1080` x `1080`, then resize and crop it in the scene |
| Control audio via OBS | **on**, so the voice goes into the stream |
| Shutdown source when not visible | off |
| Refresh browser when scene becomes active | off |
| Custom CSS | leave as it is |

With "Control audio via OBS" on, you won't hear the voice yourself until you turn on monitoring: Audio Mixer
> ⋮ > Advanced Audio Properties > the browser source > "Monitor and Output".

Add options to the URL like this: `http://localhost:8090/?framing=bust&question=0`
- `framing=bust` (head and shoulders), `half` (waist up, the default) or `full`
- `subs=0`: no subtitles
- `question=0`: don't show the message that's being answered

Messages are only answered while the avatar page is open somewhere.

## The control page

http://localhost:8090/control. Red means the stream hears it, blue means only you do. The string of lights
shows how loud it is. **Hide** takes the avatar off the stream while the voice goes on, **Skip** cuts off the
current line, and **Pause** stops answering chat. The handle on the edge of the avatar's panel slides it away,
only on this page.

- **Voice**: click a voice to try it, change it, **Save** it, and **Use on stream** when you like it
- **Chat**: messages, the feeling each one caused, and the answers. You can send test messages
- **Moves**: every feeling and move as a button
- **Memory**: see, add and delete what it remembers
- **Settings**: old chats on or off, reading messages out, idle talk, the look of the page

## Making it yours

| File | What it's for |
|---|---|
| `persona.txt` | who they are and how they talk. The most important one |
| `my_settings.py` | your settings. Copy any line from `settings.py` into it |
| `filter_words.txt` | the never-say list: patterns that are never spoken, in chat messages or answers |
| `idle_talk.py` | what to talk about when chat is quiet |
| `web/moves.js` | the moves, poses and faces. You can also drop `.vrma` files into `animations` |
| `chat_history/` | your old chats, if you want them looked up |

Faces look best on VRoid avatars. Others use the avatar's own VRM expressions.

**Better memory search**: by default, memories and old chats are found by the words they share with the
question. To find them by meaning, install a small extra model (roughly 1.5 GB):

```powershell
.venv\Scripts\python.exe -m pip install -r requirements-search.txt
```

## If it's slow

- The model probably doesn't fit on your graphics card. Try a smaller one or a smaller size of it (Q4 or IQ3), start
  it before OBS, and close games.
- On the Chat tab, **Show technical messages** shows how long each answer took.
- Turn off **Read each message out first** to get to the answer sooner.

## Privacy and safety

- Every line that gets spoken is sent to Microsoft, whose free Edge "Read aloud" voices do the talking (through
  [edge-tts](https://github.com/rany2/edge-tts), without an account). That service is unofficial and could change or stop.
- With a local model, everything else stays on your computer. An online AI service gets the chat, the memories
  and any old chat it looks up.
- `.env`, your settings, your chats, your avatar and the `data` folder are ignored by git, so they don't end up on GitHub by accident.
- The control page only works from your own computer and has no password. Don't open it to the internet.
- An AI can say anything. Fill in `filter_words.txt` and keep an eye on it while you're live.

## How it works

`server.py` puts Discord messages in a queue and answers the newest first. For each one it asks the AI for a
feeling (`reactions.py`) and an answer (`brain.py`), checks the message and the answer against the filter, turns the answer into speech
sentence by sentence (`tts.py`), and sends it to the avatar page (`web/avatar.js`), which plays it with the voice
effects and moves the avatar (`web/motion.js`, `web/moves.js`). Every ten answers, the AI writes down what's worth
remembering (`memory.py`).

Inspired by Neuro-sama and [kimjammer/Neuro](https://github.com/kimjammer/Neuro). The memory follows the
[Generative Agents](https://arxiv.org/abs/2304.03442) paper.

## License

[MIT](LICENSE). The libraries in `web/vendor` have their own MIT licenses.
