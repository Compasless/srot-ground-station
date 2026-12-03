// SROT ground-station bridge. USB stays MAVLink 2. The SX127x link uses the
// paired version-2 slots in lora_telem_proto.h.
#include <Arduino.h>
#include <SPI.h>
#include <LoRa.h>
#include <esp_system.h>
#include <ardupilotmega/mavlink.h>
#include "lora_telem_proto.h"

static constexpr int PIN_SCK = 4, PIN_MISO = 5, PIN_MOSI = 6;
static constexpr int PIN_SS = 7, PIN_RST = 3, PIN_DIO0 = 10, PIN_LED = 8;
static constexpr uint8_t SYS_ID = 1, COMP_ID = 1;
static constexpr uint8_t GCS_SYS_ID = 255, GCS_COMP_ID = 190;
static constexpr uint32_t TURNAROUND_MS = 3;
static constexpr uint32_t STICK_AGE_MS = 200;
static constexpr uint32_t HEARTBEAT_MS = 750;
static constexpr uint32_t COMMAND_AGE_MS = 750;
static constexpr uint32_t PARAM_AGE_MS = 3000;

struct Request {
  mavlink_message_t message;
  uint32_t received;
  uint32_t sent;
  uint16_t id;
  bool valid;
};
static constexpr uint8_t QUEUE_CAPACITY = 16;
static Request s_queue[QUEUE_CAPACITY];
static uint8_t s_head = 0, s_size = 0;
static Request s_pending, s_disarm, s_sticks;
static uint16_t s_transaction = 0;
static uint32_t s_last_usb = 0, s_last_heartbeat = 0;
static bool s_usb_seen = false, s_heartbeat_sent = false;
static uint32_t s_peer = 0;

static bool s_live = false, s_have_vehicle = false;
static uint32_t s_boot = 0, s_last_beacon = 0, s_led_since = 0;
static uint16_t s_last_seq = 0, s_ul_accepted = 0, s_reply_ack = 0, s_vehicle_skips = 0;
static uint16_t s_vehicle_sticks = 0;
static uint32_t s_sample_started = 0, s_dl_samples = 0, s_dl_missed = 0;
static uint32_t s_ul_samples = 0, s_ul_sample_start = 0, s_rx_count = 0;
static uint32_t s_usb_rx = 0, s_ul_tx = 0, s_ul_drop = 0;
static int s_rssi = 0;
static float s_snr = 0, s_ul_snr = 0;
static uint32_t s_ack_ms = 0;
static bool s_ack_valid = false;

static uint8_t s_reply[UINT8_MAX];
static uint8_t s_reply_offset = 0, s_reply_size = 0;

// Bounded USB queue. Reserve room for a full control-plane response and only ack
// a completed RF reply after it has been admitted to this queue.
static uint8_t s_usb_out[4096];
static uint16_t s_usb_head = 0, s_usb_tail = 0;

static bool usbEnqueue(const uint8_t* data, uint16_t len, bool reliable = false) {
  const size_t free = (s_usb_tail + sizeof(s_usb_out) - s_usb_head - 1) % sizeof(s_usb_out);
  if (free < len + (reliable ? 0 : 512)) return false;
  for (uint16_t i = 0; i < len; ++i) {
    s_usb_out[s_usb_head] = data[i];
    s_usb_head = (s_usb_head + 1) % sizeof(s_usb_out);
  }
  return true;
}

static void drainUsb() {
  if (s_usb_head == s_usb_tail) return;
  const int available = Serial.availableForWrite();
  if (available <= 0) return;
  const int contiguous = s_usb_head > s_usb_tail ? s_usb_head - s_usb_tail : sizeof(s_usb_out) - s_usb_tail;
  const size_t limit = min(64, min(available, contiguous));
  s_usb_tail = (s_usb_tail + Serial.write(s_usb_out + s_usb_tail, limit)) % sizeof(s_usb_out);
}

