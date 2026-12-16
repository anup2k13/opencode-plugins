# Copilot Fusion inside real OpenCode TUI, backed by demos/mocks/mock-copilot.ts.
# Record from the repository root:
#   vhs demos/copilot-fusion.tape
Output demos/copilot-fusion.gif
Source demos/settings.tape

Hide
Type 'source demos/sandbox.sh acme-db && source "$DEMOS/setup/copilot-fusion.sh"'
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
Sleep 600ms
Type "Copilot Fusion"
Sleep 400ms
Enter
Wait+Screen /Select variant/
Sleep 400ms
Down@250ms 3
Sleep 400ms
Enter
Sleep 400ms

Type "Find the root cause of the deadlock in src/db/pool.ts"
Sleep 400ms
Enter
Wait+Screen /Copilot Fusion Max/
Sleep 2.5s

Type "/fusion"
Sleep 400ms
Enter
Sleep 250ms
Enter
Wait+Screen /Total:/
Sleep 3.5s

Hide
Ctrl+c
Sleep 300ms
Ctrl+c
Sleep 300ms
Type "kill $DEMO_MOCK_PID 2>/dev/null || true"
Enter
