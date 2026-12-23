# Node 3 (N3) — Kitchen Bridge | ESP32 MicroPython (Wokwi)
# Features: Highest-priority Flame Sensor -> Local Siren + Retained Fire Alert,
#           DHT22, LDR auto-light, Wall switch, Fan relay hysteresis, Logical Mesh Root
import gc
import time
import json
import network
import dht
from machine import Pin, PWM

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

NODE_ID = "n3"
ROOM = "kitchen"

thresholds = {"tempHigh": 28.0, "tempLow": 26.0}

# ----------------------------- Hardware Pins -----------------------------
btn_switch   = Pin(14, Pin.IN, Pin.PULL_UP)   # S2 Wall switch
ldr_do       = Pin(27, Pin.IN)                # S3 LDR DO
sensor_dht   = dht.DHT22(Pin(15))             # S4 DHT22
flame_switch = Pin(32, Pin.IN, Pin.PULL_UP)   # S5 Simulated IR flame sensor (LOW = FIRE)
led_pin      = Pin(23, Pin.OUT)               # A3 Kitchen LED
fan_relay    = Pin(26, Pin.OUT)               # A4 Fan Relay
siren        = PWM(Pin(19))                   # A5 Local fire siren
siren.duty(0)

# ----------------------------- State -------------------------------------
led_mode = "AUTO"
fan_mode = "AUTO"
led_on = False
fan_on = False
fire_active = False
last_switch_ms = 0
last_ldr_ms = 0
last_dht_ms = 0
last_flame_hb_ms = 0
last_siren_toggle_ms = 0
siren_high = False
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


def set_led(on, publish=True):
    global led_on
    led_on = bool(on)
    led_pin.value(1 if led_on else 0)
    if publish:
        mqtt_pub(f"home/{ROOM}/led/status", "1" if led_on else "0", retain=True, qos=1)


def set_fan(on, publish=True):
    global fan_on
    fan_on = bool(on)
    fan_relay.value(1 if fan_on else 0)
    if publish:
        mqtt_pub(f"home/{ROOM}/fan/status", "1" if fan_on else "0", retain=True, qos=1)


def update_siren(now):
    global last_siren_toggle_ms, siren_high
    if not fire_active:
        siren.duty(0)
        return
    if time.ticks_diff(now, last_siren_toggle_ms) > 350:
        last_siren_toggle_ms = now
        siren_high = not siren_high
        siren.freq(1200 if siren_high else 750)
        siren.duty(512)


def on_message(topic_b, msg_b):
    global led_mode, fan_mode
    topic = topic_b.decode()
    msg = msg_b.decode().strip()

    if topic == f"home/{ROOM}/led/set":
        cmd = msg.upper()
        if cmd == "AUTO":
            led_mode = "AUTO"
            set_led(ldr_do.value() == 0)
        elif cmd in ("ON", "OFF"):
            led_mode = "MANUAL"
            set_led(cmd == "ON")

    elif topic == f"home/{ROOM}/fan/set":
        cmd = msg.upper()
        if cmd == "AUTO":
            fan_mode = "AUTO"
        elif cmd in ("ON", "OFF"):
            fan_mode = "MANUAL"
            set_fan(cmd == "ON")

    elif topic == "home/config/thresholds":
        try:
            data = json.loads(msg)
            if "tempHigh" in data:
                thresholds["tempHigh"] = float(data["tempHigh"])
            if "tempLow" in data:
                thresholds["tempLow"] = float(data["tempLow"])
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
        c.subscribe(f"home/{ROOM}/led/set".encode(), qos=1)
        c.subscribe(f"home/{ROOM}/fan/set".encode(), qos=1)
        c.subscribe(b"home/config/thresholds", qos=1)
        c.publish(f"home/{NODE_ID}/online".encode(), b"online", retain=True, qos=1)
        client = c
        set_led(led_on, publish=True)
        set_fan(fan_on, publish=True)
        mqtt_pub(f"home/{ROOM}/fire", "1" if fire_active else "0", retain=True, qos=1)
        return True
    except Exception as e:
        print("[MQTT] Connect failed (offline mode):", e)
        client = None
        return False


# ----------------------------- Main Loop ---------------------------------
set_led(False, publish=False)
set_fan(False, publish=False)
connect_mqtt()
start_ms = time.ticks_ms()

while True:
    now = time.ticks_ms()

    # 1. HIGHEST PRIORITY: Fire Safety (local siren + retained MQTT)
    detected = flame_switch.value() == 0
    if detected != fire_active:
        fire_active = detected
        print("[N3 FIRE ALARM]" if fire_active else "[N3] Flame sensor SAFE")
        mqtt_pub(f"home/{ROOM}/fire", "1" if fire_active else "0", retain=True, qos=1)
        last_flame_hb_ms = now
    elif time.ticks_diff(now, last_flame_hb_ms) > 15000:
        last_flame_hb_ms = now
        mqtt_pub(f"home/{ROOM}/fire", "1" if fire_active else "0", retain=True, qos=1)
    update_siren(now)

    # 2. MQTT keepalive / reconnect
    if client is not None:
        try:
            client.check_msg()
        except Exception:
            client = None
    elif time.ticks_diff(now, last_reconnect_ms) > 10000:
        last_reconnect_ms = now
        connect_mqtt()

    # 3. Wall switch
    if btn_switch.value() == 0 and time.ticks_diff(now, last_switch_ms) > 350:
        last_switch_ms = now
        led_mode = "MANUAL"
        set_led(not led_on)

    # 4. LDR polling (every 2s for sim)
    if time.ticks_diff(now, last_ldr_ms) > 2000:
        last_ldr_ms = now
        bright = 1 if ldr_do.value() == 1 else 0
        mqtt_pub(f"home/{ROOM}/light", bright)
        if led_mode == "AUTO" and (bright == 0) != led_on:
            set_led(bright == 0)

    # 5. DHT22 polling (every 3s; DHT22 min interval is ~2s)
    if time.ticks_diff(now, last_dht_ms) > 3000:
        last_dht_ms = now
        try:
            sensor_dht.measure()
            temp = sensor_dht.temperature()
            hum = sensor_dht.humidity()
            mqtt_pub(f"home/{ROOM}/temp", f"{temp:.1f}")
            mqtt_pub(f"home/{ROOM}/humidity", f"{hum:.1f}")
            if fan_mode == "AUTO":
                if not fan_on and temp > thresholds["tempHigh"]:
                    set_fan(True)
                elif fan_on and temp < thresholds["tempLow"]:
                    set_fan(False)
        except Exception as e:
            print("[DHT22] Read error:", e)

    # 6. Diagnostics
    if time.ticks_diff(now, last_diag_ms) > 30000:
        last_diag_ms = now
        rssi = wlan.status("rssi") if wlan.isconnected() else -99
        mqtt_pub(f"home/{NODE_ID}/diag", json.dumps({
            "uptime": time.ticks_diff(now, start_ms) // 1000,
            "rssi": rssi,
            "freeHeap": gc.mem_free(),
            "meshHops": 0,
            "meshRole": "root",
        }))

    time.sleep_ms(30)