static void txMsg(const mavlink_message_t& msg) {
  uint8_t buf[MAVLINK_MAX_PACKET_LEN];
  const uint16_t len = mavlink_msg_to_send_buffer(buf, &msg);
  usbEnqueue(buf, len);
}

static void named(const char* name, float value, uint32_t now) {
  mavlink_message_t msg;
  mavlink_msg_named_value_float_pack(SYS_ID, COMP_ID, &msg, now, name, value);
  txMsg(msg);
}

static void statusText(uint8_t severity, const char* text) {
  mavlink_message_t msg;
  char message[50]{};
  snprintf(message, sizeof(message), "%s", text);
  mavlink_msg_statustext_pack(SYS_ID, COMP_ID, &msg, severity, message, 0, 0);
  txMsg(msg);
}

static void resetSession() {
  s_peer = esp_random();
  if (!s_peer) s_peer = 1;
  s_head = s_size = 0;
  s_pending.valid = s_disarm.valid = s_sticks.valid = false;
  s_heartbeat_sent = false;
  s_ack_valid = false;
  s_reply_offset = s_reply_size = 0;
  s_reply_ack = 0;
  s_usb_tail = s_usb_head;
}

static uint16_t commandId(const mavlink_message_t& msg) {
  if (msg.msgid == MAVLINK_MSG_ID_COMMAND_LONG) return mavlink_msg_command_long_get_command(&msg);
  if (msg.msgid == MAVLINK_MSG_ID_COMMAND_INT) return mavlink_msg_command_int_get_command(&msg);
  return 0;
}

static bool isDisarm(const mavlink_message_t& msg) {
  if (commandId(msg) != MAV_CMD_COMPONENT_ARM_DISARM) return false;
  const bool long_command = msg.msgid == MAVLINK_MSG_ID_COMMAND_LONG;
  const uint8_t target = long_command ? mavlink_msg_command_long_get_target_system(&msg)
                                      : mavlink_msg_command_int_get_target_system(&msg);
  const float arm = long_command
    ? mavlink_msg_command_long_get_param1(&msg) : mavlink_msg_command_int_get_param1(&msg);
  return (!target || target == SYS_ID) && arm == 0.0f;
}

static bool isParameter(const mavlink_message_t& msg) {
  return msg.msgid == MAVLINK_MSG_ID_PARAM_REQUEST_LIST || msg.msgid == MAVLINK_MSG_ID_PARAM_REQUEST_READ ||
         msg.msgid == MAVLINK_MSG_ID_PARAM_SET;
}

static uint32_t ageLimit(const Request& request) {
  return isParameter(request.message) ? PARAM_AGE_MS : COMMAND_AGE_MS;
}

static void expire(Request& request, uint32_t now) {
  if (request.valid && now - request.received >= ageLimit(request)) {
    request.valid = false;
    ++s_ul_drop;
    if (!isParameter(request.message)) statusText(MAV_SEVERITY_WARNING, "LoRa command receipt timed out");
  }
}

static void queueUplink(const mavlink_message_t& msg, uint32_t now) {
  if (msg.msgid == MAVLINK_MSG_ID_HEARTBEAT) return;
  if (isDisarm(msg)) {
    // Reserve a separate slot and discard older pending intent before sending it.
    s_head = s_size = 0;
    s_pending.valid = s_sticks.valid = false;
    s_disarm = {msg, now, 0, 0, true};
  } else if (!s_live || s_disarm.valid) {
    ++s_ul_drop;
  } else if (msg.msgid == MAVLINK_MSG_ID_MANUAL_CONTROL) {
    s_sticks = {msg, now, 0, 0, true};
  } else if (s_size == QUEUE_CAPACITY || mavlink_msg_get_send_buffer_length(&msg) + sizeof(LoraUplink) > LORA_UPLINK_MAX) {
    ++s_ul_drop;
    statusText(MAV_SEVERITY_WARNING, "LoRa request dropped: queue full or too large");
  } else {
    s_queue[(s_head + s_size) % QUEUE_CAPACITY] = {msg, now, 0, 0, true};
    ++s_size;
  }
}

