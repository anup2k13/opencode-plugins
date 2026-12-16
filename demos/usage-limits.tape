# Usage limits in OpenCode's docked sidebar, backed by deterministic mock usage & pricing responses.
# Record from the repository root:
#   vhs demos/usage-limits.tape
Output demos/usage-limits.gif
Source demos/settings.tape
Set Width 1280

Hide
Type 'source demos/sandbox.sh acme-app && source "$DEMOS/setup/usage-limits.sh"'
Enter
Wait /^❯\s*$/
Type 'pty-click --wait "Usage limits" 2.2:30:8 4.4:30:19 6.8:30:8 7.5:30:9 -- opencode --standalone -s ses_demo_limits'
Enter
Wait+Screen /Usage limits/
Sleep 1s
Show

Wait+Screen /14% used/
Wait+Screen /36% used/
Wait+Screen /78% used/
Sleep 3.2s

Hide
Ctrl+c
Sleep 300ms
Ctrl+c
