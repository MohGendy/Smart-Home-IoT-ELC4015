# Node 1 (N1) — Entryway | ESP32 MicroPython (Wokwi)
# Features: Doorbell chime, Wall switch, LDR auto-light, Servo lock (auto-relock 10s), HMAC verification
import gc
import time
import json
import network
import hashlib
import binascii
from machine import Pin, PWM

try:
    from umqtt.simple import MQTTClient
except ImportError:
    MQTTClient = None

# ----------------------------- Configuration -----------------------------
WIFI_SSID = "Wokwi-GUEST"
WIFI_PASS = ""
MQTT_HOST = "broker.hivemq.com"  # Use LAN IP / host.wokwi.internal with Wokwi IoT Gateway
MQTT_PORT = 1883
MQTT_USER = None
MQTT_PASS = None

NODE_ID = "n1"
ROOM = "entry"
SECURITY_MODE = "sim"  # "sim" or "hardened"
DOOR_HMAC_SECRET = b"smart-home-dev-secret-change-me"
AUTO_RELOCK_MS = 10000

# ----------------------------- Hardware Pins -----------------------------
btn_doorbell = Pin(12, Pin.IN, Pin.PULL_UP)   # S1 Doorbell button
btn_switch   = Pin(14, Pin.IN, Pin.PULL_UP)   # S2 Wall switch
ldr_do       = Pin(27, Pin.IN)                # S3 LDR DO (0=Dark, 1=Bright)
led_pin      = Pin(23, Pin.OUT)               # A3 Entryway LED
buzzer       = PWM(Pin(19))                   # A2 Indoor chime buzzer
buzzer.duty(0)
servo        = PWM(Pin(18), freq=50)          # A1 Deadbolt servo (0° locked / 90° unlocked)

# ----------------------------- State -------------------------------------
led_mode = "AUTO"
led_on = False
door_unlocked = False
door_unlock_ms = 0
last_bell_ms = 0
last_switch_ms = 0
last_ldr_ms = 0
last_diag_ms = 0
last_reconnect_ms = 0
seen_nonces = {}

client = None
wlan = network.WLAN(network.STA_IF)


def set_servo_angle(angle):
    # ESP32 50Hz PWM: 0° ~ duty 26 (~0.5ms), 90° ~ duty 77 (~1.5ms)
    duty = int(26 + (angle / 180.0) * 102)
    servo.duty(duty)


def chime_doorbell():
    buzzer.freq(988)
    buzzer.duty(512)
    time.sleep_ms(120)
    buzzer.freq(784)
    time.sleep_ms(180)
    buzzer.duty(0)


def set_led(on, publish=True):
    global led_on
    led_on = bool(on)
    led_pin.value(1 if led_on else 0)
    if publish:
        mqtt_pub(f"home/{ROOM}/led/status", "1" if led_on else "0", retain=True, qos=1)


def set_door(unlocked, publish=True):
    global door_unlocked, door_unlock_ms
    door_unlocked = bool(unlocked)
    set_servo_angle(90 if door_unlocked else 0)
    if door_unlocked:
        door_unlock_ms = time.ticks_ms()
    if publish:
        mqtt_pub(f"home/{ROOM}/door/status", "1" if door_unlocked else "0", retain=True, qos=1)


def hmac_sha256_hex(key, msg):
    # Pure MicroPython RFC 2104 HMAC-SHA256 (avoids missing `hmac` module on ESP32)
    block_size = 64
    if len(key) > block_size:
        key = hashlib.sha256(key).digest()
    if len(key) < block_size:
        key = key + b"\x00" * (block_size - len(key))
    o_key_pad = bytes(b ^ 0x5C for b in key)
    i_key_pad = bytes(b ^ 0x36 for b in key)
    inner = hashlib.sha256(i_key_pad + msg).digest()
    outer = hashlib.sha256(o_key_pad + inner).digest()
    return binascii.hexlify(outer).decode()


def verify_door_hmac(payload):
    if SECURITY_MODE != "hardened":
        return True
    try:
        cmd = payload["cmd"]
        nonce = str(payload["nonce"])
        ts = int(payload["ts"])
        sig = str(payload["hmac"])
    except Exception:
        return False

    now = int(time.time())
    if abs(now - ts) > 10:
        return False
    if nonce in seen_nonces:
        return False

    msg = f"{cmd}:{nonce}:{ts}".encode()
    expected = hmac_sha256_hex(DOOR_HMAC_SECRET, msg)
    if expected != sig:
        return False

    seen_nonces[nonce] = time.ticks_ms()
    return True


def mqtt_pub(topic, payload, retain=False, qos=0):
    if client is None:
        return
    try:
        client.publish(topic.encode(), str(payload).encode(), retain=retain, qos=qos)
    except Exception as e:
        print("[MQTT] Publish error:", e)


