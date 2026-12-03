# Ground-module slot tests

Run `python tests/bridge/run.py` with Python 3 and a C++17 `g++` compiler. The
fixture runs the production bridge loop with simulated clock, USB, SPI and radio
and decodes the actual bytes sent to the other end.

The cases cover a USB receipt in the slot and across clock wrap, startup without
a host, DISARM with a full queue, command expiry across an outage, retry until
receipt with the same transaction ID, fresh stick and heartbeat scheduling,
duplicate reply fragments, and the absence of cached vehicle heartbeats on loss.
The fixture measures software behavior. Measure over-the-air delivery and timing
on the paired hardware.

On the bench, keep the vehicle disarmed and connect Bondor to the ground module
over USB. Check the baseline rates with the **LoRa** tab, then repeat during a
full parameter download. The 125 ms schedule targets 8 Hz. Compare missing
slots with the vehicle scheduler counter. Observe recovery after restarting the
vehicle and verify a read-only request receives both a radio receipt and its
MAVLink response. Queue saturation and stale ARM are covered in simulation.
