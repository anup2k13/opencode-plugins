# The installer, run for real against an empty OpenCode config. Record from the repository root:
#   vhs demos/opencode-plugins.tape
Output demos/opencode-plugins.gif
Source demos/settings.tape

Hide
Type "source demos/sandbox.sh && npx -y @anup2k13/opencode-plugins --help >/dev/null && clear"
Enter
Wait /^❯\s*$/
Show

Sleep 500ms
Type "npx @anup2k13/opencode-plugins"
Sleep 400ms
Enter
Wait+Screen /enter install/
Sleep 1.5s
# Everything starts selected; leave Copilot Fusion out.
Down@400ms 3
Sleep 500ms
Space
Sleep 1.2s
Enter
Wait+Screen@120s /plugins? installed\./
Sleep 1.2s
Type "cat ~/.config/opencode/opencode.json ~/.config/opencode/cli.json"
Sleep 300ms
Enter
Wait /^❯\s*$/
Sleep 3s