def on_message(topic_b, msg_b):
    global led_mode
    topic = topic_b.decode()
    msg = msg_b.decode().strip()
    print(f"[MQTT RX] {topic} => {msg}")

    if topic == f"home/{ROOM}/led/set":
        cmd = msg.upper()
        if cmd == "AUTO":
            led_mode = "AUTO"
            set_led(ldr_do.value() == 0)
        elif cmd == "ON":
            led_mode = "MANUAL"
            set_led(True)
        elif cmd == "OFF":
            led_mode = "MANUAL"
            set_led(False)

    elif topic == f"home/{ROOM}/door/set":
        try:
            data = json.loads(msg)
        except Exception:
            print("[DOOR] Invalid JSON payload")
            return
        if not verify_door_hmac(data):
            print("[DOOR] Security verification FAILED")
            return
        cmd = str(data.get("cmd", "")).upper()
        if cmd == "UNLOCK":
            print("[DOOR] Unlocked! Auto-relock in 10s.")
            set_door(True)
        elif cmd == "LOCK":
            print("[DOOR] Locked.")
            set_door(False)


def ensure_wifi():
    if wlan.isconnected():
        return True
    wlan.active(True)
    wlan.connect(WIFI_SSID, WIFI_PASS)
    print(f"[WiFi] Connecting to {WIFI_SSID} ...")
    for _ in range(25):
        if wlan.isconnected():
            print("[WiFi] Connected:", wlan.ifconfig())
            return True
        time.sleep_ms(200)
    return False


def connect_mqtt():
    global client
    if MQTTClient is None or not ensure_wifi():
        return False
    try:
        c = MQTTClient(
            client_id=f"wokwi-{NODE_ID}",
            server=MQTT_HOST,
            port=MQTT_PORT,
            user=MQTT_USER,
            password=MQTT_PASS,
            keepalive=30,
        )
        c.set_callback(on_message)
        c.set_last_will(f"home/{NODE_ID}/online".encode(), b"offline", retain=True, qos=1)
        c.connect()
        c.subscribe(f"home/{ROOM}/led/set".encode(), qos=1)
        c.subscribe(f"home/{ROOM}/door/set".encode(), qos=1)
        c.publish(f"home/{NODE_ID}/online".encode(), b"online", retain=True, qos=1)
        client = c
        set_led(led_on, publish=True)
        set_door(door_unlocked, publish=True)
        print("[MQTT] Connected to", MQTT_HOST)
        return True
    except Exception as e:
        print("[MQTT] Connect failed (running offline):", e)
        client = None
        return False


# ----------------------------- Main Loop ---------------------------------
set_door(False, publish=False)
set_led(False, publish=False)
connect_mqtt()
start_ms = time.ticks_ms()

while True:
    now = time.ticks_ms()

    # Keep MQTT alive or retry every 10s
    if client is not None:
        try:
            client.check_msg()
        except Exception:
            client = None
    elif time.ticks_diff(now, last_reconnect_ms) > 10000:
        last_reconnect_ms = now
        connect_mqtt()

    # S1 Doorbell button (active low + 50ms debounce)
    if btn_doorbell.value() == 0 and time.ticks_diff(now, last_bell_ms) > 400:
        last_bell_ms = now
        print("[N1] Doorbell pressed!")
        chime_doorbell()
        mqtt_pub(f"home/{ROOM}/doorbell", "1", qos=1)

    # S2 Wall switch toggle (active low + debounce)
    if btn_switch.value() == 0 and time.ticks_diff(now, last_switch_ms) > 350:
        last_switch_ms = now
        led_mode = "MANUAL"
        set_led(not led_on)
        print("[N1] Wall switch toggled LED ->", led_on)

    # S3 LDR polling every 2s (fast for Wokwi sim)
    if time.ticks_diff(now, last_ldr_ms) > 2000:
        last_ldr_ms = now
        bright = 1 if ldr_do.value() == 1 else 0
        mqtt_pub(f"home/{ROOM}/light", bright)
        if led_mode == "AUTO":
            desired = bright == 0
            if desired != led_on:
                set_led(desired)

    # Auto-relock deadbolt after 10s
    if door_unlocked and time.ticks_diff(now, door_unlock_ms) >= AUTO_RELOCK_MS:
        print("[N1] Auto-relocking front door.")
        set_door(False)

    # Periodic diagnostics every 30s in sim
    if time.ticks_diff(now, last_diag_ms) > 30000:
        last_diag_ms = now
        rssi = wlan.status("rssi") if wlan.isconnected() else -99
        diag = {
            "uptime": time.ticks_diff(now, start_ms) // 1000,
            "rssi": rssi,
            "freeHeap": gc.mem_free(),
            "meshHops": 0,
        }
        mqtt_pub(f"home/{NODE_ID}/diag", json.dumps(diag))

    time.sleep_ms(30)
