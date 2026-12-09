#!/usr/bin/env python3
"""Execute the actual bridge loop with deterministic serial/radio/clock boundaries."""
import argparse
from pathlib import Path
import subprocess
import tempfile
import sys

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--source", type=Path, default=HERE.parents[1])
args = parser.parse_args()
root = args.source.resolve()

with tempfile.TemporaryDirectory(prefix="bondor-bridge-") as directory:
    binary = Path(directory) / ("usb_slot.exe" if sys.platform == "win32" else "usb_slot")
    subprocess.run([
        "g++", "-std=c++17", "-O0", "-g", "-Wno-address-of-packed-member",
        "-I" + str(HERE / "shim"), "-I" + str(root / "src"),
        "-I" + str(root / "shared"), "-I" + str(root / "lib/mavlink"),
        str(HERE / "usb_slot.cpp"), "-o", str(binary),
    ], check=True)
    cases = [
        "new_usb_next_tick", "new_usb_across_wrap", "no_host", "full_disarm",
        "recover_discards_arm", "retry_receipt", "latest_sticks", "reply_retry", "no_cached_heartbeat",
        "malformed_disarm", "wrong_radio_version", "distance_capability", "temperature_validity",
        "battery_roles",
    ]
    failed = 0
    for case in cases:
        failed += subprocess.run([str(binary), case], check=False).returncode != 0
    print(f"Bridge slot regressions: {len(cases) - failed} passed, {failed} failed")
    raise SystemExit(bool(failed))
