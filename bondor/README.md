# Bondor — SROT Ground Control

Bondor is the SROT-native ground control & configuration app — a QGC-class tool built to unlock the
whole SROT firmware (teleop, AUTO/`SROT_MOVE` moves, calibration, motor test/reverse, tuning,
autotune, LoRa black-box telemetry). Clean Material Design 3 UI (light-purple, dark/light).

It is an **Electron desktop app** (native TCP, UDP and serial, no bridge) with a React + MUI UI. The same
UI is written to be web-buildable later behind a transport shim.

## Arati drive configuration

The owner-numbered Arati frame uses `FRAME_CLASS=4` with paired Hengla revision 20
and Pico protocol 3. Setup and Dive label M1 bow depth CCW, M2 bow sway CW,
M3 stern sway CCW, M4 stern depth CW, M5 stern axial CCW, M6 starboard roll CCW
and M7 port roll CW. M8 is disabled by firmware and omitted for the active frame.
Displays follow `FRAME_ACT`, so a saved selection awaiting reboot keeps the
currently running map. Active frame reports expire after 15 seconds to cover
the bounded five-second LoRa metadata cadence. Motor tests wait for an active
frame report on revision 20 and retain the normal arming and link-freshness gates.
Drive cards retain their content height while the left instrument column scrolls
on short windows, keeping wrapped motor labels and controls accessible.

## Timed water-test missions

Use **Modes** for one forward, back, strafe, yaw, depth or wait command.
For a sequence, load the same version 1 JSON supported by Arati in
**Mission**. Arm in Manual, Stabilize, or Depth Hold and select **Run mission**.
Each step waits for its matching terminal ACK. Completion, cancellation or a
failed step attempts disarm and checks the next heartbeat for confirmation.

```json
{"version":1,"steps":[{"op":"depth","meters":0.3},{"op":"forward","seconds":1,"thrust":0.2},{"op":"wait","seconds":5},{"op":"yaw","degrees":-15},{"op":"depth","meters":0}]}
```

Translation uses `forward`, `backward`, `left` or `right` with seconds
and normalized thrust. Wait holds depth and heading for the given seconds.
Yaw is relative with positive degrees to the right. Depth uses positive-down
metres. Use the onboard Pi runner for an untethered plan and keep its SROT USB
link connected.

## Stack

- **Electron** (main process = MAVLink IO over TCP and UDP via `node-mavlink`; serial/LoRa added in Phase 6)
- **React + TypeScript + MUI (Material 3)** renderer, `zustand` telemetry store
- **electron-vite** build/dev tooling

## Layout
```
src/
  shared/protocol.ts     types + constants shared by both processes (SROT contract)
  main/
    index.ts             Electron entry, window, IPC ↔ IO wiring
    mavlink/connection.ts TCP, UDP or serial + MAVLink 2 codec + GCS heartbeat
  preload/index.ts       contextBridge → window.bondor (typed, sandboxed)
  renderer/src/
    theme/theme.ts       M3 light-purple, light+dark color schemes
    store/telemetry.ts   ingest decoded MAVLink → vehicle state + command actions
    joystick/useGamepad  Gamepad API → MANUAL_CONTROL @25 Hz
    components/…          ConnectionBar, AttitudeIndicator, StatusConsole, …
    views/…              Fly (live), Modes (SROT Move console), + phased stubs
```

## Develop
```bash
cd bondor
npm install
npm run dev        # launches the Electron app with HMR
npm run typecheck  # tsc for both node + web sides
npm run build      # production bundle
```

## Connect
The Dive view warns when Hengla reports a behaviour revision below 20, the minimum required by Arati.

- **TCP** is first on a fresh install. Use **Host** `10.42.0.2` and **Port** `5760` for Kutum.
  Each client gets a separate stream. Bondor remembers the last transport and TCP endpoint.
  It waits for **Connect** at launch. If you previously used UDP, choose **TCP** once.
  Three seconds without a valid board heartbeat closes the socket. Retries back off from
  0.5 to 5 seconds. **Disconnect** cancels retries. A new session reloads parameters and
  starts with stick sending and motor tests off. A lost link cannot guarantee delivery of a stop.
- **USB (serial)**: pick the ESP32's COM port (115200 by default, also for the LoRa bridge). If a previous connection saved 1000000, select 115200 for the current Arati firmware. Opens with DTR/RTS de-asserted so
  it won't reset the board. Also the port used by the LoRa ground-station bridge.
- **Direct UDP**: bind a local port (14550) and either auto-learn the vehicle from incoming packets
  or set an explicit host:port (e.g. the Pi/BlueOS router).
