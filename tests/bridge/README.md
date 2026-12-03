# Bridge loop regression

Run from the repository root with Python 3 and a C++17 `g++` compiler:

```sh
python3 tests/bridge/run.py
python3 tests/bridge/run.py --source /path/to/older/checkout
```

The fixture includes the selected checkout's complete production
`src/groundstation/main.cpp` and vendored MAVLink implementation. The boundaries
replace the Arduino clock, USB bytes, GPIO, SPI and radio in memory. It parses a
real encoded USB DISARM, receives a CRC-valid compact vehicle frame, executes
`loop()`, then decodes the actual bytes handed to the radio transmit boundary.

The five schedules cover a receipt in the original millisecond, a receipt one
millisecond later, that same ordering across unsigned clock wrap, the final
millisecond inside the existing two-second USB window, and expiry exactly at
that window. Each schedule starts a separate process with fresh globals.

On the previous loop, the two advancing-clock schedules transmit no uplink:
the loop captures `now` before USB handling captures `s_last_usb_ms`, and the
unsigned age underflows. Sampling the decision clock after USB handling keeps
a newly parsed command eligible for the current radio slot.

This checks software ordering, packet encoding and the unchanged USB-age policy.
It does not measure ESP32-C3 latency, radio delivery, physical stop response or
the effect of blocking USB writes. Command queue expiry and DISARM priority
remain tracked separately in issue #7.

The `bridge-slots` pull-request workflow runs these five schedules and compiles
`groundstation-esp32` with PlatformIO 6.2.0. It records the checked commit/tree,
resolved packages, raw logs and image hashes, verifies that the radio
implementation was linked, and retains ELF/BIN/map artifacts. It never flashes
and does not build or launch the separate Electron application.
