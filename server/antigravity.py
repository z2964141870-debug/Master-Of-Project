"""Antigravity CLI integration. All credentials stay with the native CLI."""
from pathlib import Path
import re
import shutil
import subprocess
from gemini_acp_client import GeminiACPClient, GeminiProtocolError, identifier


def environment(source):
    allowed = {"HOME", "PATH", "LANG", "LOGNAME", "SHELL", "USER", "TMPDIR",
               "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR",
               "DBUS_SESSION_BUS_ADDRESS", "SSL_CERT_FILE", "SSL_CERT_DIR",
               "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"}
    env = {k: v for k, v in source.items() if k in allowed or k.startswith("LC_")}
    # Scope a server's opt-in loopback proxy to agy children. Preserve inherited
    # settings if absent or invalid; never modify runner_env or os.environ.
    proxy = source.get("AGENTSDOCK_AGY_HTTPS_PROXY", "")
    match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})", proxy)
    if match and int(match[1]) <= 65535:
        env.update(HTTPS_PROXY=proxy, https_proxy=proxy)
    return env


def executable(env):
    return shutil.which("agy", path=env.get("PATH")) or shutil.which(str(Path.home()/".local/bin/agy"))


def probe(api):
    env = environment(api.runner_env())
    exe = executable(env)
    def diagnostic(status, **kwargs):
        return api.runtime_diagnostic_payload("antigravity", status, installed=bool(exe),
            authenticated=status == "ready", executable=exe, **kwargs)
    if not exe:
        return diagnostic("missing")
    try:
        check = subprocess.run([exe, "login", "--status"], env=env, cwd=Path.home(),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            timeout=api.runtime_probe_timeout(8.0), text=True)
        ready = check.returncode == 0 and re.search(r"(?im)^\s*Signed in\b", check.stdout)
        if ready:
            return diagnostic("ready")
        if re.search(r"(?i)not (signed|logged) in|please (log|sign) in", check.stdout):
            return diagnostic("unauthenticated")
        return diagnostic("error", message="Could not confirm Antigravity login. Recheck on the server.")
    except (OSError, subprocess.SubprocessError):
        return diagnostic("error")


def models(api, exe):
    choices = []
    try:
        out = subprocess.run([exe, "models"], cwd=Path.home(), env=environment(api.runner_env()),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=api.runtime_probe_timeout(12.0), check=True, text=True)
        for line in out.stdout.splitlines()[:300]:
            key, sep, label = line.partition("\t")
            if sep and re.fullmatch(r"[\w.:-]{1,128}", key) and label.strip():
                choices.append(api.runtime_option(key, label.strip()[:160]))
    except (OSError, subprocess.SubprocessError):
        pass
    return choices


class AntigravityACP(GeminiACPClient):
    """ACP loads emit history before the response. Render only new notifications."""
    async def open_native(self, cwd, provider_id, model):
        params = {"cwd": cwd, "mcpServers": []}
        if provider_id:
            if not self.capabilities.get("loadSession"):
                raise GeminiProtocolError("Antigravity CLI cannot resume this chat.")
            # Leave session_id unset during replay. The reader ignores historical
            # notifications and the permission handler declines unbound requests.
            sid = identifier(provider_id, session=True)
            opened = await self.request("session/load", {**params, "sessionId": sid})
            if opened.get("sessionId", sid) != sid:
                raise GeminiProtocolError("Antigravity returned a different session.")
            self.session_id = sid
        else:
            opened = await self.open_session(cwd=cwd)
        modes = opened.get("modes") or {}
        if modes.get("currentModeId") != "default":
            await self.request("session/set_mode", {"sessionId": self.session_id, "modeId": "default"})
        if model and model != "auto":
            catalog = opened.get("models") or {}
            if model not in {m.get("modelId") for m in catalog.get("availableModels", [])}:
                raise GeminiProtocolError("Unknown Antigravity model. Refresh the model list.")
            if model != catalog.get("currentModelId"):
                await self.request("session/set_model", {"sessionId": self.session_id, "modelId": model})
