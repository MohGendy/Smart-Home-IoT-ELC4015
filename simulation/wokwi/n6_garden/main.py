# Node 6 (N6) — Outdoor Garden | ESP32 MicroPython (Wokwi)
# Features: Potentiometer simulates capacitive soil moisture v1.2 (median of 5 samples every 30s),
#           Auto-irrigation (< 25% ON / >= 60% OFF), 30s runaway pump safety cutoff.
#           In simulation, publishes directly to MQTT while tagging mesh metadata (viaNode: "N3").
import gc
import time
import json
import network
from machine import Pin, ADC

try:
    from umqtt.simple import MQTTClient
except ImportError:
    MQTTClient = None

# ----------------------------- Configuration -----------------------------
WIFI_SSID = "Wokwi-GUEST"
WIFI_PASS = ""
MQTT_HOST = "broker.hivemq.com"
MQTT_PORT = 1883
MQTT_USER = None
MQTT_PASS = None

NODE_ID = "n6"
ROOM = "garden"

thresholds = {
    "soilLow": 25.0,
    "soilHigh": 60.0,
    "maxPumpRunSec": 30,
}

# ----------------------------- Hardware Pins -----------------------------
soil_adc   = ADC(Pin(34))           # S6 Potentiometer simulating soil moisture (0-4095)
soil_adc.atten(ADC.ATTN_11DB)
pump_relay = Pin(26, Pin.OUT)       # A6 Water pump relay + blue LED

# ----------------------------- State -------------------------------------
pump_mode = "AUTO"
pump_on = False
pump_started_ms = 0
last_soil_ms = 0
last_diag_ms = 0
last_reconnect_ms = 0

client = None
wlan = network.WLAN(network.STA_IF)


def mqtt_pub(topic, payload, retain=False, qos=0):
    if client is None:
        return
    try:
        client.publish(topic.encode(), str(payload).encode(), retain=retain, qos=qos)
    except Exception as e:
        print("[MQTT] Publish error:", e)


def read_soil_median_pct():
    samples = []
    for _ in range(5):
        samples.append(soil_adc.read())
        time.sleep_ms(15)
    samples.sort()
    raw = samples[2]
    pct = int(round((raw / 4095.0) * 100.0))
    return max(0, min(100, pct))


def set_pump(on, publish=True):
    global pump_on, pump_started_ms
    pump_on = bool(on)
    pump_relay.value(1 if pump_on else 0)
    if pump_on:
        pump_started_ms = time.ticks_ms()
    if publish:
        mqtt_pub(f"home/{ROOM}/pump/status", "1" if pump_on else "0", retain=True, qos=1)


def on_message(topic_b, msg_b):
    global pump_mode
    topic = topic_b.decode()
    msg = msg_b.decode().strip()

    if topic == f"home/{ROOM}/pump/set":
        cmd = msg.upper()
        if cmd == "AUTO":
            pump_mode = "AUTO"
        elif cmd in ("ON", "OFF"):
            pump_mode = "MANUAL"
            set_pump(cmd == "ON")

    elif topic == "home/config/thresholds":
        try:
            data = json.loads(msg)
            for k in ("soilLow", "soilHigh", "maxPumpRunSec"):
                if k in data:
                    thresholds[k] = float(data[k])
        except Exception:
            pass


def ensure_wifi():
    if wlan.isconnected():
        return True
    wlan.active(True)
    wlan.connect(WIFI_SSID, WIFI_PASS)
    for _ in range(25):
        if wlan.isconnected():
            return True
        time.sleep_ms(200)
    return False


def connect_mqtt():
    global client
    if MQTTClient is None or not ensure_wifi():
        return False
    try:
        c = MQTTClient(f"wokwi-{NODE_ID}", MQTT_HOST, MQTT_PORT, MQTT_USER, MQTT_PASS, keepalive=30)
        c.set_callback(on_message)
        c.set_last_will(f"home/{NODE_ID}/online".encode(), b"offline", retain=True, qos=1)
        c.connect()
        c.subscribe(f"home/{ROOM}/pump/set".encode(), qos=1)
        c.subscribe(b"home/config/thresholds", qos=1)
        c.publish(f"home/{NODE_ID}/online".encode(), b"online", retain=True, qos=1)
        client = c
        set_pump(pump_on, publish=True)
        return True
    except Exception as e:
        print("[MQTT] Connect failed (offline mode):", e)
        client = None
        return False


# ----------------------------- Main Loop ---------------------------------
set_pump(False, publish=False)
connect_mqtt()
start_ms = time.ticks_ms()

while True:
    now = time.ticks_ms()

    if client is not None:
        try:
            client.check_msg()
        except Exception:
            client = None
    elif time.ticks_diff(now, last_reconnect_ms) > 10000:
        last_reconnect_ms = now
        connect_mqtt()

    # Safety cutoff: prevent runaway continuous pumping
    if pump_on and time.ticks_diff(now, pump_started_ms) >= int(thresholds["maxPumpRunSec"] * 1000):
        print("[N6] Safety cutoff triggered! Shutting off pump.")
        set_pump(False)
        pump_mode = "MANUAL"

    # Poll soil moisture every 3s for responsive Wokwi sim (median of 5 samples)
    if time.ticks_diff(now, last_soil_ms) > 3000 or last_soil_ms == 0:
        last_soil_ms = now
        pct = read_soil_median_pct()
        print(f"[N6] Soil moisture: {pct}%")
        mqtt_pub(f"home/{ROOM}/moisture", pct)
        if pump_mode == "AUTO":
            if not pump_on and pct < thresholds["soilLow"]:
                set_pump(True)
            elif pump_on and pct >= thresholds["soilHigh"]:
                set_pump(False)

    # Diagnostics (reflects logical 1-hop mesh bridge via N3)
    if time.ticks_diff(now, last_diag_ms) > 30000:
        last_diag_ms = now
        rssi = wlan.status("rssi") if wlan.isconnected() else -99
        mqtt_pub(f"home/{NODE_ID}/diag", json.dumps({
            "uptime": time.ticks_diff(now, start_ms) // 1000,
            "rssi": rssi,
            "freeHeap": gc.mem_free(),
            "meshHops": 1,
            "viaNode": "N3",
        }))

    time.sleep_ms(30)
