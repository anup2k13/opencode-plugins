# Setup for demos/antigravity-login.tape (sourced after demos/sandbox.sh).
mkdir -p src
cat > package.json <<'EOF'
{
  "name": "acme-api",
  "version": "1.0.0",
  "scripts": { "test": "node --test" }
}
EOF

cat > src/auth.ts <<'EOF'
export function isExpired(token: { exp: number }): boolean {
  return token.exp < Date.now()
}
EOF

cat > "$XDG_CONFIG_HOME/opencode/cli.json" <<'EOF'
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "session": { "thinking": "show", "verbosity": "high" },
  "tabs": { "mode": "off" }
}
EOF

cat > opencode.json <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "$REPO/antigravity-login",
      "options": { "binary": "$DEMOS/bin/agy" }
    }
  ],
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" },
    { "action": "edit", "resource": "*", "effect": "ask" }
  ]
}
EOF
clear
