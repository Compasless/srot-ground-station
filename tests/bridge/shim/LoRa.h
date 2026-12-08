#pragma once
#include <Arduino.h>
#include <SPI.h>

struct HostLoRa {
    std::vector<uint8_t> inbound;
    std::vector<uint8_t> pending;
    std::vector<std::vector<uint8_t>> transmitted;
    size_t offset = 0;
    void setSPI(SPIClass&) {}
    void setPins(int, int, int) {}
    int begin(long) { return 1; }
    void setSignalBandwidth(long) {}
    void setSpreadingFactor(int) {}
    void setCodingRate4(int) {}
    void setPreambleLength(int) {}
    void enableCrc() {}
    void receive() {}
    int parsePacket() { SPI.irq = 0; return offset ? 0 : static_cast<int>(inbound.size()); }
    int available() { return static_cast<int>(inbound.size() - offset); }
    int read() { return inbound[offset++]; }
    int packetRssi() { return -50; }
    float packetSnr() { return 8.0f; }
    bool beginPacket() { pending.clear(); return true; }
    size_t write(const uint8_t* data, size_t count) {
        pending.insert(pending.end(), data, data + count);
        return count;
    }
    void endPacket(bool) { transmitted.push_back(pending); SPI.irq = 0x08; }
};
inline HostLoRa LoRa;