// Time and byte budget keep a busy host from taking an RF slot.
static void pollUsb() {
  mavlink_message_t msg;
  mavlink_status_t parser;
  for (unsigned n = 0; n < 160 && Serial.available(); ++n) {
    if (!mavlink_parse_char(MAVLINK_COMM_1, static_cast<uint8_t>(Serial.read()), &msg, &parser)) continue;
    const uint32_t now = millis();
    s_last_usb = now;
    s_usb_seen = true;
    if (msg.msgid != MAVLINK_MSG_ID_HEARTBEAT) {
      ++s_usb_rx;
      digitalWrite(PIN_LED, LOW);
      s_led_since = now;
    }
    queueUplink(msg, now);
  }
}

static bool s_radio_ok = false, s_tx = false, s_slot_pending = false;
static uint32_t s_tx_at = 0, s_rx_at = 0, s_radio_retry = 0;
static uint16_t s_slot = 0, s_beacon_bytes = 0;
static uint8_t s_slot_budget = 0;

static uint8_t radioIrq() {
  SPI.beginTransaction(SPISettings(8000000, MSBFIRST, SPI_MODE0));
  digitalWrite(PIN_SS, LOW);
  SPI.transfer(0x12);
  const uint8_t irq = SPI.transfer(0);
  digitalWrite(PIN_SS, HIGH);
  SPI.endTransaction();
  return irq;
}

static bool initRadio() {
  if (!LoRa.begin(LORA_FREQ_HZ)) return false;
  LoRa.setSignalBandwidth(LORA_BW);
  LoRa.setSpreadingFactor(LORA_SF);
  LoRa.setCodingRate4(LORA_CR);
  LoRa.setPreambleLength(8);
  LoRa.enableCrc();
  LoRa.receive();
  return true;
}

static void acknowledgeUplink(const LoraTelem& t, uint32_t now) {
  if (t.peer_id != s_peer || !t.uplink_ack) return;
  Request* request = s_disarm.valid ? &s_disarm : &s_pending;
  if (request->valid && request->id == t.uplink_ack) {
    s_ack_ms = now - request->sent;
    s_ack_valid = true;
    request->valid = false;
  }
}

static bool acceptReply(const LoraTelem& t, const uint8_t* extra, size_t len) {
  if (!t.reply_id || t.reply_id == s_reply_ack) return true;
  if (t.peer_id != s_peer) return false;
  if (!t.reply_offset) {
    s_reply_offset = 0;
    s_reply_size = t.reply_size;
  }
  if (s_reply_offset != t.reply_offset || s_reply_size != t.reply_size) return false;
  memcpy(s_reply + t.reply_offset, extra, len);
  const uint16_t end = t.reply_offset + len;
  if (end == t.reply_size && !usbEnqueue(s_reply, end, true)) return false;
  s_reply_offset = end;
  s_reply_ack = t.reply_id;
  return true;
}

