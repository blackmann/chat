#!/usr/bin/env python3
"""The stand-in agent (scripts/mock-agent.py), but one that can't be steered:
it drops the steering capability from what the mock says it can do, so
messages sent mid-turn wait for the turn to end, as with agents without it.
Used by the hand-off tests (results held for a busy parent)."""
import json
import os
import subprocess
import sys
import threading

mock = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "scripts", "mock-agent.py")
proc = subprocess.Popen([sys.executable, mock, *sys.argv[1:]], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)


def pump_in():
    for line in sys.stdin:
        proc.stdin.write(line)
        proc.stdin.flush()
    proc.stdin.close()


threading.Thread(target=pump_in, daemon=True).start()
for line in proc.stdout:
    try:
        message = json.loads(line)
        meta = (message.get("result") or {}).get("_meta") if isinstance(message.get("result"), dict) else None
        if meta and "steering" in meta:
            del meta["steering"]
            line = json.dumps(message) + "\n"
    except ValueError:
        pass
    sys.stdout.write(line)
    sys.stdout.flush()
