# opencode-tui-voice-input

Private, offline voice input for the [OpenCode](https://opencode.ai) TUI. Press a shortcut, talk, and press it again: the transcript appears in your prompt. Speech recognition runs on your computer, so audio and transcripts never leave it.

- **Works on macOS and Windows.** Apple Silicon, Intel Macs, Windows x64 and Windows on ARM are supported, and Linux x64/arm64 is a bonus.
- **No setup chores.** The microphone is captured through OpenCode's own built-in audio engine. You don't need to install ffmpeg, Python or a compiler, or have admin rights.
- **Local speech model.** The default is NVIDIA Parakeet TDT 0.6B v3 running in [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx). It adds punctuation and capitalisation and detects 25 languages automatically. Other models are available for 99 languages, for Chinese, Japanese and Korean, or for low-end machines.

```
┃ Refactor the useAuth hook so it caches the session token▍
┃ Build · Opus 5.5
● 0:07 ▂▃▅▇▅▃▂▁▁▁ “…caches the session token.”  ctrl+x v insert · enter send · esc cancel
```

## Install

Add the plugin to your **global** `~/.config/opencode/cli.json` (`%USERPROFILE%\.config\opencode\cli.json` on Windows). It is a terminal-only plugin, so it belongs in `cli.json`, not `opencode.json`.

```jsonc
{
  "plugins": [
    // from a local checkout:
    "/path/to/opencode-plugins/opencode-tui-voice-input"
    // or, once published: "opencode-tui-voice-input"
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

| Action | Keys / command |
|---|---|
| Start dictation | <kbd>ctrl+x</kbd> <kbd>v</kbd> (leader + v), <kbd>F4</kbd>, `/voice` |
| Stop and insert into the prompt | the same shortcut again |
| Stop, insert **and send** | <kbd>Enter</kbd> while recording |
| Cancel (nothing is inserted) | <kbd>Esc</kbd> while recording or transcribing |
| Hands-free (stops when you pause) | `/voice-handsfree` |
| Dictate and send in one go | `/voice-send` |
| Settings menu | `/voice-settings` |
| Pick model · microphone · language | `/voice-model` · `/voice-mic` · `/voice-language` |
| Teach it words it mishears | `/voice-vocab` |
| Re-insert a recent dictation | `/voice-history` |
| Diagnostics | `/voice-doctor` |
| Download engine/model now | `/voice-setup` |

All commands are also in the command palette (<kbd>ctrl+p</kbd>, search "voice").

### What you get

- **Live preview.** While you talk, finished sentences are transcribed in the background and shown under the prompt, so the final result arrives faster on long dictations.
- **Smart insertion.** Text goes into whichever text box had focus when you started (usually the prompt) at the cursor, with a space added when needed. Your existing draft is never replaced.
- **Hands-free mode.** Recording stops by itself after a pause (1.8 s by default, adjustable).
- **Safety stops.** Recording is cancelled after 20 s with no speech and stops at 5 minutes. A blocked microphone is detected and you get exact steps to fix the OS permission.
- **Clean output.**
  - Filler words ("um", "uh") are removed.
  - Model artefacts such as `[BLANK_AUDIO]`, `(music)` and ALL-CAPS output are fixed.
  - Phantom phrases that models invent from silence ("Thanks for watching!") are dropped.
- **Vocabulary fixes.** Map what the model hears to what you mean, e.g. "use off" → `useAuth`, "open code" → `OpenCode`. Matching ignores case, spaces and hyphens.
- **Optional spoken commands** (off by default): "new line", "new paragraph", and ending with "send it" / "submit".
- **Optional auto-send** after dictations of at least N words.
- **Start/stop tones**, which can be turned off. The start tone is muted out of the recording.
- **Model warm-up.** Model files are pre-read into the OS cache when you start talking, so the first transcription is fast too.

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

- Audio is captured in memory. Each chunk is written to a private temp folder only while the local recognizer reads it, then deleted.
- Recognition happens in a local child process (`sherpa-onnx-offline`). It opens no network connections and no ports.
- The plugin talks to the network only for the downloads listed above, only after you confirm, and only to the pinned URLs. Set `"offline": true` to forbid even that.
- Transcript history is kept in memory for the current session only. The local log (`voice.log`) records events and errors, never audio or text.

## Configuration

Most settings can be changed from `/voice-settings`. You can also set defaults as plugin options in `cli.json`:

```jsonc
{
  "plugins": [
    {
      "package": "/path/to/opencode-tui-voice-input",
      "options": {
        "keybind": "<leader>v,f4",       // main shortcut
        "handsFreeKeybind": "f5",        // optional
        "sendKeybind": "f6",             // optional: dictate then send
        "model": "parakeet-v3",          // parakeet-v3 | moonshine-base-en | moonshine-tiny-en | whisper-small | whisper-turbo | sensevoice
        "language": "auto",              // for Whisper / SenseVoice, e.g. "hi", "de", "ja"
        "device": "",                    // microphone name; "" = system default
        "autoSubmit": false,
        "autoSubmitMinWords": 3,
        "silenceStopMs": 1800,           // hands-free pause length
        "noSpeechTimeoutMs": 20000,
        "maxDurationSec": 300,
        "livePreview": true,
        "sounds": true,
        "soundVolume": 0.4,
        "removeFillers": true,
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
- **Hold-to-talk:** terminals don't report key releases to OpenCode plugins, so dictation is press-to-start / press-to-stop, or hands-free.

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
