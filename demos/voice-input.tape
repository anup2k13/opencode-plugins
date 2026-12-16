# Voice input inside real OpenCode TUI, using fake-ffmpeg to feed a spoken WAV in real time.
# Record from the repository root:
#   vhs demos/voice-input.tape
Output demos/voice-input.gif
Source demos/settings.tape

Hide
Type 'source demos/sandbox.sh acme-app && source "$DEMOS/setup/voice-input.sh"'
Enter
Wait /^❯\s*$/
Type "opencode --standalone"
Enter
Wait+Screen /Ask anything/
Sleep 800ms
Show

Sleep 800ms
Ctrl+x
Sleep 150ms
Type "v"
Wait+Screen /stops when you pause/
Wait+Screen /Dictation added/
Sleep 3.5s

Hide
Ctrl+c
Sleep 300ms
Ctrl+c
