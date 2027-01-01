#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
bind=${1:?Provide the Tailscale IPv4 address}
[[ "$bind" =~ ^100\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
ip -o -4 addr show dev tailscale0 | grep -F " $bind/" >/dev/null
base="$HOME/.local/share/agentsdock-ag"
conf="$HOME/.config/agents-server-instances/agy"
mkdir -p "$base" "$conf" "$HOME/.agentsdock-instances/agy" "$HOME/.local/share/agents-server-instances/agy" "$HOME/.config/systemd/user"
export PATH="$HOME/.local/bin:$PATH"
if [[ "$(pwd -P)" != "$base/server" ]]; then
 mkdir -p "$base/server"
 cp -R . "$base/server/"
 cd "$base/server"
fi
uv sync --frozen --no-dev
if [[ ! -e "$conf/env" ]]; then
 python3 -c 'import secrets;print("AGENTSDOCK_AGENT_TOKEN="+secrets.token_hex(32))' > "$conf/env"
fi
grep -Eq '^AGENTSDOCK_AGENT_TOKEN=[a-f0-9]{64}$' "$conf/env"
cat > "$HOME/.config/systemd/user/agentsdock-ag.service" <<UNIT
[Unit]
Description=AgentsDock AG private instance
After=network-online.target
[Service]
WorkingDirectory=%h/.local/share/agentsdock-ag/server
EnvironmentFile=%h/.config/agents-server-instances/agy/env
Environment=AGENTS_SERVER_INSTANCE=agy
Environment=AGENTSDOCK_AGENT_CWD=%h
Environment=AGENTSDOCK_STATE_DIR=%h/.agentsdock-instances/agy
Environment=AGENTS_SERVER_INSTALL_DIR=%h/.local/share/agents-server-instances/agy
Environment=AGENTS_SERVER_CONFIG_DIR=%h/.config/agents-server-instances/agy
Environment=AGENTSDOCK_AGENT_BIND=$bind
Environment=AGENTSDOCK_AGENT_PORT=7851
Environment=PATH=%h/.local/share/agentsdock-ag/bin:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=%h/.local/share/agentsdock-ag/server/.venv/bin/python agent_server.py serve --bind $bind --port 7851
UMask=0077
Restart=on-failure
RestartSec=10
[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now agentsdock-ag.service
