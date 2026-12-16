# Sourced by the tapes, off camera: an empty HOME and OpenCode config, so recordings show no real accounts,
# usage or paths. Usage: source demos/sandbox.sh [project-name]
export DEMOS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export REPO="$(dirname "$DEMOS")"
export REAL_HOME="$HOME"
export HOME="$(mktemp -d "/tmp/opencode-demo.XXXXXX")"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
export XDG_STATE_HOME="$HOME/.local/state" XDG_CACHE_HOME="$HOME/.cache"
export OPENCODE_DISABLE_AUTOUPDATE=1
# Downloads are reused between recordings; nothing personal is kept in them.
export npm_config_cache="${DEMO_NPM_CACHE:-$REAL_HOME/.npm}" BUN_INSTALL_CACHE_DIR="${DEMO_BUN_CACHE:-$REAL_HOME/.bun/install/cache}"
export PATH="$DEMOS/bin:$PATH"
unset OPENROUTER_API_KEY OPENAI_API_KEY ANTHROPIC_API_KEY GEMINI_API_KEY GITHUB_TOKEN GH_TOKEN COPILOT_GITHUB_TOKEN
mkdir -p "$XDG_CONFIG_HOME/opencode" "$HOME/${1:-acme-app}"
cd "$HOME/${1:-acme-app}"
export PS1='\[\e[1;32m\]❯\[\e[0m\] ' PROMPT_COMMAND='' HISTFILE=/dev/null BASH_SILENCE_DEPRECATION_WARNING=1
clear
