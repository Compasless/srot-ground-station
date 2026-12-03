#pragma once
#include <cstdint>
constexpr int MSBFIRST = 1, SPI_MODE0 = 0;
struct SPISettings { SPISettings(long, int, int) {} };
struct SPIClass {
    uint8_t irq = 0;
    void begin(int, int, int, int) {}
    void beginTransaction(SPISettings) {}
    void endTransaction() {}
    uint8_t transfer(uint8_t) { return irq; }
};
inline SPIClass SPI;
