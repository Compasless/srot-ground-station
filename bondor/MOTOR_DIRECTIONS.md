# Mongla motor direction sheet

**SROT · Frame 4 · Firmware `6135a88` · Bondor `c582c835`**

Use this sheet only when **Setup > Motors** says **Mongla active**. M8 is disabled. Face the bow to name right (starboard) and left (port). Read turns from above. Roll right means starboard down. Pitch up means bow up. [Frame axes](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L19-L27) · [Active frame](https://github.com/Compasless/srot-ground-station/blob/c582c835/bondor/src/renderer/src/views/SetupView.tsx#L181-L185)

## 1. Positive single-motor test

A positive percentage in **Manual** commands one logical motor. The jet points opposite the force on the hull. The rotation column gives the principal moment about the CAD datum. **Actual installed thrust and free-hull response are UNKNOWN until checked in water.** The centre of mass is unmeasured. CW and CCW describe propeller handedness. Neither the label nor RPM proves the jet direction. [Geometry](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L191-L205) · [Moments](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/allocator.cpp#L220-L236) · [Jet reaction](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/newtons-third-law-action-reaction/)

| Motor | Position | Expected hull force and main rotation | Water jet | DShot sign |
|---|---|---|---|---|
| [M1](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L199) | Bow vertical | Up, bow rises | Down | − |
| [M2](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L200) | Bow lateral | Right, bow turns right (clockwise) | Left | + |
| [M3](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L201) | Stern lateral | Right, stern goes right and bow turns left | Left | + |
| [M4](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L202) | Stern vertical | Up, stern rises and bow dips | Down | + |
| [M5](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L203) | Stern axial | Forward, no modeled turning moment | Aft | − |
| [M6](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L204) | Starboard roll | Up, starboard rises (roll left) | Down | − |
| [M7](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L205) | Port roll | Up, port rises (roll right) | Down | − |

M2 and M3 also have a small left-roll moment. M6 and M7 have a small bow-down moment. These follow from the millimetre offsets in the frame table. [Motor moments](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/mixer.cpp#L299-L311)

## 2. One positive axis at a time

**+** means the same direction as that motor's positive test. **−** means the opposite. **0** means no commanded thrust. The last column gives the electrical signs in M1–M7 order. These are isolated 50% mixer inputs, before any additional feedback demands. Use the first seven columns to check motion.

| Positive demand | M1 | M2 | M3 | M4 | M5 | M6 | M7 | DShot M1–M7 |
|---|---|---|---|---|---|---|---|---|
| Surge forward | 0 | 0 | 0 | 0 | + | 0 | 0 | `0000-00` |
| Sway right | 0 | + | + | 0 | 0 | 0* | 0* | `0++0000` |
| Heave up | + | 0 | 0 | + | 0 | + | + | `-00+0--` |
| Yaw clockwise | 0 | + | − | 0 | 0 | 0 | 0 | `0+-0000` |
| Roll right | 0 | 0 | 0 | 0 | 0 | − | + | `00000+-` |
| Pitch up | + | 0 | 0 | − | 0 | 0* | 0* | `-00-000` |

**\* Small corrections.** At full sway the allocator adds M6 −0.00912 and M7 +0.00913. At full pitch it adds M6 −0.00538 and M7 −0.00536. At half demand both pairs fall below the 0.005 neutral threshold. At full demand the resulting electrical signs are `0++00+-` for sway and `-00-0++` for pitch. Actual shaft motion at small commands is UNKNOWN. The smaller M1/M4 roll corrections remain below threshold. These calculations assume unit battery scale, `ALLOC_PRIO=0`, `MOT_SPIN_ARM=0`, `THR_TRIM_EN=0` and `RPM_LOOP=0`. Compiled the firmware mixer and allocator on the host at 10%, 50% and 100%. No motors ran.

[Axis mapping](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/mixer.cpp#L132-L162) · [Yaw sign](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/frames.h#L224-L231) · [Allocation](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/allocator.cpp#L311-L389) · [Neutral and DShot](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/mixer.cpp#L252-L297) · [Trim](https://github.com/Compasless/srot-control-board/blob/6135a88/src/control/mixer.cpp#L317-L331) · [RPM path](https://github.com/Compasless/srot-control-board/blob/6135a88/src/tasks/task_dshot_rmt.cpp#L245-L257) · [Firmware tests](https://github.com/Compasless/srot-control-board/blob/6135a88/test/host/fixtures/mongla.cpp#L79-L98)

## 3. Correct one wrong jet

- **Stop** ends the motor test. The board stays armed and normal mode control resumes after the override expires. Click **Disarm**, confirm **DISARMED** and set **CUT** before editing. [Bondor timer](https://github.com/Compasless/srot-ground-station/blob/c582c835/bondor/src/renderer/src/utils/motorTestHold.ts#L21-L73) · [Test request](https://github.com/Compasless/srot-control-board/blob/6135a88/src/comms/mav_commands.cpp#L721-L755) · [Expiry](https://github.com/Compasless/srot-control-board/blob/6135a88/src/tasks/task_control_loop.cpp#L1363-L1379)
- In **Setup > Motors > Thruster direction (reverse) > Motors & Frame**, change only **Thruster n direction** (`MOT_n_DIRECTION`) between **Normal (+)** and **Reversed (−)**. Use the dropdown. Leave **Run Motor Detect**, `CAL_MDIRn` and `FRAME_REVERSE` alone. [Panel](https://github.com/Compasless/srot-ground-station/blob/c582c835/bondor/src/renderer/src/views/SetupView.tsx#L233-L248) · [Labels](https://github.com/Compasless/srot-ground-station/blob/c582c835/bondor/src/renderer/src/metadata/srotParams.ts#L438-L444) · [Choices](https://github.com/Compasless/srot-ground-station/blob/c582c835/bondor/src/renderer/src/metadata/srotParams.ts#L87-L90) · [Edit](https://github.com/Compasless/srot-ground-station/blob/c582c835/bondor/src/renderer/src/components/ParamControls.tsx#L20-L27) · [Dropdown](https://github.com/Compasless/srot-ground-station/blob/c582c835/bondor/src/renderer/src/components/ParamControls.tsx#L60-L73)
- Wait for **verified**. A disarmed change normally saves automatically to onboard NVS and survives a power cycle. No separate **Save to flash** is needed. A read-back proves the live value only. Check **Dive > Messages** for a queued or failed save. After the next normal power cycle use **Parameters > Reload** to confirm persistence, then repeat the isolated direction check. [Verification](https://github.com/Compasless/srot-ground-station/blob/c582c835/bondor/src/renderer/src/store/telemetry.ts#L498-L534) · [Write](https://github.com/Compasless/srot-control-board/blob/6135a88/src/comms/params.cpp#L682-L695) · [Deferral](https://github.com/Compasless/srot-control-board/blob/6135a88/src/comms/params.cpp#L723-L741) · [Save warnings](https://github.com/Compasless/srot-control-board/blob/6135a88/src/comms/mav_commands.cpp#L1033-L1049) · [Boot load](https://github.com/Compasless/srot-control-board/blob/6135a88/src/comms/params.cpp#L505-L518)

**How signs enter.** The reported `DIR = − + + + − − − +` already combines `MOT_n_DIRECTION × CAL_MDIRn`. The saved snapshot had all eight calibration multipliers at +1. Multiply the logical sign by DIR once to get the DShot band. A negative band on M1, M5, M6 or M7 during a positive test is expected. The unused M8 entry has no effect. `FRAME_REVERSE=0` leaves all six demands unchanged. Setting it to 1 flips every axis before mixing. The individual motor test bypasses that step and still uses DIR. [DIR report](https://github.com/Compasless/srot-control-board/blob/6135a88/src/comms/mav_stream.cpp#L1333-L1351) · [Effective direction](https://github.com/Compasless/srot-control-board/blob/6135a88/src/tasks/task_control_loop.cpp#L277-L291) · [Motor override](https://github.com/Compasless/srot-control-board/blob/6135a88/src/tasks/task_control_loop.cpp#L1393-L1406) · [Frame reversal](https://github.com/Compasless/srot-control-board/blob/6135a88/src/tasks/task_control_loop.cpp#L1547-L1567)
