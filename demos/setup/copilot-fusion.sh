# Setup for demos/copilot-fusion.tape (sourced after demos/sandbox.sh).
mkdir -p src/db
cat > src/db/pool.ts <<'EOF'
export async function acquire(pool: { lock: Promise<void>; idle: unknown[] }) {
  await pool.lock
  return pool.idle.pop()
}
EOF

cat > "$XDG_CONFIG_HOME/opencode/cli.json" <<'EOF'
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "session": { "thinking": "show", "verbosity": "high" },
  "tabs": { "mode": "off" }
}
EOF

BUN_BE_BUN=1 opencode "$REPO/demos/mocks/mock-copilot.ts" 0 "$HOME/mock.log" "$HOME/mock.port" >"$HOME/mock.out" 2>&1 &
export DEMO_MOCK_PID=$!
for _ in $(seq 1 40); do
  [ -s "$HOME/mock.port" ] && break
  sleep 0.1
done
PORT="$(cat "$HOME/mock.port")"

cat > opencode.json <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "$REPO/opencode-copilot-fusion",
      "options": {
        "baseURL": "http://127.0.0.1:$PORT",
        "token": "test-token",
        "plan": "pro_plus",
        "endpoint": "chat",
        "anchors": ["gpt-6.2-sol#high", "claude-opus-5.5#high"]
      }
    }
  ]
}
EOF
clear
