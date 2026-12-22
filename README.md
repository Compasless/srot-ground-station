# SROT — Ground Station

The operator side of the **SROT** AUV control-board suite. Two independent pieces that are usually
used together:

1. **Bondor** — the desktop ground-control app (Electron + React + MUI). A QGC-class tool built
   specifically for SROT: teleop, the `SROT_MOVE` console, parameters, calibration, motor test,
   PID tuning + autotune, black-box analysis, and a configurable joystick tab.
2. **`groundstation-esp32`** — an ESP32-C3 + SX127x that carries commands and telemetry over
   **LoRa** and presents ordinary MAVLink serial to Bondor over USB.

![Bondor's Dive page: attitude, heading, depth, both batteries, water temperature, leak, firmware revision, arming and modes, per-thruster RPM, joystick shaping, and the board's own messages](docs/media/bondor-dive.jpg)

*Bondor on the bench, disarmed: the board reports a level calibration saved and verified on flash.*

Part of the **SROT** control-board suite:

| Repo | What it is |
|---|---|
| [srot-control-board](https://github.com/Compasless/srot-control-board) | Hengla ESP32 flight controller + RP2350 thruster co-processor |
| **srot-ground-station** *(this repo)* | Bondor desktop GCS + ESP32-C3 LoRa bridge |
| [srot_power_subsystem](https://github.com/Compasless/srot_power_subsystem) | Local magnetic thruster power cut and calibrated ESP-NOW battery sender |
| [srot-esc-flasher](https://github.com/Compasless/srot-esc-flasher) | BLHeli 4-way bench programming interface |
| [srot-esc-firmware](https://github.com/Compasless/srot-esc-firmware) | ESC firmware source and supported hardware targets |
| [srot-esc-configurator](https://github.com/Compasless/srot-esc-configurator) | Browser ESC configuration/programming UI |
| [arati_ws](https://github.com/Compasless/arati_ws) | Independent ROS 2 companion, missions and perception |

---

## Layout

```
srot-ground-station/
├── platformio.ini        one env: groundstation-esp32
├── src/groundstation/    the ESP32-C3 LoRa → MAVLink bridge firmware
├── shared/               lora_telem_proto.h  (DUPLICATED — see the banner in the file)
├── lib/mavlink/          vendored MAVLink v2 (common + ardupilotmega) — see its README
└── bondor/               the Electron desktop GCS (its own README, own npm project)
```

## Build — the LoRa bridge (ESP32-C3)

Needs [PlatformIO](https://platformio.org/).

```bash
pio run              # build
pio run -t upload    # flash
pio run -t monitor   # 115200
```

Wire the SX127x to the C3 exactly as on the control board; the radio settings
(433 MHz / 250 kHz BW / SF7 / CR 4:5) live in `shared/lora_telem_proto.h` and **must match**.

LoRa v2 uses 125 ms slots. Attitude, depth and vehicle state are eligible on every
slot. Pack voltage and ESC RPM have a 2 Hz slot, while parameter and command
replies share the other slots. A short radio receipt confirms admission before
the board sends the MAVLink outcome. The bridge expires queued commands, gives
DISARM a dedicated slot, reserves airtime for current stick input and heartbeat,
and drops pending requests after link or USB loss. USB to Bondor remains MAVLink 2.

Run `python3 tests/bridge/run.py` for offline coverage of slot timing, DISARM
priority, stale commands, heartbeat scheduling and reliable reply fragments.
The [bridge test notes](tests/bridge/README.md) describe the hardware checks.

## Build — Bondor (desktop)

```bash
cd bondor
npm ci
npm run dev        # Electron with HMR
npm run typecheck
npm run build      # production bundle
```

Full details, the view-by-view layout and the connection options are in
[`bondor/README.md`](bondor/README.md).

## Connecting

| Link | How |
|---|---|
| **USB serial** (default) | Direct USB and the USB-to-LoRa bridge default to 115200 baud. Select 1000000 only for firmware built for it. Saved baud selections are retained. Opens with DTR/RTS de-asserted so it will not reset the ESP32. |
| **LoRa** | Flash both ESP32s with the paired LoRa v2 code, then connect Bondor to the ground module's COM port. Use the LoRa tab for telemetry rate, age, deliveries, SNR and command receipt time. |
| **UDP** | Bind 14550 and auto-learn the vehicle, or set an explicit host:port (e.g. a Pi/BlueOS router). |

## Keeping in sync with the firmware

The [power subsystem](https://github.com/Compasless/srot_power_subsystem)
feeds calibrated thruster-pack volts and kill state to Hengla over ESP-NOW.
Bondor receives Hengla's MAVLink: Battery 1 is electronics, Battery 2 is
the thruster pack (`BATTERY_STATUS` id 1). On LoRa, the bridge reconstructs
Battery 2 from `LoraSlow.aux_mv` and `KILL` from `LT_FLAG_KILL`; it does not
receive the C3's ESP-NOW broadcast itself. A cached scalar `KILL=0` alone
does not prove live power. The local Hall/MOSFET cut works independently of
Bondor or ROS. The [stack integration guide](https://github.com/Compasless/srot_power_subsystem/blob/main/docs/INTEGRATION.md)
covers the source mapping, battery calibration and live acceptance checks.

Three copies of the same contract exist, by design (no submodules):

| Copy | Lives in | Notes |
|---|---|---|
| `shared/lora_telem_proto.h` | here **and** `srot-control-board` | Struct layout **and** radio config must match byte-for-byte. Change one → copy it across and **reflash both boards**. A mismatch fails CRC silently and looks like being out of range. |
| `lib/mavlink/` | here **and** `srot-control-board` | Vendored MAVLink dialect headers. |
| `bondor/src/shared/protocol.ts` | here only | Hand-mirrors the firmware's message/command ids for the TypeScript side. |

`srot-control-board` is the source of truth for all three — it is the transmitter.

The wire contract itself (every message, rate, unit and failsafe) is documented in
[srot-control-board / COMPANION_COMMS.md](https://github.com/Compasless/srot-control-board/blob/main/COMPANION_COMMS.md).

## PID integral units

Hengla behaviour revision 17 and later bound rate integral output with `ATC_RAT_*_IMAX`
in normalized torque units. Bondor's parameter help names these units and the
earlier Ki-times-IMAX ceiling. Existing parameter values are retained. Requalify
stored tunes after deploying revision 17. The corresponding firmware change is
tracked in `Compasless/srot-control-board#49` and its companion contract.

## Battery identity

Hengla revision 18 and the updated LoRa bridge summarize propulsion voltage in
SYS_STATUS. BATTERY_STATUS id 0 is avionics and id 1 is propulsion, with matching
function fields. Bondor uses explicit IDs for its two battery displays. It uses
the earlier electronics summary only for identified legacy firmware before an
explicit id-0 report. Unknown pack sentinels clear live measurements and retain
the labelled last-known reading. Install the updated bridge and desktop together.

## Bondor-only manual control

The paired `srot-control-board` radio scheduler relays unchanged `PILOT_SRC`
once per second and ownership changes immediately. Bondor allows two seconds
for that displayed identity while still requiring a fresh radio beacon. ACKs
retain highest priority. Parameter and active-frame replies receive a turn
after three priority frames, preventing continuous diagnostics from starving
the control-plane return path. The radio packet layout and stored tuning survive.

The bridge reports `KILL=NaN` when the compact frame has no fresh propulsion
power-board voltage. A missing Hall source must display unknown kill state.
Bondor retries unanswered firmware-version and initial parameter-list discovery
every five seconds while vehicle heartbeats arrive. A received version and the
first parameter response stop their respective startup retries. Reconnection
starts fresh discovery. Existing parameter gap recovery handles a partial list.

Hengla revision 19 supports Bondor-only MANUAL, STABILIZE, ACRO, DEPTH_HOLD and
motor tests with the default companion identity configured. A companion seen
earlier in the same boot cannot force these operations into SURFACE after its
heartbeat stops. Companion-dependent AUTO and companion-owned pilot inputs keep
the named-link failsafe. The ordinary GCS-loss and vehicle safety checks remain
active. Arm/disarm transitions clear old pilot ownership and stick demands.

Bondor retains the warning and saved bench-mode option for older firmware. On
revision 19 it removes that workaround prompt. A previously saved wildcard stays
visible with the restoration action because it still weakens autonomous
companion-loss detection. Install the paired Hengla/Pico update before relying
on revision-19 behavior. Physical mode and recovery checks remain pending.

## Licence

[Apache License 2.0](LICENSE). Copyright 2026 Rakibul Islam and Muhammad Fahim Faisal (Compasless).

Use it, change it, sell what you build with it. Keep the copyright and [NOTICE](NOTICE), and say what you changed. The licence doesn't cover the Compasless, SROT, Hengla or Bondor names, beyond saying where the code came from.

It comes with no warranty. This code moves real thrusters: what you build with it, and what that does, is your responsibility and not ours.
