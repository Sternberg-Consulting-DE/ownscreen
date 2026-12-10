#!/usr/bin/python3
"""Set the recorder's server-only key through a silent terminal prompt."""
import datetime
import getpass
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

ENV_FILE = Path("/etc/screenrecorder/screenrecorder.env")


def replace_key(content, key):
    lines = [line for line in content.splitlines()
             if not re.match(r"^\s*(?:export\s+)?OPENROUTER_API_KEY\s*=", line)]
    return "\n".join(lines).rstrip("\n") + "\nOPENROUTER_API_KEY=" + key + "\n"


def main():
    if os.geteuid() != 0 or not sys.stdin.isatty():
        print("Bitte als root mit ssh -t <server> /usr/local/sbin/screenrecorder-set-openrouter starten.", file=sys.stderr)
        return 1
    key = getpass.getpass("OpenRouter-Key (Eingabe bleibt unsichtbar): ").strip()
    if not re.fullmatch(r"[A-Za-z0-9_.-]{20,512}", key):
        print("Key-Format ungueltig. Es wurde nichts gespeichert.", file=sys.stderr)
        return 1
    request = urllib.request.Request("https://openrouter.ai/api/v1/key",
                                     headers={"Authorization": "Bearer " + key})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            if response.status != 200:
                raise ValueError("invalid status")
    except urllib.error.HTTPError as error:
        print("OpenRouter hat den Key abgelehnt (HTTP %d). Nichts gespeichert." % error.code, file=sys.stderr)
        return 1
    except Exception:
        print("OpenRouter konnte nicht geprueft werden. Nichts gespeichert.", file=sys.stderr)
        return 1
    previous = ENV_FILE.read_text(encoding="utf-8")
    timestamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    backup = ENV_FILE.with_name(".screenrecorder.env.before-openrouter-" + timestamp)
    with open(backup, "x", opener=lambda path, flags: os.open(path, flags, 0o600)) as stream:
        stream.write(previous)
    descriptor, temporary = tempfile.mkstemp(prefix=".openrouter-", dir=ENV_FILE.parent)
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(replace_key(previous, key))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, ENV_FILE)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    result = subprocess.run(["systemctl", "restart", "screenrecorder"], capture_output=True)
    if result.returncode:
        print("Key sicher gespeichert; Dienstneustart fehlgeschlagen. Bitte journalctl -u screenrecorder pruefen.", file=sys.stderr)
        return 1
    print("Key geprueft und sicher gespeichert. Screenrecorder neu gestartet.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (KeyboardInterrupt, EOFError):
        print("\nAbgebrochen.", file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Einrichtung fehlgeschlagen. Der Key wurde nicht ausgegeben.", file=sys.stderr)
        sys.exit(1)
