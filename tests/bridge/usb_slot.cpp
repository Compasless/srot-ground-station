#include <cassert>
#include <string>
#include "groundstation/main.cpp"

static void disarm(bool from_usb) {
    mavlink_message_t message;
    mavlink_msg_command_long_pack(255, 190, &message, 1, 1,
        MAV_CMD_COMPONENT_ARM_DISARM, 0, 0, 0, 0, 0, 0, 0, 0);
    if (from_usb) {
        uint8_t bytes[MAVLINK_MAX_PACKET_LEN];
        const auto length = mavlink_msg_to_send_buffer(bytes, &message);
        Serial.inbound.assign(bytes, bytes + length);
    } else {
        queueUplink(message);
    }
}

static void vehicle_frame() {
    LoraTelem frame{};
    frame.magic0 = LORA_TELEM_MAGIC0;
    frame.magic1 = LORA_TELEM_MAGIC1;
    frame.mode = 19;
    frame.crc = lora_telem_crc(&frame);
    const auto bytes = reinterpret_cast<const uint8_t*>(&frame);
    LoRa.inbound.assign(bytes, bytes + sizeof(frame));
}

int main(int argc, char** argv) {
    assert(argc == 2);
    const std::string name(argv[1]);
    if (name == "distance_capability") {
        host_millis = 100;
        mavlink_message_t capability{};
        static constexpr char capability_name[10] = "DIST_CAP";
        mavlink_msg_named_value_float_pack(1, 1, &capability, host_millis, capability_name, 1.0f);
        uint8_t bytes[MAVLINK_MAX_PACKET_LEN];
        const auto length = mavlink_msg_to_send_buffer(bytes, &capability);
        LoRa.inbound.assign(bytes, bytes + length);
        loop();
        const bool relayed = Serial.outbound == LoRa.inbound && s_last_frame_ms == 0;
        printf("%s: %s\n", name.c_str(), relayed ? "PASS" : "FAIL");
        return relayed ? 0 : 1;
    }
    bool expect_uplink = true;
    if (name == "new_usb_same_tick") {
        host_millis = 100;
        disarm(true);
    } else if (name == "new_usb_next_tick") {
        host_millis = 100;
        Serial.tick_on_first_read = 1;
        disarm(true);
    } else if (name == "new_usb_across_wrap") {
        host_millis = UINT32_MAX;
        Serial.tick_on_first_read = 2;
        disarm(true);
    } else if (name == "existing_usb_within_window") {
        host_millis = 2099;
        s_last_usb_ms = 100;
        disarm(false);
    } else if (name == "existing_usb_at_expiry") {
        host_millis = 2100;
        s_last_usb_ms = 100;
        disarm(false);
        expect_uplink = false;
    } else {
        return 2;
    }
    vehicle_frame();
    loop();
    bool valid = LoRa.transmitted.size() == (expect_uplink ? 1u : 0u);
    if (valid && expect_uplink) {
        mavlink_message_t received{};
        mavlink_status_t status{};
        bool decoded = false;
        for (uint8_t byte : LoRa.transmitted[0])
            decoded = mavlink_parse_char(MAVLINK_COMM_0, byte, &received, &status) || decoded;
        valid = decoded && received.msgid == MAVLINK_MSG_ID_COMMAND_LONG &&
            mavlink_msg_command_long_get_command(&received) == MAV_CMD_COMPONENT_ARM_DISARM &&
            mavlink_msg_command_long_get_param1(&received) == 0.0f;
    }
    printf("%s: %s (uplinks=%zu, usb_receipt=%lu, now=%lu)\n", name.c_str(),
        valid ? "PASS" : "FAIL", LoRa.transmitted.size(),
        static_cast<unsigned long>(s_last_usb_ms), static_cast<unsigned long>(millis()));
    return valid ? 0 : 1;
}
