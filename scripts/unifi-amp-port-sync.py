#!/usr/bin/env python3
"""
Automatically sync required CubeCoders AMP game/query ports into a UniFi OS
router (e.g. UCG Max, UDM Pro/SE, UXG) Port Forwarding / Policy Table.

Uses ONLY Python 3 standard library (no pip packages required).

Configuration via environment variables or /etc/unifi-amp-port-sync.env:
  UNIFI_HOST        Base URL of UniFi OS console (e.g. https://192.168.1.1)
  UNIFI_SITE        UniFi site name (default: default)
  UNIFI_API_KEY     Optional UniFi OS Integration API Key (X-API-KEY header)
  UNIFI_USERNAME    Local UniFi service account username (no MFA/2FA)
  UNIFI_PASSWORD    Local UniFi service account password
  UNIFI_VERIFY_TLS  true/false (default: false for self-signed gateway certs)
  UNIFI_WAN_IFACE   WAN interface name (default: wan)
  TARGET_LAN_IP     AMP host LAN IPv4 address (auto-detected if omitted)
  AMP_USER          Linux user owning AMP instances (default: amp)
  RULE_PREFIX       Prefix for managed rules (default: "AMP: ")
  CLEANUP_STALE     true/false - remove stale managed rules (default: false)

Usage:
  python3 unifi-amp-port-sync.py --dry-run
  python3 unifi-amp-port-sync.py
  python3 unifi-amp-port-sync.py --cleanup
"""
import argparse
import http.cookiejar
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

SKIP_NODE_RE = re.compile(
    r"(webserver|sftp|rcon|admin|management|telnet|metrics|monitor|ssh|http)",
    re.IGNORECASE,
)

PORT_LINE_RE = re.compile(
    r"(?:LISTENING|CLOSED|OPEN|UNKNOWN)\s+(\d+)\s+(TCP|UDP|BOTH|TCP_UDP)\s*\(([^)]+)\)",
    re.IGNORECASE,
)

# Extra companion ports that game servers bind dynamically outside ampinstmgr's port table
EXTRA_GAME_PORTS = {
    # ARK: Survival Ascended (SteamAppId 2399830): companion UDP + Steam/EOS query
    "2399830": [("game_plus_1", "udp"), (27015, "udp")],
    # Conan Exiles (SteamAppId 440900): GamePort + 1 raw UDP + 27015 query UDP
    "440900": [("game_plus_1", "udp"), (27015, "udp")],
    # ARK: Survival Evolved (SteamAppId 346110)
    "346110": [("game_plus_1", "udp"), (27015, "udp")],
}


def load_env_file(path: Path) -> None:
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


def env_bool(name: str, default: bool = False) -> bool:
    v = os.environ.get(name)
    if v is None:
        return default
    return v.strip().lower() in ("1", "true", "yes", "on")


def detect_lan_ip(router_host: str) -> str:
    ip_only = re.sub(r"^https?://", "", router_host).split("/")[0].split(":")[0]
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect((ip_only, 443))
            return s.getsockname()[0]
    except OSError:
        return ""


def parse_kvp(path: Path) -> dict:
    out = {}
    if not path.is_file():
        return out
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip()
    return out


def run_ampinstmgr(amp_user: str, args: list[str]) -> str:
    cmd = ["su", "-l", amp_user, "-c", "ampinstmgr " + " ".join(args)]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    return (res.stdout or "") + "\n" + (res.stderr or "")


