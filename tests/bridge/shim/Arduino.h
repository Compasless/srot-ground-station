#pragma once
// Deterministic host I/O boundary; no USB, GPIO or physical clock is opened.
#include <cstdint>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <vector>

inline uint32_t host_millis = 0;
inline uint32_t millis() { return host_millis; }
inline void delay(unsigned ms) { host_millis += ms; }
template<typename T> inline T min(T a, T b) { return a < b ? a : b; }
#define HIGH 1
#define LOW 0
#define OUTPUT 1
inline void pinMode(int, int) {}
inline void digitalWrite(int, int) {}

struct HostSerial {
    std::vector<uint8_t> inbound;
    std::vector<uint8_t> outbound;
    size_t offset = 0;
    size_t rx_capacity = 256;
    uint32_t tick_on_first_read = 0;
    void begin(unsigned) {}
    void setRxBufferSize(size_t capacity) { rx_capacity = capacity; }
    void setTxTimeoutMs(unsigned) {}
    int availableForWrite() { return 64; }
    int available() { return static_cast<int>(inbound.size() - offset); }
    int read() {
        if (!offset) host_millis += tick_on_first_read;
        return inbound[offset++];
    }
    size_t write(const uint8_t* bytes, size_t count) {
        outbound.insert(outbound.end(), bytes, bytes + count);
        return count;
    }
};
inline HostSerial Serial;
