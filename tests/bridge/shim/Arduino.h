#pragma once
// Deterministic host I/O boundary; no USB, GPIO or physical clock is opened.
#include <cstdint>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <vector>

inline uint32_t host_millis = 0;
inline uint32_t millis() { return host_millis; }
#define HIGH 1
#define LOW 0
#define OUTPUT 1
inline void pinMode(int, int) {}
inline void digitalWrite(int, int) {}

struct HostSerial {
    std::vector<uint8_t> inbound, outbound;
    size_t offset = 0;
    uint32_t tick_on_first_read = 0;
    void begin(unsigned) {}
    int available() { return static_cast<int>(inbound.size() - offset); }
    int read() {
        if (!offset) host_millis += tick_on_first_read;
        return inbound[offset++];
    }
    size_t write(const uint8_t* data, size_t count) {
        outbound.insert(outbound.end(), data, data + count);
        return count;
    }
};
inline HostSerial Serial;