static void bridgeFrame(const LoraTelem& t, const uint8_t* extra, uint32_t now) {
  mavlink_message_t msg;
  const uint8_t base = MAV_MODE_FLAG_CUSTOM_MODE_ENABLED |
    ((t.flags & LT_FLAG_ARMED) ? MAV_MODE_FLAG_SAFETY_ARMED : 0);
  mavlink_msg_heartbeat_pack(SYS_ID, COMP_ID, &msg, MAV_TYPE_SUBMARINE, MAV_AUTOPILOT_GENERIC,
                             base, t.mode, (t.flags & LT_FLAG_ARMED) ? MAV_STATE_ACTIVE : MAV_STATE_STANDBY);
  txMsg(msg);

  constexpr float CD_TO_RAD = 1.0f / 5729.578f;
  if (t.flags & LT_FLAG_ATT_VALID) {
    mavlink_msg_attitude_pack(SYS_ID, COMP_ID, &msg, now,
      t.roll_cd * CD_TO_RAD, t.pitch_cd * CD_TO_RAD, t.yaw_cd * CD_TO_RAD, 0, 0, 0);
    txMsg(msg);
  }
  if (t.flags & LT_FLAG_DEPTH_VALID) {
    int heading = (t.yaw_cd / 100 + 360) % 360;
    mavlink_msg_vfr_hud_pack(SYS_ID, COMP_ID, &msg, 0, 0, heading, 0, -(t.depth_cm / 100.0f), 0);
    txMsg(msg);
  }
  named("LORA_VALID", t.flags & (LT_FLAG_DEPTH_VALID | LT_FLAG_ATT_VALID), now);

  if (!(t.flags & LT_FLAG_SLOW)) return;
  LoraSlow slow;
  memcpy(&slow, extra, sizeof(slow));
  mavlink_msg_sys_status_pack(SYS_ID, COMP_ID, &msg, 0, 0, 0, 0, slow.batt_mv,
                             slow.curr_ca, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  txMsg(msg);
  if (slow.aux_mv) {
    uint16_t volts[10] = {slow.aux_mv};
    for (unsigned i = 1; i < 10; ++i) volts[i] = UINT16_MAX;
    uint16_t volts_ext[4]{};
    mavlink_msg_battery_status_pack(SYS_ID, COMP_ID, &msg, 1, MAV_BATTERY_FUNCTION_ALL,
      MAV_BATTERY_TYPE_UNKNOWN, INT16_MAX, volts, -1, -1, -1, -1, 0,
      MAV_BATTERY_CHARGE_STATE_UNDEFINED, volts_ext, 0, 0);
    txMsg(msg);
  }
  if (t.flags & LT_FLAG_TEMP_VALID) named("WTEMP", slow.wtemp_c, now);
  named("LEAK", (t.flags & LT_FLAG_LEAK) != 0, now);
  named("KILL", (t.flags & LT_FLAG_KILL) != 0, now);
  if (t.flags & LT_FLAG_THR_LINK) {
    for (int group = 0; group < 2; ++group) {
      int32_t rpm[4];
      float volt[4]{}, curr[4]{};
      for (int i = 0; i < 4; ++i) rpm[i] = slow.rpm[group * 4 + i];
      mavlink_msg_esc_status_pack(SYS_ID, COMP_ID, &msg, group * 4,
                                 static_cast<uint64_t>(now) * 1000, rpm, volt, curr);
      txMsg(msg);
    }
  }
}

static void receiveBeacon(uint32_t now) {
  const int size = LoRa.parsePacket();
  uint8_t wire[sizeof(LoraTelem) + LORA_REPLY_CHUNK];
  int read = 0;
  while (read < size && read < static_cast<int>(sizeof(wire)) && LoRa.available())
    wire[read++] = static_cast<uint8_t>(LoRa.read());
  const int rssi = LoRa.packetRssi();
  const float snr = LoRa.packetSnr();
  LoRa.receive();
  if (size != read || read < static_cast<int>(sizeof(LoraTelem))) return;

  LoraTelem t;
  memcpy(&t, wire, sizeof(t));
  if (t.magic0 != LORA_TELEM_MAGIC0 || t.magic1 != LORA_TELEM_MAGIC1 ||
      t.crc != lora_telem_crc(&t) || t.slot_budget_ms > LORA_SLOT_MS ||
      t.slot_budget_ms < LORA_SLOT_MS - 20u) return;
  const size_t extra = read - sizeof(t);
  if (t.flags & LT_FLAG_SLOW) {
    if (extra != sizeof(LoraSlow) || t.reply_id) return;
  } else if (t.reply_id) {
    if (t.reply_offset >= t.reply_size || extra != static_cast<size_t>(min(
        static_cast<int>(LORA_REPLY_CHUNK), t.reply_size - t.reply_offset))) return;
  } else if (extra) return;

  const bool same_boot = s_have_vehicle && t.boot_id == s_boot;
  const uint16_t steps = t.seq - s_last_seq;
  if (same_boot && (steps == 0 || (steps >= 0x8000 && s_live))) return;
  if (!same_boot && s_have_vehicle) resetSession();
  if (s_live && same_boot) s_dl_missed += steps - 1;
  s_have_vehicle = s_live = true;
  s_boot = t.boot_id;
  s_last_seq = t.seq;
  s_last_beacon = now;
  s_rssi = rssi;
  s_snr = snr;
  s_ul_snr = t.ul_snr_qdb / 4.0f;
  s_ul_accepted = t.ul_slots;
  s_vehicle_skips = t.tx_skips;
  s_vehicle_sticks = t.manual_slots;
  ++s_rx_count;
  ++s_dl_samples;
  acknowledgeUplink(t, now);
  acceptReply(t, wire + sizeof(t), extra);
  s_slot = t.seq;
  s_beacon_bytes = read;
  s_slot_budget = t.slot_budget_ms;
  s_rx_at = now;
  s_slot_pending = true;
  bridgeFrame(t, wire + sizeof(t), now);
}

static bool fits(const mavlink_message_t& msg, uint32_t elapsed) {
  const uint16_t bytes = sizeof(LoraUplink) + mavlink_msg_get_send_buffer_length(&msg);
  return bytes <= LORA_UPLINK_MAX && lora_airtime_ms(s_beacon_bytes) + lora_airtime_ms(bytes) +
         elapsed + (LORA_SLOT_GUARD_MS - TURNAROUND_MS) <= s_slot_budget;
}

static void sendSlot(uint32_t now) {
  if (now - s_rx_at < TURNAROUND_MS) return;
  s_slot_pending = false;
  if (!s_usb_seen || now - s_last_usb >= LORA_USB_STALE_MS) return;
  const uint32_t elapsed = now - s_rx_at;
  expire(s_disarm, now);
  expire(s_pending, now);
  while (!s_pending.valid && s_size) {
    s_pending = s_queue[s_head];
    s_head = (s_head + 1) % QUEUE_CAPACITY;
    --s_size;
    expire(s_pending, now);
  }

  mavlink_message_t heartbeat{};
  mavlink_message_t* message = nullptr;
  Request* reliable = nullptr;
  const bool sticks_fresh = s_sticks.valid && now - s_sticks.received < STICK_AGE_MS;
  const bool heartbeat_due = !s_heartbeat_sent || now - s_last_heartbeat >= HEARTBEAT_MS;
  if (s_disarm.valid && fits(s_disarm.message, elapsed)) {
    reliable = &s_disarm;
  } else if (heartbeat_due) {
    mavlink_msg_heartbeat_pack(GCS_SYS_ID, GCS_COMP_ID, &heartbeat, MAV_TYPE_GCS,
                               MAV_AUTOPILOT_INVALID, 0, 0, MAV_STATE_ACTIVE);
    if (fits(heartbeat, elapsed)) message = &heartbeat;
  } else if (!s_disarm.valid && s_pending.valid && (!sticks_fresh || (s_slot & 3u) == 2u) &&
             fits(s_pending.message, elapsed)) {
    reliable = &s_pending;
  } else if (!s_disarm.valid && sticks_fresh && fits(s_sticks.message, elapsed)) {
    message = &s_sticks.message;
  }
  if (reliable) message = &reliable->message;

  uint8_t wire[LORA_UPLINK_MAX];
  const uint16_t len = sizeof(LoraUplink) + (message ? mavlink_msg_to_send_buffer(wire + sizeof(LoraUplink), message) : 0);
  if (lora_airtime_ms(s_beacon_bytes) + lora_airtime_ms(len) + elapsed +
      (LORA_SLOT_GUARD_MS - TURNAROUND_MS) > s_slot_budget || !LoRa.beginPacket()) return;

  uint16_t transaction = 0;
  if (reliable) {
    if (!reliable->id) {
      if (++s_transaction == 0) ++s_transaction;
      reliable->id = s_transaction;
      reliable->sent = now;
    }
    transaction = reliable->id;
  }
  if (message == &heartbeat) {
    s_last_heartbeat = now;
    s_heartbeat_sent = true;
  }
  const LoraUplink header{LORA_UPLINK_MAGIC, s_slot, s_peer, transaction, s_reply_ack};
  memcpy(wire, &header, sizeof(header));
  LoRa.write(wire, len);
  LoRa.endPacket(true);
  s_tx = true;
  s_tx_at = now;
  ++s_ul_tx;
}

static void diagnostics(uint32_t now) {
  const uint32_t elapsed = now - s_sample_started;
  if (elapsed < 1000) return;
  const uint32_t expected = s_dl_samples + s_dl_missed;
  const uint32_t uplink = s_ul_tx - s_ul_samples;
  const uint16_t heard = s_ul_accepted - s_ul_sample_start;
  named("LORA_HZ", s_live ? s_dl_samples * 1000.0f / elapsed : 0.0f, now);
  named("LORA_DLQ", s_live && expected ? 100.0f * s_dl_samples / expected : 0.0f, now);
  named("LORA_ULQ", s_live && uplink ? 100.0f * min(uplink, static_cast<uint32_t>(heard)) / uplink : -1.0f, now);
  named("LORA_RSSI", s_rssi, now);
  named("LORA_SNR", s_snr, now);
  if (s_ul_accepted) named("LORA_USNR", s_ul_snr, now);
  named("LORA_RX", s_rx_count, now);
  named("LORA_MISS", s_dl_missed, now);
  named("LORA_SKIP", s_vehicle_skips, now);
  named("LORA_STK", s_vehicle_sticks, now);
  named("USB_RX", s_usb_rx, now);
  named("UP_TX", s_ul_tx, now);
  named("UL_RX", s_ul_accepted, now);
  named("UL_DROP", s_ul_drop, now);
  named("LORA_RTT", s_ack_valid ? static_cast<float>(s_ack_ms) : -1.0f, now);
  s_sample_started = now;
  s_dl_samples = s_dl_missed = 0;
  s_ul_samples = s_ul_tx;
  s_ul_sample_start = s_ul_accepted;
}

void setup() {
  // USB arrives in bursts. The native CDC default of 256 bytes can lose a
  // DISARM at the tail before it ever reaches the reserved command slot.
  Serial.setRxBufferSize(2048);
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);
  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, HIGH);
  SPI.begin(PIN_SCK, PIN_MISO, PIN_MOSI, PIN_SS);
  LoRa.setSPI(SPI);
  LoRa.setPins(PIN_SS, PIN_RST, PIN_DIO0);
  s_radio_ok = initRadio();
  s_radio_retry = millis();
  resetSession();
}

void loop() {
  uint32_t now = millis();
  if (s_usb_seen && now - s_last_usb >= LORA_USB_STALE_MS) {
    s_usb_seen = false;
    resetSession();
  }
  if (s_live && now - s_last_beacon >= LORA_LINK_STALE_MS) {
    s_live = false;
    s_slot_pending = false;
    resetSession();
    statusText(MAV_SEVERITY_WARNING, "LoRa telemetry stale - vehicle state unknown");
  }
  pollUsb();
  now = millis();
  if (!s_radio_ok && now - s_radio_retry >= 2000) {
    s_radio_retry = now;
    s_radio_ok = initRadio();
  }
  if (s_radio_ok) {
    const uint8_t irq = radioIrq();
    if (s_tx) {
      if ((irq & 0x08) || now - s_tx_at >= LORA_SLOT_MS) {
        s_tx = false;
        LoRa.receive();
      }
    } else if (irq & 0x40) {
      receiveBeacon(now);
    }
    if (!s_tx && s_slot_pending) sendSlot(millis());
  }
  diagnostics(now);
  drainUsb();
  if (now - s_led_since >= 120) digitalWrite(PIN_LED, HIGH);
  delay(1);
}