def discover_amp_ports(amp_user: str) -> list[dict]:
    """Return list of {instance, friendly, port, proto, reason} required by non-ADS AMP instances."""
    instances_dir = Path(f"/home/{amp_user}/.ampdata/instances")
    if not instances_dir.is_dir():
        print(f"ERROR: AMP instances directory not found: {instances_dir}", file=sys.stderr)
        return []

    desired: dict[tuple[int, str], dict] = {}

    for inst_path in sorted(instances_dir.iterdir()):
        if not inst_path.is_dir():
            continue
        inst_name = inst_path.name
        if inst_name.upper().startswith("ADS"):
            continue
        amp_conf = parse_kvp(inst_path / "AMPConfig.conf")
        if amp_conf.get("AMP.AppModule") == "ADSModule":
            continue
        friendly = amp_conf.get("AMP.FriendlyName") or inst_name
        display_img = amp_conf.get("AMP.DisplayImageSource", "")
        gm_conf = parse_kvp(inst_path / "GenericModule.kvp")
        if not display_img:
            display_img = gm_conf.get("Meta.DisplayImageSource", "")
        m_app = re.search(r"steam:(\d+)", display_img, re.IGNORECASE)
        steam_app_id = m_app.group(1) if m_app else ""

        out = run_ampinstmgr(amp_user, ["ports", inst_name])
        game_port = None
        for line in out.splitlines():
            m = PORT_LINE_RE.search(line)
            if not m:
                continue
            port = int(m.group(1))
            proto_raw = m.group(2).lower()
            node = m.group(3).strip()
            if SKIP_NODE_RE.search(node):
                continue
            proto = "tcp_udp" if proto_raw in ("both", "tcp_udp") else proto_raw
            if "gameport" in node.lower() or "serverport" in node.lower():
                game_port = port
            desired.setdefault(
                (port, proto),
                {
                    "instance": inst_name,
                    "friendly": friendly,
                    "port": port,
                    "proto": proto,
                    "reason": node,
                },
            )

        if steam_app_id in EXTRA_GAME_PORTS:
            for spec_port, proto in EXTRA_GAME_PORTS[steam_app_id]:
                actual_port = (game_port + 1) if (spec_port == "game_plus_1" and game_port) else (
                    spec_port if isinstance(spec_port, int) else None
                )
                if actual_port:
                    desired.setdefault(
                        (actual_port, proto),
                        {
                            "instance": inst_name,
                            "friendly": friendly,
                            "port": actual_port,
                            "proto": proto,
                            "reason": f"companion({steam_app_id})",
                        },
                    )

    # Collapse (port, tcp) + (port, udp) into (port, tcp_udp) for cleaner UniFi rules
    by_port: dict[int, list[dict]] = {}
    for item in desired.values():
        by_port.setdefault(item["port"], []).append(item)

    merged = []
    for port in sorted(by_port):
        group = by_port[port]
        protos = {g["proto"] for g in group}
        proto = "tcp_udp" if ("tcp_udp" in protos or ("tcp" in protos and "udp" in protos)) else next(iter(protos))
        first = group[0]
        merged.append(
            {
                "instance": first["instance"],
                "friendly": first["friendly"],
                "port": port,
                "proto": proto,
                "reason": ", ".join(sorted({g["reason"] for g in group})),
            }
        )
    return merged


def port_spec_contains(spec: str, port: int) -> bool:
    for part in str(spec or "").split(","):
        p = part.strip()
        if not p:
            continue
        if "-" in p:
            bounds = p.split("-", 1)
            if bounds[0].isdigit() and bounds[1].isdigit():
                if int(bounds[0]) <= port <= int(bounds[1]):
                    return True
        elif p.isdigit() and int(p) == port:
            return True
    return False


def proto_covers(existing: str, needed: str) -> bool:
    e = str(existing or "").lower()
    n = str(needed or "").lower()
    if e == "tcp_udp" or e == "both":
        return True
    return e == n


