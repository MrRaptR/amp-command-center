#!/usr/bin/env python3
"""
AMP Command Center — Single-Message Discord Status Bot (Zero Dependencies)

Maintains ONE continuously updated embed message in a configured Discord channel
showing every AMP game server instance's Online/Offline status and Players Online,
refreshing every 60 seconds via the Discord REST API v10.

Usage:
  python3 discord-amp-status-bot.py --env /etc/amp-discord-bot.env
  python3 discord-amp-status-bot.py --env /etc/amp-discord-bot.env --once
  python3 discord-amp-status-bot.py --env /etc/amp-discord-bot.env --dry-run
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DISCORD_API_BASE = "https://discord.com/api/v10"
USER_AGENT = "AMPStatusBot/1.0 (+https://github.com/MrRaptR/amp-command-center)"

STATE_LABELS = {
    20: ("Online", "🟢"),
    10: ("Starting", "🟡"),
    30: ("Starting", "🟡"),
    40: ("Stopping", "🟠"),
    50: ("Sleeping", "🟣"),
    70: ("Updating", "🔵"),
    75: ("Updating", "🔵"),
    80: ("Updating", "🔵"),
    0: ("Offline", "🔴"),
}

STOP_REQUESTED = False


def _handle_stop(signum: int, _frame: Any) -> None:
    global STOP_REQUESTED
    STOP_REQUESTED = True
    log(f"Received signal {signum}; shutting down after current cycle.")


def log(msg: str) -> None:
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    print(f"[{ts}] {msg}", flush=True)


def load_env_file(path: str) -> None:
    env_path = Path(path)
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
            v = v[1:-1]
        os.environ.setdefault(k, v)


def http_json(
    method: str,
    url: str,
    payload: Any = None,
    headers: dict[str, str] | None = None,
    timeout: int = 20,
) -> tuple[int, Any]:
    hdrs = {"Accept": "application/json", "User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, (json.loads(raw) if raw.strip() else None)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            body = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            body = {"raw": raw[:300]}
        return exc.code, body


def format_uptime(raw: Any) -> str:
    if not raw:
        return "—"
    if isinstance(raw, (int, float)):
        secs = int(max(0, raw))
    else:
        s = str(raw).strip()
        if not s:
            return "—"
        days = 0
        if "." in s and s.split(".", 1)[0].isdigit() and ":" in s:
            d_part, s = s.split(".", 1)
            days = int(d_part)
        parts = s.split(":")
        if len(parts) == 4 and all(p.split(".")[0].isdigit() for p in parts):
            secs = int(parts[0]) * 86400 + int(parts[1]) * 3600 + int(parts[2]) * 60 + int(float(parts[3]))
        elif len(parts) == 3 and all(p.split(".")[0].isdigit() for p in parts):
            hrs = int(parts[0])
            mins = int(parts[1])
            secs = days * 86400 + hrs * 3600 + mins * 60 + int(float(parts[2]))
        else:
            return s
    days, rem = divmod(secs, 86400)
    hrs, rem = divmod(rem, 3600)
    mins, _ = divmod(rem, 60)
    if days > 0:
        return f"{days}d {hrs}h {mins}m"
    if hrs > 0:
        return f"{hrs}h {mins}m"
    if mins > 0:
        return f"{mins}m"
    return f"{secs}s"


def player_bar(online: int, maximum: int, width: int = 10) -> str:
    if maximum <= 0:
        return ""
    ratio = min(1.0, max(0.0, online / maximum))
    filled = int(round(ratio * width))
    if online > 0 and filled == 0:
        filled = 1
    return "█" * filled + "░" * (width - filled)


class AmpClient:
    def __init__(self, base_url: str, username: str, password: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.username = username
        self.password = password
        self.ads_session: str | None = None

    def _post(self, url: str, payload: dict[str, Any]) -> Any:
        status, data = http_json("POST", url, payload, timeout=15)
        if status >= 400:
            raise RuntimeError(f"AMP HTTP {status} for {url}: {data}")
        if isinstance(data, dict) and data.get("Error"):
            raise RuntimeError(f"AMP error: {data.get('Error')}")
        return data

    def login_ads(self) -> str:
        res = self._post(
            f"{self.base_url}/API/Core/Login",
            {"username": self.username, "password": self.password, "token": "", "rememberMe": True},
        )
        sid = res.get("sessionID") if isinstance(res, dict) else None
        if not res or not res.get("success") or not sid:
            raise RuntimeError(f"AMP ADS login failed: {res}")
        self.ads_session = str(sid)
        return self.ads_session

    def _ads_call(self, endpoint: str, body: dict[str, Any] | None = None) -> Any:
        for attempt in range(2):
            if not self.ads_session:
                self.login_ads()
            payload = dict(body or {})
            payload["SESSIONID"] = self.ads_session
            try:
                res = self._post(f"{self.base_url}/API/{endpoint}", payload)
                if isinstance(res, dict) and str(res.get("Title", "")).lower().startswith("unauthorized"):
                    self.ads_session = None
                    if attempt == 0:
                        continue
                return res
            except Exception as exc:
                self.ads_session = None
                if attempt == 1:
                    raise exc
        raise RuntimeError(f"AMP ADS call failed: {endpoint}")

    def _instance_status(self, instance_id: str) -> dict[str, Any] | None:
        inst_url = f"{self.base_url}/API/ADSModule/Servers/{urllib.parse.quote(instance_id)}"
        login = self._post(
            f"{inst_url}/API/Core/Login",
            {"username": self.username, "password": self.password, "token": "", "rememberMe": True},
        )
        sid = login.get("sessionID") if isinstance(login, dict) else None
        if not login or not login.get("success") or not sid:
            return None
        res = self._post(f"{inst_url}/API/Core/GetStatus", {"SESSIONID": sid})
        return res if isinstance(res, dict) else None

    def fetch_instances(self) -> list[dict[str, Any]]:
        raw = self._ads_call("ADSModule/GetInstances", {})
        targets = raw if isinstance(raw, list) else (raw.get("result") if isinstance(raw, dict) else [])
        if not isinstance(targets, list):
            targets = []

        instances: list[dict[str, Any]] = []
        for target in targets:
            avail = target.get("AvailableInstances") if isinstance(target, dict) else None
            if not isinstance(avail, list):
                continue
            for inst in avail:
                if not isinstance(inst, dict):
                    continue
                module = str(inst.get("Module") or "")
                if module.upper() == "ADS":
                    continue
                inst_id = str(inst.get("InstanceID") or inst.get("InstanceName") or "")
                name = str(inst.get("FriendlyName") or inst.get("InstanceName") or inst_id)
                display_module = str(inst.get("ModuleDisplayName") or module or "Game Server")
                running = bool(inst.get("Running"))
                app_state = inst.get("AppState")
                metrics = inst.get("Metrics") if isinstance(inst.get("Metrics"), dict) else {}
                uptime_raw = inst.get("Uptime")

                if running and inst_id:
                    try:
                        live = self._instance_status(inst_id)
                        if isinstance(live, dict):
                            if "State" in live:
                                app_state = live["State"]
                            if isinstance(live.get("Metrics"), dict):
                                metrics = live["Metrics"]
                            if live.get("Uptime"):
                                uptime_raw = live["Uptime"]
                    except Exception as exc:
                        log(f"Warning: could not fetch live status for {name}: {exc}")

                state_code = int(app_state) if app_state is not None and str(app_state).lstrip("-").isdigit() else None
                if state_code in STATE_LABELS:
                    status_label, emoji = STATE_LABELS[state_code]
                elif running:
                    status_label, emoji = ("Online", "🟢")
                else:
                    status_label, emoji = ("Offline", "🔴")

                active_metric = metrics.get("Active Users") or metrics.get("Players") or {}
                players_online = int(float(active_metric.get("RawValue", 0) or 0)) if isinstance(active_metric, dict) else 0
                players_max = int(float(active_metric.get("MaxValue", 0) or 0)) if isinstance(active_metric, dict) else 0

                if status_label != "Online":
                    players_online = 0

                uptime_str = format_uptime(uptime_raw) if status_label in ("Online", "Starting", "Updating") else "Offline"

                instances.append(
                    {
                        "id": inst_id,
                        "name": name,
                        "module": display_module,
                        "status": status_label,
                        "emoji": emoji,
                        "players_online": max(0, players_online),
                        "players_max": max(0, players_max),
                        "uptime": uptime_str,
                    }
                )

        instances.sort(key=lambda x: (0 if x["status"] == "Online" else 1, x["name"].lower()))
        return instances


class DiscordStatusClient:
    def __init__(self, token: str, channel_id: str, state_file: str, cleanup_duplicates: bool = True) -> None:
        self.token = token
        self.channel_id = channel_id
        self.state_file = Path(state_file)
        self.cleanup_duplicates = cleanup_duplicates
        self.bot_user_id: str | None = None
        self.message_id: str | None = self._load_message_id()

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bot {self.token}"}

    def _request(self, method: str, path: str, payload: Any = None) -> tuple[int, Any]:
        url = f"{DISCORD_API_BASE}{path}"
        for _ in range(3):
            status, data = http_json(method, url, payload, headers=self._headers(), timeout=20)
            if status == 429:
                retry_after = float((data or {}).get("retry_after", 2.0))
                log(f"Discord rate limit hit; sleeping {retry_after:.1f}s.")
                time.sleep(min(max(retry_after, 1.0), 30.0))
                continue
            return status, data
        return status, data

    def _load_message_id(self) -> str | None:
        if not self.state_file.is_file():
            return None
        try:
            data = json.loads(self.state_file.read_text(encoding="utf-8"))
            if str(data.get("channel_id") or "") == self.channel_id and data.get("message_id"):
                return str(data["message_id"])
        except Exception:
            pass
        return None

    def _save_message_id(self, message_id: str) -> None:
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(
            json.dumps({"channel_id": self.channel_id, "message_id": message_id}, indent=2),
            encoding="utf-8",
        )
        self.message_id = message_id

    def _ensure_bot_user_id(self) -> str:
        if self.bot_user_id:
            return self.bot_user_id
        status, data = self._request("GET", "/users/@me")
        if status != 200 or not isinstance(data, dict) or not data.get("id"):
            raise RuntimeError(f"Discord auth failed (HTTP {status}): {data}")
        self.bot_user_id = str(data["id"])
        return self.bot_user_id

    def _find_existing_message(self) -> str | None:
        bot_id = self._ensure_bot_user_id()
        status, messages = self._request("GET", f"/channels/{self.channel_id}/messages?limit=50")
        if status != 200 or not isinstance(messages, list):
            log(f"Warning: could not list channel messages (HTTP {status}): {messages}")
            return None
        owned = [str(m["id"]) for m in messages if isinstance(m, dict) and str((m.get("author") or {}).get("id") or "") == bot_id]
        if not owned:
            return None
        keep_id = owned[0]
        if self.cleanup_duplicates and len(owned) > 1:
            for dup_id in owned[1:]:
                del_status, _ = self._request("DELETE", f"/channels/{self.channel_id}/messages/{dup_id}")
                if del_status in (200, 204):
                    log(f"Removed duplicate status message {dup_id}.")
        self._save_message_id(keep_id)
        return keep_id

    def upsert_embed(self, embed: dict[str, Any]) -> str:
        body = {"embeds": [embed], "allowed_mentions": {"parse": []}}
        if not self.message_id:
            self._find_existing_message()

        if self.message_id:
            status, data = self._request("PATCH", f"/channels/{self.channel_id}/messages/{self.message_id}", body)
            if status == 200:
                return f"updated:{self.message_id}"
            if status == 404:
                log(f"Previous message {self.message_id} was deleted; creating a new single status box.")
                self.message_id = None
            else:
                raise RuntimeError(f"Discord edit failed (HTTP {status}): {data}")

        status, data = self._request("POST", f"/channels/{self.channel_id}/messages", body)
        if status not in (200, 201) or not isinstance(data, dict) or not data.get("id"):
            raise RuntimeError(f"Discord post failed (HTTP {status}): {data}")
        msg_id = str(data["id"])
        self._save_message_id(msg_id)
        return f"created:{msg_id}"


def build_status_embed(instances: list[dict[str, Any]], title: str) -> dict[str, Any]:
    now_unix = int(time.time())
    total = len(instances)
    online = sum(1 for i in instances if i["status"] == "Online")
    active = sum(1 for i in instances if i["status"] in ("Online", "Starting", "Updating", "Sleeping"))
    total_players = sum(i["players_online"] for i in instances)
    total_slots = sum(i["players_max"] for i in instances if i["status"] == "Online")

    if total == 0:
        color = 0x64748B  # slate
        headline = "⚪  No Game Instances Detected"
    elif online == total:
        color = 0x22C55E  # green
        headline = "🟢  All Servers Online"
    elif active > 0:
        color = 0xF59E0B  # amber
        headline = "🟡  Some Servers Offline / Starting"
    else:
        color = 0xEF4444  # red
        headline = "🔴  All Servers Offline"

    player_summary = f"`{total_players} / {total_slots}`" if total_slots > 0 else f"`{total_players}`"
    divider = "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    description = (
        f"## {headline}\n\n"
        f"**Servers Online:**  `{online} / {total}`\n"
        f"**Players Online:**  {player_summary}\n"
        f"**Last Updated:**  <t:{now_unix}:R>  •  <t:{now_unix}:T>\n"
        f"{divider}"
    )

    fields: list[dict[str, Any]] = []
    if not instances:
        fields.append(
            {
                "name": "No Instances Found",
                "value": ">>> AMP did not report any game server instances yet.",
                "inline": False,
            }
        )
    else:
        for idx, inst in enumerate(instances[:25]):
            max_p = inst["players_max"]
            cur_p = inst["players_online"]
            if max_p > 0:
                bar = player_bar(cur_p, max_p, width=12)
                players_line = f"`{cur_p} / {max_p}`   `{bar}`"
            else:
                players_line = f"`{cur_p}`"

            game_label = str(inst.get("module") or "Game Server").strip()
            uptime_label = str(inst.get("uptime") or ("Offline" if inst["status"] != "Online" else "—"))
            lines = [
                f"**Status:**   {inst['emoji']} **{inst['status'].upper()}**",
                f"**Game:**     {game_label}",
                f"**Players:**  {players_line}",
                f"**Uptime:**   `{uptime_label}`",
            ]
            # Visual breathing room between cards
            if idx < min(len(instances), 25) - 1:
                lines.append("\u200b")

            fields.append(
                {
                    "name": f"{inst['emoji']}  **{inst['name']}**",
                    "value": ">>> " + "\n".join(lines),
                    "inline": False,
                }
            )

    return {
        "author": {"name": "AMP COMMAND CENTER  •  LIVE STATUS"},
        "title": f"🖥️  {title}",
        "description": description,
        "color": color,
        "fields": fields,
        "footer": {"text": "Auto-updates every 60 seconds  •  Single live dashboard message"},
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Single-message Discord status bot for CubeCoders AMP")
    parser.add_argument("--env", default="/etc/amp-discord-bot.env", help="Path to environment file")
    parser.add_argument("--once", action="store_true", help="Run a single update and exit")
    parser.add_argument("--dry-run", action="store_true", help="Fetch AMP status and print embed JSON without posting to Discord")
    args = parser.parse_args()

    load_env_file(args.env)

    amp_url = os.environ.get("AMP_ADS_URL", "http://127.0.0.1:8080")
    amp_user = os.environ.get("AMP_USERNAME", "")
    amp_pass = os.environ.get("AMP_PASSWORD", "")
    bot_token = os.environ.get("DISCORD_BOT_TOKEN", "")
    channel_id = os.environ.get("DISCORD_CHANNEL_ID", "")
    state_file = os.environ.get("STATE_FILE", "/var/lib/amp-discord-bot/state.json")
    embed_title = os.environ.get("EMBED_TITLE", "Game Server Status")
    interval = max(15, int(os.environ.get("UPDATE_INTERVAL_SECONDS", "60")))
    cleanup_dups = os.environ.get("CLEANUP_DUPLICATES", "true").lower() in ("1", "true", "yes", "on")

    if not amp_user or not amp_pass:
        log("ERROR: AMP_USERNAME and AMP_PASSWORD must be configured in " + args.env)
        return 1

    if not args.dry_run and (not bot_token or not channel_id):
        log("ERROR: DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID must be configured in " + args.env)
        return 1

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    amp = AmpClient(amp_url, amp_user, amp_pass)
    discord = None if args.dry_run else DiscordStatusClient(bot_token, channel_id, state_file, cleanup_dups)

    log(f"Starting AMP Discord status bot (interval={interval}s, dry_run={args.dry_run}).")
    while not STOP_REQUESTED:
        cycle_start = time.monotonic()
        try:
            instances = amp.fetch_instances()
            embed = build_status_embed(instances, embed_title)
            if args.dry_run:
                print(json.dumps({"embeds": [embed]}, indent=2))
                return 0
            assert discord is not None
            result = discord.upsert_embed(embed)
            online = sum(1 for i in instances if i["status"] == "Online")
            players = sum(i["players_online"] for i in instances)
            log(f"Status {result}: {online}/{len(instances)} online, {players} players.")
        except Exception as exc:
            log(f"Cycle error: {exc}")
            if args.once or args.dry_run:
                return 1

        if args.once:
            return 0

        elapsed = time.monotonic() - cycle_start
        sleep_for = max(1.0, interval - elapsed)
        deadline = time.monotonic() + sleep_for
        while not STOP_REQUESTED and time.monotonic() < deadline:
            time.sleep(min(1.0, deadline - time.monotonic()))

    log("Bot stopped cleanly.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
