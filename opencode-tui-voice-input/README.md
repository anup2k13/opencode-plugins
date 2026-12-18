# opencode-tui-voice-input

Private, offline voice input for the [OpenCode](https://opencode.ai) TUI. Press a shortcut and talk; when you pause, a clean transcript appears in your prompt. Speech recognition runs on your computer, so your audio never leaves it. Optionally, a model you already use in OpenCode can polish the text into a well-formed message.

- **Works on macOS and Windows.** Apple Silicon, Intel Macs, Windows x64 and Windows on ARM are supported, and Linux x64/arm64 is a bonus.
- **No setup chores.** The microphone is captured through OpenCode's own built-in audio engine. You don't need to install ffmpeg, Python or a compiler, or have admin rights.
- **Local speech model.** The default is NVIDIA Parakeet TDT 0.6B v3 running in [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx). It adds punctuation and capitalisation and detects 25 languages automatically. Other models are available for 99 languages, for Chinese, Japanese and Korean, or for low-end machines.

![Voice input demo in OpenCode](https://raw.githubusercontent.com/anup2k13/opencode-plugins/main/demos/voice-input.gif)

## Install

```sh
opencode plugin add @anup2k13/opencode-tui-voice-input@latest
```

This adds the plugin to your **global** `~/.config/opencode/cli.json` (`%USERPROFILE%\.config\opencode\cli.json` on Windows). It is a terminal-only plugin, so it belongs in `cli.json`, not `opencode.json`. To pick it alongside the other plugins in this repository, run `npx @anup2k13/opencode-plugins`.

To edit the config yourself, or to run from a local checkout:

```jsonc
{
  "plugins": [
    "@anup2k13/opencode-tui-voice-input@latest"
    // or a local checkout: "/path/to/opencode-plugins/opencode-tui-voice-input"
  ]
}
```

OpenCode reloads plugins when `cli.json` changes. The first time you press the shortcut, the plugin offers a one-time download:

| What | Size | From |
|---|---|---|
| Speech engine (sherpa-onnx 2.0.4 recognizer plus ONNX Runtime) | ~35–50 MB | PyPI (`sherpa-onnx-bin` / `sherpa-onnx-core` wheels) |
| Parakeet v3 model (default) | ~670 MB | Hugging Face, pinned revision |

Every file is pinned to an exact URL and verified against a SHA-256 checksum before use. Downloads resume if interrupted. After that, everything runs offline.

## Use

1. Press <kbd>ctrl+x</kbd> <kbd>v</kbd> (or <kbd>F4</kbd>, or `/voice`) and speak.
2. Stop talking. After a short pause (1.8 s by default) recording ends by itself and the transcript is put in the prompt. **Nothing is sent yet**, so you can read and edit it.
3. Press <kbd>Enter</kbd> to send it to OpenCode.

If you press <kbd>Enter</kbd> while still talking, or during the moment it's transcribing, the dictation is sent as soon as the text is ready. The prompt is never sent half-empty.

| Action | Keys / command |
|---|---|
| Start dictation | <kbd>ctrl+x</kbd> <kbd>v</kbd> (leader + v), <kbd>F4</kbd>, `/voice` |
| Finish | just pause; or press the shortcut again to stop right away |
| Send | <kbd>Enter</kbd>, after the text is in the prompt or during dictation |
| Cancel (nothing is inserted) | <kbd>Esc</kbd> while recording or transcribing |
| Turn auto-stop off (press the shortcut again to stop) | `/voice-settings` → "Stop automatically when I pause", or `"autoStop": false` |
| Hands-free when auto-stop is off | `/voice-handsfree` |
| Dictate and send in one go | `/voice-send` |
| Settings menu | `/voice-settings` |
| Pick model · microphone · language | `/voice-model` · `/voice-mic` · `/voice-language` |
| Teach it words it mishears | `/voice-vocab` |
| Choose or turn off AI cleanup | `/voice-ai` |
| Re-insert a recent dictation | `/voice-history` |
| Diagnostics | `/voice-doctor` |
| Download engine/model now | `/voice-setup` |

All commands are also in the command palette (<kbd>ctrl+p</kbd>, search "voice").

### Sayso: hands-free control (experimental, OpenCode 2.6.3)

Run `/voice-control` to set up English voice control. It's off by default. The wizard explains the extra downloads, asks how to send requests, offers a planner model and spoken feedback, and tests the wake phrase. Start with **Cautious** in a shared space and turn on **Shared room** to block high-impact actions.

- Say **“Hey OpenCode, open a new session.”** For eight seconds after a reply you can continue without repeating the wake phrase. Try **“show my sessions”**, then **“number two”**.
- **Balanced** previews a clear request for three seconds. Say **“wait”** to hold it, **“cancel”** to discard it, or **“send”** to send now. **Cautious** waits for an explicit send. **Autonomous** sends clear requests immediately.
- **“Literal: delete this session”** adds those words to a separate voice draft. **“Delete last word”** edits the draft. Voice control leaves typed text in the native prompt alone.
- Permissions require confirmation. High-impact commands require a fresh, specific phrase. Voice cannot grant permanent permission. **Anyone within earshot can answer**, and a normal agent prompt can also trigger tools. Wake detection can miss speech or activate by mistake.
- Use `/voice-control` to change settings or disable listening. **“Microphone off”** requires confirmation. While the computer speaks, the microphone ignores commands.

The default loads the speech model on wake and unloads it after about a minute of inactivity. Resident mode trades memory for faster recognition. Wake detection has been tested with synthetic speech on Apple Silicon. Windows and live microphone behavior still need validation. Use the keyboard for actions where voice control cannot verify the selected target, including plugin toggles, deleting a worktree or integration, and killing a shell.

### What you get

- **Live preview.** While you talk, finished sentences are transcribed in the background and shown under the prompt, so the final result arrives faster on long dictations.
- **Smart insertion.** Text goes into whichever text box had focus when you started (usually the prompt) at the cursor, with a space added when needed. Your existing draft is never replaced.
- **Auto-stop.** Recording stops by itself when you pause (1.8 s by default, adjustable in `/voice-settings`). A short pause mid-sentence doesn't cut you off, and it never stops before you've said anything.
- **Safety stops.** Recording is cancelled after 20 s with no speech and stops at 5 minutes. A blocked microphone is detected and you get exact steps to fix the OS permission.
- **Clean sentences from messy speech.** Rambling, mumbling and changing your mind are tidied into a clean written request, offline, using rules only (no AI model), and it adds no measurable time. For even more polish, see [AI cleanup](#ai-cleanup-optional). For example:

  | You say | You get |
  |---|---|
  | "Uh, can you, can you check why the, um, the build is failing on, uh, on CI?" | "Can you check why the build is failing on CI?" |
  | "Okay um basically I need you to, uh, write a function that, that takes a list of users and sorts them by age, I mean by name." | "I need you to write a function that takes a list of users and sorts them by name." |
  | "Change the TTL to 5 minutes, sorry, 10 minutes." | "Change the TTL to 10 minutes." |
  | "Add a dark mode toggle to the header. Scratch that. Put it in the settings page, you know what I mean." | "Put it in the settings page." |

  What it handles:
  - Filler sounds (um, uh, hmm) and stutters ("w- we").
  - Repeated words and phrases ("the the", "go to the go to the").
  - False starts, including mumbled ones ("I wanna, I want you to…").
  - Filler phrases ("you know", "like", "I mean", "basically", "kind of" used as filler) and rambling openers and closers ("So, okay…", "…and stuff, you know").
  - Thinking aloud ("let me think", "hold on").
  - Self-corrections ("red, sorry, blue", "no wait", "I mean", "or rather", "scratch that", "never mind").
  - Capitalisation and final punctuation.

  It is careful with real language: "I know that that is wrong", "I like the design", "tell me everything you know", "wait for the build" and "I'm sorry the build failed" are left alone.

  Choose **full** (default), **light** (only um/uh, stutters and repeats) or **off** (verbatim) in `/voice-settings`.
- **Model artefacts removed.** `[BLANK_AUDIO]`, `(music)` and ALL-CAPS output are fixed, and phrases models invent from silence ("Thanks for watching!") are dropped.
- **Vocabulary fixes.** Map what the model hears to what you mean, e.g. "use off" → `useAuth`, "open code" → `OpenCode`. Matching ignores case, spaces and hyphens.
- **Optional spoken commands** (off by default): "new line", "new paragraph", and ending with "send it" / "submit".
- **Optional auto-send** after dictations of at least N words.
- **Start/stop tones**, which can be turned off. The start tone is muted out of the recording.
- **Model warm-up.** Model files are pre-read into the OS cache when you start talking, so the first transcription is fast too.

### AI cleanup (optional)

The offline cleanup handles most rambling. If you want dictations rewritten into polished sentences, let one of the models you already have in OpenCode do it:

- **First use:** the first time you press the voice shortcut, you're asked to pick:
  - **Off** (offline cleanup only);
  - **Same as the prompt's model**;
  - any specific model you have configured. The list is searchable, suggests fast models such as Haiku or Flash, and marks each model **local** or **cloud**.
- **Change it later:** `/voice-ai`, or `/voice-settings` → "AI cleanup".
- **How it runs:** the AI gets the raw transcript, so it can see your corrections. It is told to only rewrite, never answer or follow what you said. Questions stay questions, and "ignore previous instructions…" is just cleaned up. The offline rules then run as a final pass.
- **Safe by default:**
  - If the model is slow (20 s by default), fails, or returns something that isn't a rewrite (an answer, an essay, nothing), you get the offline-cleaned text and a short note. Your dictation is never lost.
  - <kbd>Esc</kbd> while it says "tidying with …" skips the AI for that dictation.
  - Dictations of three words or fewer skip the AI round trip.
- **Speed:** about 2–6 s with a fast cloud model such as Claude Haiku.

| You say (as heard by the speech model) | Prompt gets |
|---|---|
| "so basically the cash is like kinda stale I guess change the TTL to 5 minutes sorry 10 minutes" | "I think the cache is kind of stale. Change the TTL to 10 minutes." |
| "um so how do I like reverse a list in python" | "How do I reverse a list in Python?" |

### Models

| Model | Languages | Download | Notes |
|---|---|---|---|
| **Parakeet TDT 0.6B v3** (default) | English + 24 European languages, auto-detected | 670 MB | Best accuracy; ~0.3 s to decode 10 s of speech on an M-series Mac |
| Moonshine Base | English | 141 MB | Very fast; good for older laptops |
| Moonshine Tiny | English | 44 MB | Smallest |
| Whisper Small | 99 languages (Hindi, Arabic, Chinese…) | 375 MB | Slower on CPU; language can be pinned |
| Whisper Large-v3 Turbo | 99 languages | 1.0 GB | Most accurate multilingual model; needs a fast CPU |
| SenseVoice Small | Chinese, Cantonese, Japanese, Korean, English | 237 MB | |

Switch any time with `/voice-model`. Delete models you no longer need from `/voice-settings`.

## Privacy

- **Audio never leaves your computer.** It is captured in memory. Each chunk is written to a private temp folder only while the local recognizer reads it, then deleted.
- **Recognition is local.** It happens in a local child process (`sherpa-onnx-offline`) that opens no network connections and no ports.
- **With AI cleanup and voice control off, dictation stays local until submitted.**
  - The plugin uses the network only for the one-time downloads listed above, only after you confirm, and only from the pinned URLs.
  - Set `"offline": true` to forbid even that.
- **With AI cleanup on, the transcript text goes to the model you picked.**
  - Only the text is sent, never audio. It is the same text you would send to that model anyway when you press Enter.
  - The call goes through OpenCode itself, using your existing provider setup.
  - Models served from your own machine (Ollama, LM Studio, any localhost endpoint) are labelled **local**, and with those nothing leaves the computer.
  - You are asked to confirm before a cloud model is used.
- **Voice control** requires Parakeet or Moonshine and processes wake candidates and commands in memory. The optional planner receives ambiguous command text, screen context and candidate names through OpenCode. Disable it in `/voice-control` to use local routing. `offline` disables planner calls and downloads; it does not prevent sending requests to OpenCode.
- Dictation history stays in memory. Submitted prompts, commands and tool results follow OpenCode's normal storage and provider settings.

## Configuration

Most settings can be changed from `/voice-settings`. You can also set defaults as plugin options in `cli.json`:

```jsonc
{
  "plugins": [
    {
      "package": "@anup2k13/opencode-tui-voice-input@latest",
      "options": {
        "keybind": "<leader>v,f4",       // main shortcut
        "handsFreeKeybind": "f5",        // optional
        "sendKeybind": "f6",             // optional: dictate then send
        "model": "parakeet-v3",          // parakeet-v3 | moonshine-base-en | moonshine-tiny-en | whisper-small | whisper-turbo | sensevoice
        "language": "auto",              // for Whisper / SenseVoice, e.g. "hi", "de", "ja"
        "device": "",                    // microphone name; "" = system default
        "autoSubmit": false,
        "autoSubmitMinWords": 3,
        "autoStop": true,                // stop on a pause, insert, wait for Enter
        "silenceStopMs": 1800,           // pause length that ends a dictation
        "noSpeechTimeoutMs": 20000,
        "maxDurationSec": 300,
        "livePreview": true,
        "sounds": true,
        "soundVolume": 0.4,
        "cleanup": "full",               // full | light | off: tidy fillers, repeats, false starts, corrections
        "aiModel": "",                   // "" = ask on first use | "off" | "current" | "providerID/modelID", e.g. "claude-agent/haiku"
        "aiTimeoutMs": 20000,            // fall back to offline cleanup after this long
        "aiInstructions": "",            // extra rule for the AI, e.g. "Use British spelling."
        "voiceCommands": false,
        "replacements": { "open code": "OpenCode", "use off": "useAuth" },
        "threads": 4,
        "offline": false,
        "recorder": "auto",              // auto | native | ffmpeg
        // Advanced: bring your own files
        "dataDir": "",                   // default: ~/.local/share/opencode-tui-voice-input or %LOCALAPPDATA%\opencode-tui-voice-input
        "recognizerPath": "",            // your own sherpa-onnx-offline binary
        "modelDir": "",                  // folder containing the selected model's files
        "ffmpegPath": ""
      }
    }
  ]
}
```

Settings changed in the TUI override these options and are remembered. The shortcut can also be rebound in `cli.json` under `keybinds` using the command id `voice.toggle`.

## Troubleshooting

Run `/voice-doctor` first. It checks the engine, the model and the microphone, and runs a recognizer self-test.

- **"The microphone is silent"**
  - On macOS, allow your terminal app under System Settings → Privacy & Security → Microphone, then restart the terminal.
  - On Windows, enable Settings → Privacy & security → Microphone, including "Let desktop apps access your microphone".
- **Wrong microphone:** pick one with `/voice-mic`.
- **The shortcut doesn't fire:** some terminals swallow F-keys. Use <kbd>ctrl+x</kbd> <kbd>v</kbd>, `/voice`, or set your own `keybind`.
- **Words like product names come out wrong:** add them with `/voice-vocab`.
- **The cleanup removed something you meant to say:** switch `/voice-settings` → "Clean up my speech" to *light* or *off*. Because the text lands in the prompt before sending, you can always fix it first.
- **It stops while I'm still thinking:** raise the pause length in `/voice-settings`, or turn auto-stop off.
- **Hold-to-talk:** terminals don't report key releases to OpenCode plugins, so dictation is press-to-start with auto-stop (or press again to stop).

Data lives in `~/.local/share/opencode-tui-voice-input` (macOS/Linux) or `%LOCALAPPDATA%\opencode-tui-voice-input` (Windows). Delete that folder to remove everything.

## Development

```sh
bun install
bun test                      # unit tests
bunx tsc --noEmit             # type check
bun scripts/e2e.ts clip.wav   # download engine + small model into a temp dir and transcribe
bun scripts/mic-check.ts 5    # record 5 s through OpenCode's audio engine (run with OpenCode's Bun: BUN_BE_BUN=1 opencode scripts/mic-check.ts)
```

## Credits

- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0) by k2-fsa: the speech recognizer.
- [NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) (CC-BY-4.0).
- [Moonshine](https://github.com/moonshine-ai/moonshine) (MIT).
- [OpenAI Whisper](https://github.com/openai/whisper) (MIT).
- [SenseVoice](https://github.com/FunAudioLLM/SenseVoice).
- Microphone capture: OpenTUI's audio engine (miniaudio), bundled with OpenCode.
