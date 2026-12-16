# Setup for demos/voice-input.tape (sourced after demos/sandbox.sh).
export DEMO_VOICE_WAV="$REPO/demos/assets/voice.wav"

mkdir -p "$XDG_DATA_HOME/opencode-tui-voice-input"
ln -s "$REAL_HOME/.local/share/opencode-tui-voice-input/runtime" "$XDG_DATA_HOME/opencode-tui-voice-input/runtime"
ln -s "$REAL_HOME/.local/share/opencode-tui-voice-input/models" "$XDG_DATA_HOME/opencode-tui-voice-input/models"

cat > "$XDG_CONFIG_HOME/opencode/cli.json" <<EOF
{
  "\$schema": "https://opencode.ai/v2/cli.json",
  "tabs": { "mode": "off" },
  "plugins": [
    {
      "package": "$REPO/opencode-tui-voice-input",
      "options": {
        "recorder": "ffmpeg",
        "ffmpegPath": "$DEMOS/bin/fake-ffmpeg",
        "aiModel": "off",
        "sounds": false,
        "replacements": { "use auth": "useAuth" }
      }
    }
  ]
}
EOF
clear