class UniFiClient:
    def __init__(self, base_url: str, site: str, verify_tls: bool, api_key: str = "", username: str = "", password: str = ""):
        self.base_url = base_url.rstrip("/")
        self.site = site or "default"
        self.api_key = api_key.strip()
        self.username = username.strip()
        self.password = password
        self.csrf_token = ""
        self.ctx = ssl.create_default_context() if verify_tls else ssl._create_unverified_context()
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPSHandler(context=self.ctx),
            urllib.request.HTTPCookieProcessor(self.cookies),
        )

    def _req(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict, dict]:
        url = self.base_url + path
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if self.api_key:
            headers["X-API-KEY"] = self.api_key
        if self.csrf_token:
            headers["X-CSRF-Token"] = self.csrf_token
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=20) as resp:
                raw = resp.read().decode("utf-8", errors="ignore")
                hdrs = {k.lower(): v for k, v in resp.headers.items()}
                return resp.status, (json.loads(raw) if raw.strip() else {}), hdrs
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="ignore")
            try:
                parsed = json.loads(raw) if raw.strip() else {}
            except json.JSONDecodeError:
                parsed = {"raw": raw[:300]}
            return e.code, parsed, {}

    def login_if_needed(self) -> None:
        if self.api_key and not (self.username and self.password):
            return
        if not (self.username and self.password):
            raise RuntimeError("Configure UNIFI_API_KEY or UNIFI_USERNAME + UNIFI_PASSWORD in /etc/unifi-amp-port-sync.env")
        status, payload, hdrs = self._req("POST", "/api/auth/login", {"username": self.username, "password": self.password})
        if status >= 400:
            raise RuntimeError(f"UniFi login failed (HTTP {status}): {payload}")
        self.csrf_token = hdrs.get("x-csrf-token") or hdrs.get("x-updated-csrf-token") or ""

    def list_port_forwards(self) -> list[dict]:
        status, payload, _ = self._req("GET", f"/proxy/network/api/s/{self.site}/rest/portforward")
        if status >= 400:
            raise RuntimeError(f"UniFi list portforward failed (HTTP {status}): {payload}")
        return payload.get("data", [])

    def create_port_forward(self, rule: dict) -> dict:
        status, payload, _ = self._req("POST", f"/proxy/network/api/s/{self.site}/rest/portforward", rule)
        if status >= 400:
            raise RuntimeError(f"UniFi create portforward failed (HTTP {status}): {payload}")
        return payload

    def delete_port_forward(self, rule_id: str) -> None:
        status, payload, _ = self._req("DELETE", f"/proxy/network/api/s/{self.site}/rest/portforward/{rule_id}")
        if status >= 400:
            raise RuntimeError(f"UniFi delete portforward failed (HTTP {status}): {payload}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync AMP game ports into UniFi OS Port Forwarding table.")
    parser.add_argument("--env", default="/etc/unifi-amp-port-sync.env", help="Path to env config file")
    parser.add_argument("--dry-run", action="store_true", help="Print changes without modifying the router")
    parser.add_argument("--cleanup", action="store_true", help="Remove stale rules created by this script")
    args = parser.parse_args()

    load_env_file(Path(args.env))

    amp_user = os.environ.get("AMP_USER", "amp")
    unifi_host = os.environ.get("UNIFI_HOST", "").strip()
    unifi_site = os.environ.get("UNIFI_SITE", "default").strip()
    api_key = os.environ.get("UNIFI_API_KEY", "").strip()
    username = os.environ.get("UNIFI_USERNAME", "").strip()
    password = os.environ.get("UNIFI_PASSWORD", "")
    verify_tls = env_bool("UNIFI_VERIFY_TLS", False)
    wan_iface = os.environ.get("UNIFI_WAN_IFACE", "wan").strip()
    rule_prefix = os.environ.get("RULE_PREFIX", "AMP: ")
    cleanup = args.cleanup or env_bool("CLEANUP_STALE", False)
    target_ip = os.environ.get("TARGET_LAN_IP", "").strip() or (detect_lan_ip(unifi_host) if unifi_host else "")

    desired = discover_amp_ports(amp_user)
    print(f"Discovered {len(desired)} public AMP port(s) (target LAN IP: {target_ip or 'unset'}):")
    for d in desired:
        print(f"  - {d['port']}/{d['proto'].upper()}  [{d['friendly']}]  ({d['reason']})")

    if not unifi_host:
        print("UNIFI_HOST is not configured yet. Create /etc/unifi-amp-port-sync.env to enable router sync.")
        return 0 if args.dry_run else 1

    if not target_ip:
        print("ERROR: Could not determine TARGET_LAN_IP. Set it explicitly in /etc/unifi-amp-port-sync.env.", file=sys.stderr)
        return 1

    has_auth = bool(api_key or (username and password))
    if not has_auth:
        if args.dry_run:
            print("DRY RUN: No UniFi credentials configured yet — skipped router query.")
            return 0
        print("ERROR: Set UNIFI_API_KEY or UNIFI_USERNAME + UNIFI_PASSWORD in /etc/unifi-amp-port-sync.env.", file=sys.stderr)
        return 1

    client = UniFiClient(unifi_host, unifi_site, verify_tls, api_key, username, password)
    client.login_if_needed()
    existing = client.list_port_forwards()
    print(f"Found {len(existing)} existing UniFi port-forward rule(s).")

    created = 0
    for d in desired:
        covered = any(
            r.get("enabled", True)
            and str(r.get("fwd", "")) == target_ip
            and port_spec_contains(r.get("dst_port", ""), d["port"])
            and proto_covers(r.get("proto", ""), d["proto"])
            for r in existing
        )
        if covered:
            print(f"  [OK] {d['port']}/{d['proto'].upper()} already forwarded to {target_ip}")
            continue
        rule_name = f"{rule_prefix}{d['friendly']} ({d['port']}/{d['proto'].upper()})"[:64]
        rule = {
            "name": rule_name,
            "enabled": True,
            "proto": d["proto"],
            "dst_port": str(d["port"]),
            "fwd": target_ip,
            "fwd_port": str(d["port"]),
            "pfwd_interface": wan_iface,
            "log": False,
        }
        if args.dry_run:
            print(f"  [DRY-RUN ADD] {rule_name} -> {target_ip}:{d['port']}/{d['proto'].upper()}")
        else:
            client.create_port_forward(rule)
            print(f"  [ADDED] {rule_name} -> {target_ip}:{d['port']}/{d['proto'].upper()}")
            created += 1

    removed = 0
    if cleanup:
        desired_keys = {(str(d["port"]), d["proto"]) for d in desired}
        for r in existing:
            rname = str(r.get("name", ""))
            if not rname.startswith(rule_prefix):
                continue
            dst_port = str(r.get("dst_port", ""))
            proto = str(r.get("proto", "")).lower()
            if str(r.get("fwd", "")) == target_ip and (dst_port, proto) not in desired_keys:
                if args.dry_run:
                    print(f"  [DRY-RUN DELETE] {rname} (id={r.get('_id')})")
                elif r.get("_id"):
                    client.delete_port_forward(r["_id"])
                    print(f"  [DELETED] {rname}")
                    removed += 1

    print(f"Done. Added={created}, Removed={removed}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
