# Antigravity login inside real OpenCode TUI, backed by demos/bin/agy (real ACP over stdio).
# Record from the repository root:
#   vhs demos/antigravity-login.tape
Output demos/antigravity-login.gif
Source demos/settings.tape

Hide
Type 'source demos/sandbox.sh acme-api && source "$DEMOS/setup/antigravity-login.sh"'
Enter
Wait /^❯\s*$/
Type "opencode --standalone"
Enter
Wait+Screen /Ask anything/
Sleep 800ms
Show

Sleep 600ms
Type "/models"
Sleep 400ms
Enter
Wait+Screen /Search models/
Sleep 800ms
Type "Gemini 3 Pro (High)"
Sleep 500ms
Enter
Wait+Screen /Select variant/
Sleep 400ms
Enter
Sleep 400ms

Type "Check src/auth.ts for token expiry bugs and run the tests"
Sleep 400ms
Enter
Wait+Screen /Allow once/
Sleep 1.2s
Enter
Wait+Screen /Existing tests/
Sleep 3.5s

Hide
Ctrl+c
Sleep 300ms
Ctrl+c
