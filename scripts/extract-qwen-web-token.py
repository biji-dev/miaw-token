#!/usr/bin/env python3
"""Extract a chat.qwen.ai session token (JWT) from local browser storage.

Scans the Local Storage LevelDB files of common Chromium browsers for the
`token` value of https://chat.qwen.ai, checks each candidate's expiry, and
optionally validates it against the live `/api/v1/auths/` endpoint before
writing an env file for the qwen-web provider (`QWEN_WEB_TOKEN=...`,
mode 0600).

Usage:
  python3 scripts/extract-qwen-web-token.py                 # list candidates (masked)
  python3 scripts/extract-qwen-web-token.py --check         # also validate live
  python3 scripts/extract-qwen-web-token.py --check --write .qwen-web-token.env

No dependencies beyond Python 3. The token is never printed in full.
"""

import argparse
import base64
import glob
import json
import os
import re
import sys

ORIGIN = "chat.qwen.ai"
# HS256 JWT: header literal + base64url payload + signature
JWT_RE = re.compile(rb"eyJhbGciOiJIUzI1NiIs[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
AUTHS_URL = "https://chat.qwen.ai/api/v1/auths/"


def chromium_roots():
    home = os.path.expanduser("~")
    app_support = os.path.join(home, "Library", "Application Support")
    candidates = [
        os.path.join(app_support, "Google", "Chrome"),
        os.path.join(app_support, "Google", "Chrome Canary"),
        os.path.join(app_support, "Microsoft", "Edge"),
        os.path.join(app_support, "BraveSoftware", "Brave-Browser"),
        os.path.join(app_support, "Chromium"),
        os.path.join(app_support, "Arc"),
        os.path.join(home, ".config", "google-chrome"),
        os.path.join(home, ".config", "chromium"),
        os.path.join(home, "AppData", "Local", "Google", "Chrome", "User Data"),
        os.path.join(home, "AppData", "Local", "Microsoft", "Edge", "User Data"),
    ]
    return [c for c in candidates if os.path.isdir(c)]


def jwt_payload(jwt: str) -> dict:
    part = jwt.split(".")[1]
    part += "=" * (-len(part) % 4)
    return json.loads(base64.urlsafe_b64decode(part))


def mask_email(email: str) -> str:
    if "@" not in email:
        return email
    name, _, domain = email.partition("@")
    return f"{name[:1]}***@{domain}" if name else email


def find_candidates():
    """Yield {jwt, id, exp, path} from every leveldb file mentioning the origin."""
    seen = {}
    for root in chromium_roots():
        for db in glob.glob(os.path.join(root, "**", "Local Storage", "leveldb"), recursive=True):
            newest_mtime = 0
            blob = b""
            for fn in glob.glob(os.path.join(db, "*.ldb")) + glob.glob(os.path.join(db, "*.log")):
                try:
                    data = open(fn, "rb").read()
                    newest_mtime = max(newest_mtime, os.path.getmtime(fn))
                except OSError:
                    continue
                if ORIGIN.encode() in data:
                    blob += data
            if not blob:
                continue
            for match in JWT_RE.findall(blob):
                jwt = match.decode()
                if jwt in seen:
                    seen[jwt]["mtime"] = max(seen[jwt]["mtime"], newest_mtime)
                    continue
                try:
                    payload = jwt_payload(jwt)
                except Exception:
                    continue
                if "id" not in payload:
                    continue
                seen[jwt] = {
                    "jwt": jwt,
                    "id": payload.get("id"),
                    "exp": payload.get("exp", 0),
                    "source": db,
                    "mtime": newest_mtime,
                }
    return sorted(seen.values(), key=lambda c: c["mtime"], reverse=True)


def validate(jwt: str):
    """Return the /api/v1/auths/ payload for a candidate, or None if rejected.

    Prefers curl (macOS python.org builds often lack CA certificates for
    urllib); falls back to urllib when curl is unavailable.
    """
    headers = {"Authorization": f"Bearer {jwt}", "Accept": "application/json"}
    try:
        import subprocess

        proc = subprocess.run(
            ["curl", "-s", "-m", "15", "-w", "\n%{http_code}", AUTHS_URL]
            + sum([["-H", f"{k}: {v}"] for k, v in headers.items()], []),
            capture_output=True,
            text=True,
            check=False,
        )
        body, _, code = proc.stdout.rpartition("\n")
        if code.strip() == "200":
            return json.loads(body)
        return None
    except (FileNotFoundError, json.JSONDecodeError):
        pass

    import urllib.request

    req = urllib.request.Request(AUTHS_URL, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode())
    except Exception:
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="validate candidates live")
    parser.add_argument("--write", metavar="FILE", help="write QWEN_WEB_TOKEN=... env file (mode 0600)")
    args = parser.parse_args()

    candidates = find_candidates()
    if not candidates:
        print("No chat.qwen.ai tokens found in local browser storage.")
        return 1

    checked = []
    for candidate in candidates:
        info = {
            "id": candidate["id"],
            "expires": (
                "never" if not candidate["exp"] else
                ("EXPIRED" if candidate["exp"] < __import__("time").time() else str(candidate["exp"]))
            ),
            "source": candidate["source"],
        }
        if args.check:
            account = validate(candidate["jwt"])
            info["email"] = mask_email((account or {}).get("email", ""))
            info["role"] = (account or {}).get("role", "invalid")
        checked.append((candidate, info))
        print(json.dumps(info))

    # Prefer a validated account, then an unexpired unchecked token, then newest.
    def rank(item):
        candidate, info = item
        role = info.get("role")
        unexpired = info.get("expires") not in ("EXPIRED",)
        return (role == "user", role is not None, unexpired, candidate["mtime"])

    best, _ = max(checked, key=rank)
    if args.write:
        path = os.path.abspath(args.write)
        with open(path, "w") as fh:
            fh.write(f"QWEN_WEB_TOKEN={best['jwt']}\n")
        os.chmod(path, 0o600)
        print(f"wrote {path} (id {best['id']}, {len(best['jwt'])} chars)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
