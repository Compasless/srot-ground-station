# Ground-module slot tests

Run `python tests/bridge/run.py` with Python 3 and a C++17 `g++` compiler. The
fixture runs the production bridge loop with simulated clock, USB, SPI and radio
and decodes the actual bytes sent to the other end.

The cases cover a USB receipt in the slot and across clock wrap, startup without
a host, DISARM with a full queue, command expiry across an outage, retry until
receipt with the same transaction ID, fresh stick and heartbeat scheduling,
duplicate reply fragments, malformed DISARM, wrong-version frames, and the
absence of cached vehicle heartbeats on loss, explicit avionics/propulsion IDs,
summary pack identity and unavailable-voltage sentinels.
The fixture measures software behavior. Measure over-the-air delivery and timing
on the paired hardware.

## Paired LoRa v2 rollout

LoRa v2 must run on both ESP32s. A mixed v1/v2 pair cannot carry
telemetry, commands or DISARM. Bondor and direct USB use MAVLink 2 at
115200 baud. Keep the direct USB connection available during the bench
checks and leave the vehicle out of service until the pair passes.

1. Export the SROT parameters in Bondor. Record the current firmware versions,
   keep both previous images for rollback, and isolate propulsion power.
2. Build the matched PR merge commits. Use `esp32doit-devkit-v1` on SROT with
   the installed Pico wiring and `groundstation-esp32` on the ground module.
   Close the serial programs and verify each board's USB port before uploading.
   Update both boards in the same maintenance window without a chip erase.
3. Run Bondor from the same ground-station revision and connect it to the ground
   module at 115200. With both radios in range, record downlink rate, missed slots,
   and SNR in the LoRa tab, idle and during a full parameter download. The schedule
   targets 8 Hz. Read a parameter and confirm that it returns the correct value.
4. With propulsion still isolated, send a fresh DISARM during the parameter
   download. Verify the radio receipt, the successful MAVLink command outcome
   and a fresh vehicle heartbeat showing disarmed. A radio receipt alone confirms
   admission to the command queue. Repeat after restarting each radio. During a
   link interruption, verify that Bondor shows stale data and that reconnection
   resumes telemetry with a fresh session. The automated tests cover discarding
   queued ARM and checking DISARM priority without issuing ARM on hardware.
5. Read back the saved parameters and record the tested firmware versions before
   returning the vehicle to use. If any check fails, restore both previous radio
   images as a pair and reconnect over USB to verify the parameter values.