- **BlueOS MAVLink2Rest**: transport slot reserved; wired in a follow-up.

## Pool check

Use Bondor for pre-water and tethered checks only. Keep Arati missions stopped.
Put one person at the physical kill switch. Start with the switch at **CUT**.

1. Click **Connect** → **TCP**. Check **Host** `10.42.0.2` and **Port** `5760`. Click **Connect**. Wait for **Link OK** and **DISARMED**.
2. Open **Parameters**. Wait for the two counts to match. On **Dive**, check the horizon, **Leak** (dry), **PM1 (avionics)** and **PM2 (propulsion)**. Read **Messages**. Stop on a fault or missing required reading.
3. Open **Setup** → **Health**. Check the ICM and BNO. With the board disarmed, check **Power switch** follows **CUT** and **CLEAR** and **Encoder** shows **No fault**. Return to **CUT**. RPM readings can disappear when the ESCs lose power.
4. For a gamepad, open **Joystick**. Leave **Send to vehicle** off. Check the preview, button assignments and stick centres. Neutral is x, y and yaw at 0 and heave at 500. Release all buttons. Leave sending off for motor tests.
5. With the pressure sensor at the surface and a live reading, click **Setup** → **Sensors** → **Zero depth (baro)**. Confirm **Depth** near zero on **Dive**. Secure the vehicle in water. Keep people and the tether clear of the [thrusters](https://bluerobotics.com/learn/thruster-usage-guide/).
6. On **Dive**, select **Manual**. Confirm **Manual** and **DISARMED** in the top bar. When the area is clear, set the switch to **CLEAR**. In **Setup** → **Health**, confirm **CLEAR**, healthy outputs and **7/7** valid RPM channels. Check each temperature separately. A dash means unavailable.
7. Open **Setup** → **Motors**. Choose a low positive test level. Click **Arm**. Wait for **ARMED**. Click **M1** once. Check its RPM and jet against the [direction sheet](MOTOR_DIRECTIONS.md). Click **Stop** or let the 10-second request end.
8. **The board stays ARMED after a motor test.** The normal mode takes over when the override expires. Keep sticks neutral. Click **Disarm** and confirm **DISARMED** and stopped motors. Repeat steps 7–8 for **M2** through **M7**, one at a time. Stop on any unexpected result.
9. With the hull tethered and submerged, confirm live depth and a clear test area. On **Dive**, select **Stabilize** and confirm it. For pilot input, centre the sticks and turn on **Control** (the same switch as **Joystick** → **Send to vehicle**). Changing tabs leaves sending on. Click **Arm**, confirm **ARMED** and check attitude. Select **Depth Hold** and verify the mode and depth.
10. Centre the sticks. Click **Disarm** and confirm **DISARMED**. Set the switch to **CUT**. Turn **Control** off. Click **Disconnect**, confirm **Offline** and **close Bondor before starting any Arati mission**.

### When to stop

If a fault appears, stop the test. Use **Disarm** and confirm **DISARMED**. Use the physical kill switch immediately for unexpected thrust or lost control. Recover the hull by tether. Isolate power before touching wiring.

- **Depth missing.** Skip **Zero depth (baro)** and **Depth Hold**. Check the Bar30 connection and power. Wait for fresh depth on **Dive**, then zero at the surface. Do not dive if depth remains missing.
- **Silent ESC.** A dash means no reading. A fresh zero at rest is valid. Check **Setup** > **Health** > **Missing RPM**. With the hull secured and disarmed, have the bench operator check ESC power and signal connections. Follow [ESC recovery](https://github.com/Compasless/srot-control-board/blob/6135a88/docs/FAILSAFES.md#L137-L147) after passthrough. Require fresh readings on all seven channels before the dive.
- **Kill switch Unknown.** Keep propulsion power isolated. Check the Hall board, switch and telemetry. Verify **CUT** and **CLEAR** in **Setup** > **Health** before continuing. Battery voltage alone cannot confirm the switch.

### Quick test without hardware
Run any MAVLink source that emits to `udp:127.0.0.1:14550`, e.g. pymavlink:
```python
from pymavlink import mavutil
m = mavutil.mavlink_connection('udpout:127.0.0.1:14550', source_system=1)
import time
while True:
    m.mav.heartbeat_send(12, 3, 0, 23, 4)          # type=SUB, mode=AUTO(23), state=ACTIVE
    m.mav.attitude_send(0, 0.1, 0.05, 1.2, 0,0,0)  # roll/pitch/yaw
    time.sleep(0.1)
```
Bondor's Fly view should show Link OK, the attitude indicator moving, and mode = Auto.

## Backing up parameters (do this before every reflash)

Hengla queues runtime flash saves while armed. A PARAM_VALUE echo confirms the
live value. Save to flash displays the vehicle's queued result until disarm is
possible. Check the status log for flash-save completion before powering off.
Power loss discards changes whose persistence is still queued. This feedback is
paired with the disarmed persistence change in `srot-control-board`.

A firmware upload preserves the ESP32's NVS, so tuning normally survives. Two things destroy
it: a build that **bumps `PARAM_DEFAULTS_VER`** (which rewrites every parameter from its
compiled default and reports `Params reset to build defaults`), and a full-chip erase.

**Parameters → Export** writes a QGC-compatible `.params` file containing every value,
including the **`CAL_*`** rows that mirror the sensor calibration — accel/mag/level trim and
the eight MOTOR_DETECT directions. That calibration lives in a separate NVS namespace and is
not otherwise recoverable; redoing the mag cal means physically spinning the vehicle.

Export is disabled until the whole parameter list has downloaded — a partial file would look
complete and silently restore defaults for everything missing.

**Parameters → Import** parses the file and shows a **diff first**: what changes, what already
matches, what the file has that this vehicle doesn't (skipped), and what the vehicle has that
the file doesn't (left untouched, never reset). It flags changes that need a reboot
(`PIN_*`, `ESPNOW_EN`). Nothing is written until you confirm.

The write is throttled and **acknowledged**: `PARAM_SET` has no ACK of its own, so each write
is confirmed against the vehicle's `PARAM_VALUE` echo and anything unconfirmed is retried.
Parameters that never confirm are named in the result — a half-applied restore reporting
success would be the worst outcome here. `SYS_PARAM_VER` and the momentary `ATUNE` / `MAG_ALIGN`
triggers are skipped on import (restoring them is meaningless, or would start an autotune).

Recommended reflash routine: **Export → flash → Import → power-cycle → spot-check the tune.**

## Roadmap (phases)
1. ✅ Connection + Fly HUD + arm/mode + joystick teleop + SROT Move console.
2. ✅ Parameters editor (SROT metadata) + MAVLink inspector.
3. ✅ Vehicle setup: calibration, motors (test/reverse/detect), config groups.
4. ✅ Tuning (PIDs + live chart) + AUTOTUNE + MOTOR_TUNE consoles.
5. ✅ Analyze / black-box plots + record → CSV.
6. ✅ LoRa telemetry — control-board TX + the `groundstation-esp32` LoRa→MAVLink bridge.
7. ⏳ Mission editor + LoRa round-trip (**queued**).

### LoRa telemetry (Phase 6)
The control board transmits a compact black-box frame (`shared/lora_telem_proto.h`) at ~4 Hz. Flash a
second ESP32 as the ground receiver — `pio run -e groundstation-esp32 -t upload` — which re-emits the
frame as MAVLink over USB. In Bondor just **Connect → USB** to the ground-station's port; every page
populates as if directly linked (receive-only). The **LoRa** tab shows RSSI + frame count.

The full companion/GCS ↔ AUV contract Bondor speaks is documented in the firmware repo:
[srot-control-board / JETSON_COMMS.md](https://github.com/RakibulIslam1/srot-control-board/blob/main/JETSON_COMMS.md).

> `src/shared/protocol.ts` hand-mirrors the firmware's MAVLink message and command ids. It is a
> **third copy** of that contract (after the firmware's `lib/mavlink/` and this repo's duplicate) —
> when the firmware adds or renumbers a message, update it here too or Bondor will silently drop the
> new one.

### Pool-test screens

- **Setup → Health** shows the Hall switch, encoder and propulsion voltage together. Pico identity, aggregate motor-output health, missing RPM channels and ESC warnings are separate readings. The ICM card shows acquisition, control attitude, BNO reference, sample counts, missed reads, I/O errors, control losses and maximum gap. Unknown values include stale, unavailable and unsupported reports. LoRa carries only a subset.
- **Tuning → Rate filters and limits** groups all reported roll, pitch and yaw derivative and target filters, angular acceleration, feedback slew and P+D limits. Edits use the same independent read-back as other PID settings.
- **Setup → Motors** includes negative and positive test throttle, RPM, temperature, direction and test duration. **Tuning → Autotune** shows the verified mode and any supported axis selector.
- **Dive** covers pilot modes, attitude, depth, batteries and leak status. **Setup → Sensors** covers calibration. **Parameters** exposes the full downloaded list. **Mission** and **Analyze** cover mission execution and recording.

### Pool controls and recordings

Every connection is recorded by itself, from the first frame to the disconnect: the raw wire, both ways, in `Documents/Bondor/bondor_<date>_<time>.tlog`. It is written frame by frame outside the window, so a reload, a crash or a quit loses nothing. Any MAVLink tool opens it (`mavlogdump.py FILE`). The newest 2 GB are kept.

Setup → Motors requests one active channel for ten seconds per click, or all active channels in order with a one-second neutral interval. The request refreshes at 4 Hz with a one-second expiry. Stop, blur, a hidden tab, disarm, rejection, missing acknowledgement, link loss or a changed session ends the sequence. A fresh original session gets a final zero request where permitted. Verify the RPM. The board can stay armed after a test. The next session never resumes automatically.

Bondor blocks Arm on Dive, Motors and Tuning when there is no live heartbeat,
the Hall switch is not CLEAR, the propulsion pack is unknown, the configured
low-voltage or leak check trips, or the board reports unhealthy motor outputs.
Missing RPM channels produce a separate warning beside Arm. The board can
still reject a request through its own pre-arm checks. Disarm stays available.
The LoRa bridge omits Hall evidence, so use TCP, direct USB or UDP for this check.

Arm and mode indicators come from HEARTBEAT. Command acknowledgement only means the board received a command. Calibration outcomes use board messages. Payload channels provide no physical position feedback. A single parameter edit requests a separate read and displays the returned value. Verify the separate save outcome for persistence.

Analyze → Record → Stop and save writes the sample CSV and available events. The 20 Hz sampler includes roll/pitch/yaw in degrees, rates in rad/s, positive-down depth, RPM and named values.

On a direct link, set CTRL_TRACE to On and confirm read-back before recording. This persistent parameter selects the 20 Hz firmware stream. Switch it off after capture to resume timing and ESC reply counters. The radio bridge does not carry it. Record alone never edits the board.

Use boardUs (ESP32 boot microseconds) for sample spacing. Each received tick gets its own row. Target angles targetRollRad, targetPitchRad and targetYawRad use radians. Rate targets and gyro use rad/s. Depth uses metres. pidRoll, pidPitch, pidYaw and pidDepth are normalized controller returns including feedforward or damping. dshot1..8 are post-mixer command codes before downstream output permission. A blank indicates an inactive output, absent target or missing sample. In particular, yaw rate steering has no heading target. Inspect the independent RPM validity and direction flags before comparing demand and response.

#### Reading the sample and event clocks

Recorded trace rows and incoming events use the main process receive time in
milliseconds (\`rxEpochMs\`). The \`t\` column gives seconds since Record.
Local commands use their issuance time. Arm and mode changes come from
heartbeat transitions. The event \`boardUs\` column is populated only when
the message supplies a microsecond timestamp or boot milliseconds.
Standard HEARTBEAT and STATUSTEXT have neither, so their board time stays
blank. A heartbeat transition can lag the physical change by a heartbeat
interval. Repeated status text with different packet sequences is retained.

For trace analysis, filter to rows with \`boardUs\`. A row with a blank board
clock is a fallback telemetry snapshot. Each forward jump **over 100 ms**
between recorded ticks is marked on the following row.

| Sample CSV field | Interpretation |
| --- | --- |
| \`traceGapUs\` | Full interval in microseconds between recorded ticks when over 100 ms, including the normal sample period. |
| \`mainTraceSeq\` | Per-connection count of distinct consecutive trace timestamps seen by the decoder before renderer delivery. |
| \`mainTraceDeltaUs\` | Board time difference from the preceding decoded tick. Negative means the timestamp went backwards. |
| \`traceMissingAfterDecode\` | Decoded ticks absent between these two recorded rows. Blank on the first tick. |
| \`rendererDelayMs\` | Host time between decode and recorder ingestion. A busy renderer can add latency even when all rows arrive. |

A 350,000 us gap with zero missing after decode means the decoder already
saw that gap. Possible sources include firmware scheduling, the serial link,
router, UDP delivery or decoding. A positive missing count means at least
one tick reached the decoder but did not make the log. Compare with a router
capture to narrow the upstream path. The first and last samples cannot
establish coverage outside their timestamps.

#### Recording on Linux Wayland

Bondor selects software rendering at startup when Linux reports
\`XDG_SESSION_TYPE=wayland\` or \`WAYLAND_DISPLAY\`. This avoids the GPU
compositor freeze seen during recording. For a session without those
variables, launch the built app from the bondor directory with
\`BONDOR_GPU=0 npm start\`. Use \`BONDOR_GPU=1 npm start\` to opt back into
Electron's normal GPU selection. Restart the application for a change to
take effect. Charts sample independently of the recorder and redraw at
most four times per second. Each pixel column keeps signal extrema.

On firmware exposing ATUNE_AXES, Tuning shows the available axis combinations. Select while disarmed and wait for read-back. A failed rate skips its matching angle. Check status messages and refresh gains after completion to distinguish partial acceptance from a full tune.

### Joystick control

Control accepts controllers with the browser standard gamepad mapping and four axes.
The selected controller stays fixed while control is enabled. Controller loss, device
replacement, link/session loss, stale LoRa telemetry, or a polling delay over 200 ms
disables control and requires the operator to enable it again. Controller loss and
polling delays send one neutral frame when the original link is usable. Background
timer throttling is disabled to maintain the 25 Hz polling cadence.

### Telemetry freshness

Live named measurements expire after 3 seconds without a new sample, independently
of heartbeat freshness. Dive hides stale depth, water and
propulsion pack readings. It retains attitude and avionics voltage with stale
labels. A missing Bar30 shows its fault instead of a zero pressure spread. Transport diagnostics remain available for
link classification while the separate radio-frame age gates control authority.
The bridge carries temperature validity as bit 7 of LORA_VALID, depth as bit 4 and
attitude as bit 5, matching the existing radio flags. Update Bondor with this bridge
build to display water validity correctly. Invalid temperature sentinels are suppressed.

The bridge zero-pads all ten MAVLink named-value name bytes before packing.

Live scalar readings and each RPM channel also expire after 3 seconds without
their own sample. A fresh zero remains a real zero, while absent values render
as an em dash. Charts break across missing samples and CSV cells stay empty.
These rules apply independently of heartbeat or another RPM bank continuing.

### Thruster readings on Dive and Setup

Hengla sends two unsigned ESC_TELEMETRY banks followed by RPM_VALID. Bondor
uses each bank once within 150 ms of reception and requires both a presence
count and a valid RPM bit. A signed ESC_STATUS from the matching board timestamp
takes priority. A magnitude such as `|1200|` means speed is available and
direction is unknown. The recorder marks those nonzero channels in the
`rpmMagnitudeOnly` bitmask (bit 0 for M1). Controllers sending only ESC_STATUS
still work.

ESC temperature comes from the fresh ESC_TEMP1 through ESC_TEMP8 named
values. The bank temperature arrays are placeholders. A dash means no current
reading. The LoRa bridge carries ESC_STATUS and omits the EDT temperatures.

Pico collects EDT in one-second windows. With CTRL_TRACE off, Hengla
processes 32 ESC diagnostic fields before temperatures. With it on, Hengla
skips those counters. Both paths require valid EDT and available transmit
space. On Hengla 6b5b481 with CTRL_TRACE off, each of M1 through M7
reported temperature 29 or 30 times in 60 seconds. The median interval
was 2.0 seconds and the longest was 3.1 seconds. ESC_ERPM1 arrived every
second. Bondor keeps each rotating ESC_ERPM, ESC_EDT, ESC_CRC, ESC_NONE,
ESC_V, ESC_TEMP and ESC_STAT value for seven seconds after its own report.
An update to one field cannot refresh another. RPM validity, ESC_PRES,
ESC_WARN and kill readings retain their three-second limit.

Hover over the temperature to distinguish a
missed update from a channel that has never reported in this connection.
Inspector keeps the last interval and age for each received ESC_TEMP channel.

### Battery instances and Inspector

BATTERY_STATUS ID 0 supplies PM1 (avionics, CSV battV) and ID 1 supplies PM2
(propulsion, CSV battV2). Inspector tracks the two packets separately, even
when their arrival order changes. A stale rate is labeled Stale and the
fields remain visible with their age. After a gap the first new packet shows
Waiting until the second packet establishes a fresh rate.

Joystick shows Preview while input transmission is disabled. Sending to
vehicle describes the local stream. Check reported pilot for ownership.

GitHub CI runs the Bondor regressions, both TypeScript checks and production build.

## Manual-control ownership

The joystick view shows the reported pilot from Hengla's PILOT_SRC telemetry.
The value expires after one second without a new report and follows LoRa link
freshness. Missing or invalid data displays unavailable. This is the latest
reported source identity. A new source's held buttons require release and press
before triggering a vehicle action. Stop the current manual stream and wait
one second before enabling the next station. Sending neutral keeps its ownership
lease alive. Firmware ownership admission and the normal safety gates determine
which input reaches the vehicle.
