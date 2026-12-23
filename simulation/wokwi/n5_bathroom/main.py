# Node 5 (N5) — Bathroom | ESP32 MicroPython (Wokwi)
# Features: DHT22 steam humidity control (Exhaust fan > 75% ON / < 60% OFF), LDR auto-light, Wall switch
import gc
import time
import json
import network
import dht
from machine import Pin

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

NODE_ID = "n5"
ROOM = "bathroom"

thresholds = {"bathHumHigh": 75.0, "bathHumLow": 60.0}

# ----------------------------- Hardware Pins -----------------------------
btn_switch = Pin(14, Pin.IN, Pin.PULL_UP)   # S2 Wall switch
ldr_do     = Pin(27, Pin.IN)                # S3 LDR DO
sensor_dht = dht.DHT22(Pin(15))             # S4 DHT22 (upper wall steam sensor)
led_pin    = Pin(23, Pin.OUT)               # A3 Bathroom LED
fan_relay  = Pin(26, Pin.OUT)               # A4 Exhaust Fan Relay

# ----------------------------- State -------------------------------------
led_mode = "AUTO"
fan_mode = "AUTO"
led_on = False
fan_on = False
last_switch_ms = 0
last_ldr_ms = 0
last_dht_ms = 0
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
            if "bathHumHigh" in data:
                thresholds["bathHumHigh"] = float(data["bathHumHigh"])
            if "bathHumLow" in data:
                thresholds["bathHumLow"] = float(data["bathHumLow"])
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

    if client is not None:
        try:
            client.check_msg()
        except Exception:
            client = None
    elif time.ticks_diff(now, last_reconnect_ms) > 10000:
        last_reconnect_ms = now
        connect_mqtt()

    if btn_switch.value() == 0 and time.ticks_diff(now, last_switch_ms) > 350:
        last_switch_ms = now
        led_mode = "MANUAL"
        set_led(not led_on)

    if time.ticks_diff(now, last_ldr_ms) > 5000:
        last_ldr_ms = now
        bright = 1 if ldr_do.value() == 1 else 0
        mqtt_pub(f"home/{ROOM}/light", bright)
        if led_mode == "AUTO" and (bright == 0) != led_on:
            set_led(bright == 0)

    if time.ticks_diff(now, last_dht_ms) > 10000:
        last_dht_ms = now
        try:
            sensor_dht.measure()
            temp = sensor_dht.temperature()
            hum = sensor_dht.humidity()
            mqtt_pub(f"home/{ROOM}/temp", f"{temp:.1f}")
            mqtt_pub(f"home/{ROOM}/humidity", f"{hum:.1f}")
            if fan_mode == "AUTO":
                if not fan_on and hum > thresholds["bathHumHigh"]:
                    set_fan(True)
                elif fan_on and hum < thresholds["bathHumLow"]:
                    set_fan(False)
        except Exception as e:
            print("[DHT22] Read error:", e)

    if time.ticks_diff(now, last_diag_ms) > 30000:
        last_diag_ms = now
        rssi = wlan.status("rssi") if wlan.isconnected() else -99
        mqtt_pub(f"home/{NODE_ID}/diag", json.dumps({
            "uptime": time.ticks_diff(now, start_ms) // 1000,
            "rssi": rssi,
            "freeHeap": gc.mem_free(),
            "meshHops": 0,
        }))

    time.sleep_ms(30)
