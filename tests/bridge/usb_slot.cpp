#include <cassert>
#include <algorithm>
#include <string>
#include "groundstation/main.cpp"

static mavlink_message_t arm(float value, float force = 0) {
    mavlink_message_t msg;
    mavlink_msg_command_long_pack(255, 190, &msg, 1, 1, MAV_CMD_COMPONENT_ARM_DISARM,
                                 0, value, force, 0, 0, 0, 0, 0);
    return msg;
}
static mavlink_message_t heartbeat() {
    mavlink_message_t msg;
    mavlink_msg_heartbeat_pack(255, 190, &msg, MAV_TYPE_GCS, MAV_AUTOPILOT_INVALID, 0, 0, MAV_STATE_ACTIVE);
    return msg;
}
static mavlink_message_t param() {
    mavlink_message_t msg;
    char name[16]{};
    mavlink_msg_param_request_read_pack(255, 190, &msg, 1, 1, name, 2);
    return msg;
}
static mavlink_message_t sticks(int16_t x) {
    mavlink_message_t msg;
    mavlink_msg_manual_control_pack(255, 190, &msg, 1, x, 0, 500, 0, 0,
                                    0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    return msg;
}
static void appendUsb(const mavlink_message_t& msg) {
    uint8_t bytes[MAVLINK_MAX_PACKET_LEN];
    const uint16_t len = mavlink_msg_to_send_buffer(bytes, &msg);
    Serial.inbound.insert(Serial.inbound.end(), bytes, bytes + len);
}
static void usb(const mavlink_message_t& msg) {
    Serial.inbound.clear();
    Serial.offset = 0;
    appendUsb(msg);
}
static void beaconFrame(uint16_t seq, uint16_t ack = 0, uint16_t reply_id = 0,
                        uint8_t offset = 0, uint8_t full_size = 0, const uint8_t* as_bytes = nullptr, bool legacy = false) {
    LoraTelem t{};
    t.magic0 = LORA_TELEM_MAGIC0;
    t.magic1 = legacy ? 0x53 : LORA_TELEM_MAGIC1;
    t.boot_id = 42;
    t.peer_id = s_peer;
    t.seq = seq;
    t.mode = 19;
    t.uplink_ack = ack;
    t.reply_id = reply_id;
    t.reply_offset = offset;
    t.reply_size = full_size;
    t.slot_budget_ms = LORA_SLOT_MS;
    t.crc = lora_telem_crc(&t);
    const auto bytes = reinterpret_cast<const uint8_t*>(&t);
    LoRa.inbound.assign(bytes, bytes + sizeof(t));
    if (reply_id) LoRa.inbound.insert(LoRa.inbound.end(), as_bytes, as_bytes + min(
        static_cast<int>(LORA_REPLY_CHUNK), full_size - offset));
    LoRa.offset = 0;
    SPI.irq = 0x40;
    for (int n = 0; n < 6; ++n) loop();
}
static LoraUplink lastHeader() {
    assert(!LoRa.transmitted.empty());
    LoraUplink header;
    memcpy(&header, LoRa.transmitted.back().data(), sizeof(header));
    assert(header.magic == LORA_UPLINK_MAGIC);
    return header;
}
static mavlink_message_t lastMessage() {
    mavlink_message_t msg{};
    mavlink_status_t status;
    bool decoded = false;
    const auto& bytes = LoRa.transmitted.back();
    for (size_t i = sizeof(LoraUplink); i < bytes.size(); ++i)
        decoded |= mavlink_parse_char(MAVLINK_COMM_0, bytes[i], &msg, &status);
    assert(decoded);
    return msg;
}
static void advance(uint32_t ms) { host_millis += ms; }

int main(int argc, char** argv) {
    assert(argc == 2);
    const std::string name(argv[1]);
    setup();
    host_millis = 100;
    if (name == "battery_roles") {
        for (bool present : {false, true}) {
            Serial.outbound.clear();
            LoraTelem frame{};
            frame.flags = LT_FLAG_SLOW;
            LoraSlow slow{};
            slow.batt_mv = present ? 12000 : 0;
            slow.aux_mv = present ? 16000 : 0;
            slow.curr_ca = 150;
            bridgeFrame(frame, reinterpret_cast<const uint8_t*>(&slow), millis());
            while (s_usb_head != s_usb_tail) drainUsb();
            mavlink_message_t message{};
            mavlink_status_t status{};
            unsigned packs = 0, summaries = 0;
            bool kill_seen = false;
            for (auto byte : Serial.outbound) {
                if (!mavlink_parse_char(MAVLINK_COMM_0, byte, &message, &status)) continue;
                if (message.msgid == MAVLINK_MSG_ID_BATTERY_STATUS) {
                    mavlink_battery_status_t battery;
                    mavlink_msg_battery_status_decode(&message, &battery);
                    assert(battery.id == packs++ && summaries == 0);
                    assert(battery.battery_function == (battery.id == 0 ? MAV_BATTERY_FUNCTION_AVIONICS
                                                                                       : MAV_BATTERY_FUNCTION_PROPULSION));
                    assert(battery.voltages[0] == (present ? (battery.id == 0 ? 12000 : 16000) : UINT16_MAX));
                    assert(battery.current_battery == (battery.id == 0 ? 150 : -1));
                }
                if (message.msgid == MAVLINK_MSG_ID_SYS_STATUS) {
                    mavlink_sys_status_t summary;
                    mavlink_msg_sys_status_decode(&message, &summary);
                    assert(packs == 2);
                    assert(summary.voltage_battery == (present ? 16000 : UINT16_MAX));
                    assert(summary.current_battery == -1);
                    ++summaries;
                }
                if (message.msgid == MAVLINK_MSG_ID_NAMED_VALUE_FLOAT) {
                    mavlink_named_value_float_t value;
                    mavlink_msg_named_value_float_decode(&message,&value);
                    if (!strncmp(value.name,"KILL",10)) {
                        kill_seen = true;
                        assert(present ? value.value == 0 : isnan(value.value));
                    }
                }
            }
            assert(packs == 2 && summaries == 1 && kill_seen);
        }
    } else if (name == "temperature_validity") {
        auto check = [](uint8_t flags, int8_t temperature, bool expect_temperature) {
            Serial.outbound.clear();
            LoraTelem frame{};
            frame.flags = flags | LT_FLAG_SLOW;
            LoraSlow slow{};
            slow.wtemp_c = temperature;
            bridgeFrame(frame, reinterpret_cast<const uint8_t*>(&slow), millis());
            while (s_usb_head != s_usb_tail) drainUsb();
            mavlink_message_t msg{};
            mavlink_status_t status{};
            bool marker = false, water = false;
            for (auto byte : Serial.outbound) {
                if (!mavlink_parse_char(MAVLINK_COMM_0, byte, &msg, &status)) continue;
                if (msg.msgid != MAVLINK_MSG_ID_NAMED_VALUE_FLOAT) continue;
                mavlink_named_value_float_t value;
                mavlink_msg_named_value_float_decode(&msg, &value);
                if (!strncmp(value.name, "LORA_VALID", 10)) {
                    marker = true;
                    assert((int)value.value == flags);
                }
                if (!strncmp(value.name, "WTEMP", 10)) {
                    water = true;
                    assert(value.value == temperature);
                    for (unsigned i = 5; i < sizeof(value.name); ++i) assert(value.name[i] == 0);
                }
            }
            assert(marker && water == expect_temperature);
        };
        check(LT_FLAG_TEMP_VALID, 24, true);
        check(LT_FLAG_TEMP_VALID, INT8_MIN, false);
        check(LT_FLAG_DEPTH_VALID, 24, false);
    } else if (name == "distance_capability") {
        usb(heartbeat());
        beaconFrame(1);
        Serial.outbound.clear();
        mavlink_message_t capability{};
        static constexpr char capability_name[10] = "DIST_CAP";
        mavlink_msg_named_value_float_pack(1, 1, &capability, host_millis, capability_name, 1.0f);
        uint8_t bytes[MAVLINK_MAX_PACKET_LEN];
        const auto length = mavlink_msg_to_send_buffer(bytes, &capability);
        static_assert(LORA_REPLY_CHUNK >= 28, "DIST_CAP must fit this test's single reply");
        assert(length <= LORA_REPLY_CHUNK);
        advance(100);
        beaconFrame(2, 0, 7, 0, length, bytes);
        assert(lastHeader().reply_ack == 7);
        assert(std::search(Serial.outbound.begin(), Serial.outbound.end(), bytes, bytes + length)
               != Serial.outbound.end());
    } else if (name == "new_usb_next_tick" || name == "new_usb_across_wrap") {
        if (name == "new_usb_across_wrap") host_millis = UINT32_MAX;
        Serial.tick_on_first_read = 2;
        usb(arm(0));
        beaconFrame(1);
        assert(lastHeader().slot == 1 && lastHeader().transaction);
        const auto msg = lastMessage();
        assert(mavlink_msg_command_long_get_param1(&msg) == 0);
    } else if (name == "no_host") {
        beaconFrame(1);
        assert(LoRa.transmitted.empty());
    } else if (name == "wrong_radio_version") {
        usb(heartbeat());
        beaconFrame(1, 0, 0, 0, 0, nullptr, true);
        assert(!s_live && LoRa.transmitted.empty());
        beaconFrame(2);
        assert(s_live && lastHeader().slot == 2);
    } else if (name == "full_disarm") {
        usb(heartbeat());
        beaconFrame(1);
        Serial.inbound.clear();
        Serial.offset = 0;
        for (unsigned i = 0; i < QUEUE_CAPACITY + 8; ++i) appendUsb(param());
        appendUsb(arm(0));
        assert(Serial.inbound.size() > 256 && Serial.inbound.size() <= Serial.rx_capacity);
        advance(100);
        beaconFrame(2);
        auto msg = lastMessage();
        assert(lastHeader().transaction && is_lora_disarm(msg, SYS_ID) && s_size == 0);
    } else if (name == "malformed_disarm") {
        usb(heartbeat());
        beaconFrame(1);
        queueUplink(param(), millis());
        queueUplink(arm(0, NAN), millis());
        assert(!s_disarm.valid && s_size == 2);
        queueUplink(arm(0), millis());
        assert(s_disarm.valid && s_size == 0);
    } else if (name == "recover_discards_arm") {
        usb(heartbeat());
        beaconFrame(1);
        queueUplink(arm(1), millis());
        advance(6000);
        usb(heartbeat());
        beaconFrame(10);
        assert(!lastHeader().transaction && lastMessage().msgid == MAVLINK_MSG_ID_HEARTBEAT);
    } else if (name == "retry_receipt") {
        usb(heartbeat());
        beaconFrame(1);
        queueUplink(param(), millis());
        advance(100);
        beaconFrame(2);
        const uint16_t transaction = lastHeader().transaction;
        assert(transaction != 0);
        advance(100);
        beaconFrame(3);
        assert(lastHeader().transaction == transaction);
        advance(100);
        beaconFrame(4, transaction);
        assert(lastHeader().transaction == 0 && s_ack_valid);
    } else if (name == "latest_sticks") {
        usb(heartbeat());
        beaconFrame(1);
        queueUplink(param(), millis());
        queueUplink(sticks(100), millis());
        queueUplink(sticks(200), millis());
        advance(100);
        beaconFrame(3);
        auto msg = lastMessage();
        assert(msg.msgid == MAVLINK_MSG_ID_MANUAL_CONTROL);
        assert(mavlink_msg_manual_control_get_x(&msg) == 200);
        bool heartbeat_seen = false;
        for (int i = 0; i < 6; ++i) {
            advance(125);
            queueUplink(sticks(300), millis());
            beaconFrame(4+i);
            if (LoRa.transmitted.back().size() > sizeof(LoraUplink))
                heartbeat_seen |= lastMessage().msgid == MAVLINK_MSG_ID_HEARTBEAT;
        }
        assert(heartbeat_seen);
    } else if (name == "reply_retry") {
        usb(heartbeat());
        beaconFrame(1);
        uint8_t bytes[50]{};
        advance(100);
        beaconFrame(2, 0, 5, 0, sizeof(bytes), bytes);
        assert(lastHeader().reply_ack == 5 && s_reply_offset == LORA_REPLY_CHUNK);
        advance(100);
        beaconFrame(3, 0, 5, 0, sizeof(bytes), bytes);
        assert(lastHeader().reply_ack == 5 && s_reply_offset == LORA_REPLY_CHUNK);
        advance(100);
        beaconFrame(4, 0, 6, LORA_REPLY_CHUNK, sizeof(bytes), bytes + LORA_REPLY_CHUNK);
        assert(lastHeader().reply_ack == 6 && s_reply_offset == sizeof(bytes));
    } else if (name == "no_cached_heartbeat") {
        usb(heartbeat());
        beaconFrame(1);
        Serial.outbound.clear();
        advance(600);
        for (int i = 0; i < 8; ++i) loop();
        mavlink_message_t msg{};
        mavlink_status_t status{};
        assert(!s_live);
        for (auto byte : Serial.outbound)
            if (mavlink_parse_char(MAVLINK_COMM_0, byte, &msg, &status))
                assert(msg.msgid != MAVLINK_MSG_ID_HEARTBEAT);
    } else {
        return 2;
    }
    printf("%s: PASS\n", name.c_str());
}
