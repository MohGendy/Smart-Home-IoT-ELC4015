# Complete Simulation Architecture & Details — Smart Home & Automated Garden

This document describes **every component of the simulation environment** for the 6-node Smart Home & Automated Garden IoT system: **Laragon (MySQL)**, the **local Node.js backend** (Aedes MQTT + Express + Socket.io), the **web dashboard**, **Wokwi ESP32 MicroPython node simulations**, **hardware/feature replacements**, the **private TCP tunnel** connecting Wokwi to the laptop broker, and the **local software simulator**.

---

## 1. End-to-End Simulation Architecture

```mermaid
flowchart LR
  subgraph Laptop["Local Laptop (Windows)"]
    DB["Laragon MySQL<br/>127.0.0.1:3306<br/>smart_home_garden"]
    subgraph Backend["Node.js backend/server.js"]
      API["Express REST API<br/>:3000"]
      WS["Socket.io Server<br/>:3000"]
      MQTT["Embedded Aedes<br/>MQTT Broker :1883"]
    end
    UI["Web Dashboard (Browser)<br/>http://localhost:3000"]
    SIM["Local Node Simulator<br/>scripts/sim_nodes.js"]
  end

  TUN["Private TCP Tunnel<br/>(Pinggy SSH)"]

  subgraph Wokwi["Wokwi Cloud Simulator (Wokwi-GUEST)"]
    N1["N1 Entryway<br/>ESP32 MicroPython"]
    N2["N2 Living Room<br/>ESP32 MicroPython"]
    N3["N3 Kitchen Bridge<br/>ESP32 MicroPython"]
    N4["N4 Bedroom<br/>ESP32 MicroPython"]
    N5["N5 Bathroom<br/>ESP32 MicroPython"]
    N6["N6 Garden<br/>ESP32 MicroPython"]
  end

  DB <--> Backend
  API <--> UI
  WS <--> UI
  SIM <-->|"mqtt://127.0.0.1:1883"| MQTT
  MQTT <-->|"tcp://*.a.pinggy.link:PORT"| TUN
  TUN <--> N1 & N2 & N3 & N4 & N5 & N6
```

---

## 2. Database Layer — Laragon (MySQL)

### Connection Defaults (`.env`)
| Variable | Default (Laragon) | Notes |
| :--- | :--- | :--- |
| `DB_HOST` | `127.0.0.1` | Local loopback |
| `DB_PORT` | `3306` | Default Laragon MySQL port |
| `DB_USER` | `root` | Default Laragon user |
| `DB_PASSWORD` | *(empty)* | Blank by default in Laragon |
| `DB_NAME` | `smart_home_garden` | Auto-created by `schema.sql` |

> The connection pool in [`backend/db.js`](../backend/db.js) uses `connectTimeout: 2500` so the Node.js server still starts quickly on ports `1883` and `3000` even if Laragon MySQL is temporarily stopped.

### Initialization
1. Open **Laragon** and click **Start All** (or start **MySQL**).
2. Import [`database/schema.sql`](../database/schema.sql) via **HeidiSQL** / **phpMyAdmin**, **or** run:
   ```bash
   npm run init-db
   ```
   (`scripts/init-db.js` executes `database/schema.sql` with `multipleStatements: true`.)

### Tables & Purpose
| Table | Purpose | Key Design Details |
| :--- | :--- | :--- |
| `devices` | Latest actuator states, mode, and node online status (`N1`–`N6`) | Splits `mode` (`AUTO`/`MANUAL`) from `current_state` (`ON`/`OFF`/`LOCKED`/`UNLOCKED`); `UNIQUE KEY (room, device_type)`. |
| `sensor_logs` | Time-series telemetry for 24h & 7d Chart.js graphs | Composite index `idx_sensor_room_type_time (room, sensor_type, recorded_at)` for fast chart queries. |
| `routines` | Parent table for multi-device scenes | Seeded with `Sleep Routine`, `Away Routine`, `Guest Mode`. |
| `routine_actions` | Ordered actions per routine | Foreign keys to `routines.id` (`ON DELETE CASCADE`) and `devices.id`. |
| `security_audit_logs` | Alarms, doorbell rings, door unlocks, failed PINs, routine runs, config updates | Includes `severity` (`INFO`/`WARN`/`CRITICAL`) and nullable `room`. |
| `system_settings` | Persisted automation thresholds synced to MQTT retained topic `home/config/thresholds` | Defaults: `tempHigh=28`, `tempLow=26`, `bathHumHigh=75`, `bathHumLow=60`, `soilLow=25`, `soilHigh=60`, `maxPumpRunSec=30`. |

### Data Retention
- Expected real-world volume: ~160,000 rows/day (~10 MB/day raw).
- Manual/scheduled pruning query included in `schema.sql`:
  ```sql
  DELETE FROM sensor_logs WHERE recorded_at < (NOW() - INTERVAL 30 DAY);
  ```

---

## 3. Local Laptop Backend (`backend/server.js`)

All backend services run inside a **single Node.js process** on your laptop so the MQTT broker, REST API, Routine Engine, and Socket.io server share live state cleanly.

### Modules
| File | Responsibility |
| :--- | :--- |
| [`backend/config.js`](../backend/config.js) | Loads `.env` values, defaults, security mode, and default thresholds. |
| [`backend/db.js`](../backend/db.js) | `mysql2/promise` pool and parameterized query helpers. |
| [`backend/mqttBroker.js`](../backend/mqttBroker.js) | Embedded **Aedes** MQTT broker on TCP port `1883`, validation, auth/ACL hooks, optional external bridge (`MQTT_BRIDGE_URL`). |
| [`backend/security.js`](../backend/security.js) | Admin PIN verification (`bcrypt` hash or timing-safe plaintext fallback in sim), HMAC-SHA256 signing, nonce + 10 s replay protection. |
| [`backend/routineEngine.js`](../backend/routineEngine.js) | Idempotent scene dispatcher (skips already-matched devices) with **200 ms relay stagger** between consecutive commands. |
| [`backend/server.js`](../backend/server.js) | Express REST API, Socket.io server, static dashboard host (`public/`), bootstrap. |

### 3.1 Embedded Aedes MQTT Broker (`:1883`)
- Bound to `0.0.0.0:1883` so both local clients (`127.0.0.1`) and LAN/tunnel clients can connect.
- **Loop prevention:** `aedes.on('publish', ...)` ignores `$SYS/*`, `.../set`, and `home/config/*` when writing telemetry.
- **Range validation:** Rejects `NaN` and out-of-range readings (`temp`: −20 to 85 °C, `humidity`/`moisture`: 0 to 100%, `light`/`fire`/`doorbell`: `0` or `1`).
- **Presence tracking:** `home/{n1..n6}/online` (retained + LWT) updates `devices.online` in MySQL and broadcasts `node_presence`.
- **Security modes (`SECURITY_MODE` in `.env`):**
  - `sim` *(default)*: Allows open MQTT connections for easy Wokwi/local testing while still verifying the Admin PIN and logging security events.
  - `hardened`: Enforces `authenticate` (per-node `MQTT_NODE_USERNAME`/`MQTT_NODE_PASSWORD`) and `authorizePublish` ACLs (blocks nodes from publishing to `.../set` or `home/config/*`).

### 3.2 MQTT Topic Contract
| Topic | Direction | QoS | Retain | Payload |
| :--- | :--- | :-: | :-: | :--- |
| `home/{living\|kitchen\|bedroom\|bathroom}/temp` | Node → Broker | 0 | No | Float ASCII (e.g., `24.6`) every 10 s |
| `home/{living\|kitchen\|bedroom\|bathroom}/humidity` | Node → Broker | 0 | No | Float ASCII (e.g., `55.2`) every 10 s |
| `home/{entry\|living\|kitchen\|bedroom\|bathroom}/light` | Node → Broker | 0 | No | `0` (Dark) / `1` (Bright) every 5 s |
| `home/garden/moisture` | N6 → Broker | 0 | No | Int `0–100` (%) every 30 s |
| `home/kitchen/fire` | N3 → Broker | 1 | Yes | `0` (Safe) / `1` (Fire), event + 30 s heartbeat |
| `home/entry/doorbell` | N1 → Broker | 1 | No | `1` (Pressed), event-driven |
| `home/{room}/{led\|fan\|pump}/set` | Broker → Node | 1 | No | `ON` / `OFF` / `AUTO` |
| `home/{room}/{led\|fan\|pump}/status` | Node → Broker | 1 | Yes | `0` (OFF) / `1` (ON) |
| `home/entry/door/set` | Broker → N1 | 1 | No | JSON: `{"cmd":"UNLOCK","nonce":"...","ts":...,"hmac":"..."}` |
| `home/entry/door/status` | N1 → Broker | 1 | Yes | `0` (Locked) / `1` (Unlocked) |
| `home/config/thresholds` | Broker → Nodes | 1 | Yes | JSON with all 7 threshold keys |
| `home/{n1..n6}/online` | Node (LWT) → Broker | 1 | Yes | `online` / `offline` |
| `home/{n1..n6}/diag` | Node → Broker | 0 | No | JSON (`uptime`, `rssi`, `freeHeap`, `meshHops`) |

### 3.3 Express REST API (`http://localhost:3000`)
| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/health` | Checks DB connectivity & active `securityMode`. |
| `GET /api/devices` | All devices, latest sensor readings, and `fireActive` state. |
| `POST /api/devices/:room/:device/set` | Sets `led`, `fan`, or `pump` to `ON`, `OFF`, or `AUTO`. |
| `POST /api/door/unlock` | Verifies Admin PIN (default `1234`), logs audit event, signs HMAC-SHA256 command, publishes to `home/entry/door/set`. |
| `POST /api/door/lock` | Signs & publishes `LOCK` command to `home/entry/door/set`. |
| `POST /api/alarms/fire/ack` | Records fire alarm acknowledgment in `security_audit_logs`. |
| `GET /api/history/:room?range=24h\|7d` | Time-series data from `sensor_logs` for Chart.js. |
| `GET /api/events?limit=30` | Recent entries for the single Recent Events sidebar. |
| `GET /api/config/thresholds` | Returns persisted automation thresholds. |
| `PUT /api/config/thresholds` | Saves thresholds to MySQL and publishes retained `home/config/thresholds`. |
| `GET /api/routines` | Lists all routines and ordered actions. |
| `PUT /api/routines/:id` | Updates routine actions in a DB transaction. |
| `POST /api/routines/:id/run` | Executes routine idempotently with 200 ms relay stagger. |

### 3.4 Socket.io Real-Time Events
- `connected`, `telemetry_update`, `device_status`, `node_presence`, `node_diag`, `fire_alarm`, `doorbell_ring`, `security_alert`, `event_log`, `thresholds_update`.

---

## 4. Web Dashboard (MMI) — Simulation Features

Served from [`public/`](../public/) at `http://localhost:3000`:
- **Light, icon-first layout** with color-coded room headers and custom inline SVG room/actuator icons.
- **6 hardware-accurate zone cards:**
  - `Entryway (N1)`: LDR (`DARK`/`BRIGHT`), Door Lock (`LOCKED`/`UNLOCKED` + PIN modal), Light.
  - `Living Room (N2)` & `Bedroom (N4)`: Temp, Humidity, Light, Fan, Light.
  - `Kitchen Bridge (N3)`: Temp, Humidity, Flame status, Fan, Light; turns crimson red inline with flickering flame + **Acknowledge & Silence** button when fire is active.
  - `Bathroom (N5)`: Temp, Humidity with `HIGH` badge when `> bathHumHigh`, Light, Exhaust Fan, Light.
  - `Garden (N6)`: Semi-circular SVG soil moisture gauge with `DRY` badge when `< soilLow`, Water Pump.
- **Sliding toggle animations:** Smooth CSS `::before` sliding pill transition on all `ON` / `OFF` / `AUTO` and `24h` / `7d` toggles.
- **Single Recent Events sidebar:** One chronological feed on the right side (no duplicate panel).
- **Quick Actions:** Full-width colored buttons for **Sleep Routine**, **Away Routine**, and **Guest Mode**, plus a **Routine Manager** modal.
- **Favicon & Alerts:**
  - Inline SVG smart-home favicon (alternates with a red flame favicon and flashing tab title during fire alarms).
  - **Fire Alarm:** Web Audio sawtooth siren + persistent desktop/OS notification (`requireInteraction: true`) + toast + inline Kitchen override.
  - **Doorbell:** Web Audio two-tone *"ding-dong"* chime (`E5` → `C5`) + desktop/OS notification + toast + 3× blue pulse animation on Entryway card.
- **Historical Trends:** Chart.js 24h / 7d line graph with room selector (refreshes every 30 s).

---

## 5. Hardware & Feature Replacements (Real Design → Wokwi Simulation)

Because Wokwi runs in a browser/VM with a specific component library and MicroPython firmware, the following replacements are used to preserve **100% of the functional logic**:

| Real-World Component / Feature | Simulation Replacement | Reason & How Logic Is Preserved |
| :--- | :--- | :--- |
| **ESP8266EX (NodeMCU v1.0)** on N1, N2, N4, N5, N6 | **ESP32 DevKit v1 (`board-esp32-devkit-c-v4`)** | Best-supported MicroPython target in Wokwi with more GPIOs and built-in `umqtt.simple`. |
| **`painlessMesh` wireless mesh** (N6 → N3 bridge) | **Direct MQTT over `Wokwi-GUEST` Wi-Fi** | `painlessMesh` is Arduino C++-only and cannot route peer-to-peer across separate Wokwi tabs. Logical bridge topology is preserved via diagnostics metadata (`"meshHops": 1, "viaNode": "N3"` on N6 and `"meshRole": "root"` on N3). |
| **Capacitive Soil Moisture Sensor v1.2** (`A0`) | **Potentiometer (`wokwi-potentiometer`)** on ADC `GPIO 34` | Not a native Wokwi part. Knob rotates 0–4095 raw ADC → median of 5 samples mapped to `0–100%`. |
| **YG1006 / KY-026 IR Flame Sensor** | **Slide Switch (`wokwi-slide-switch`)** on `GPIO 32` (`INPUT_PULLUP`) | Simulates digital flame output cleanly (`LOW = FIRE`, `HIGH = SAFE`) for deterministic testing. |
| **220 V AC Cooling / Exhaust Fans** | **Relay Module (`wokwi-relay-module`) + Cyan LED** | Wokwi has no AC mains fan load; relay click + LED visually confirm switching. |
| **3–6 V DC Submersible Water Pump** | **Relay Module + Blue LED** | Same relay switching and safety cutoff logic (`maxPumpRunSec = 30`). |
| **MG996R High-Torque Servo** | **Standard `wokwi-servo`** on `GPIO 18` (50 Hz PWM) | Same `0°` (locked) / `90°` (unlocked) angles + 10 s auto-relock. |
| **GL5528 LDR Module (LM393 DO)** | **`wokwi-photoresistor-sensor`** (DO pin on `GPIO 27`) | Same digital `0 = DARK`, `1 = BRIGHT` behavior. |
| **Omron B3F Doorbell & Wall Switch** | **`wokwi-pushbutton`** (`INPUT_PULLUP` + software debounce) | Active-low momentary press. |
| **KY-012 Active Piezo Buzzer** | **`wokwi-buzzer`** driven by PWM on `GPIO 19` | Plays doorbell chime on N1 and alternating two-tone fire siren on N3. |
| **Arduino `millis()` / `ESP.wdtEnable()`** | **MicroPython `time.ticks_ms()` / `time.ticks_diff()`** | Non-blocking scheduling in MicroPython; `machine.WDT` is omitted in Wokwi to avoid unintended resets while debugging. |
| **Real Home Wi-Fi Router** | **`Wokwi-GUEST`** (open virtual AP) | Built-in Wokwi virtual Wi-Fi for outbound internet access. |
| **TLS MQTTS (`:8883`) + Strict ACLs** | **Plain TCP (`:1883`) with `SECURITY_MODE=sim`** | Keeps initial Wokwi debugging simple; `hardened` mode is implemented in both `mqttBroker.js` and `n1_entry/main.py` for demo/grading. |

---

## 6. Wokwi Nodes Reference (`simulation/wokwi/`)

Every node folder contains a self-contained **`main.py`**, **`diagram.json`**, and **`wokwi.toml`** (MicroPython firmware with `umqtt.simple`, auto-reconnect, LWT, offline degraded mode, and 30 s `diag` publishing):

| Folder | Node | Key Pins (ESP32) | Autonomous Edge Logic (Works Offline) |
| :--- | :--- | :--- | :--- |
| `n1_entry/` | **N1** Entryway | `12` Doorbell, `14` Wall SW, `27` LDR DO, `18` Servo, `19` Buzzer, `23` LED | Doorbell → chime + `doorbell=1`; Wall SW → LED toggle; LDR → AUTO light; `door/set` → optional HMAC/nonce check → servo `90°` → **auto-relock to `0°` after 10 s**. |
| `n2_living/` | **N2** Living Room | `14` Wall SW, `27` LDR DO, `15` DHT22, `26` Fan Relay, `23` LED | LDR AUTO light; DHT22 every 10 s; Fan ON `> 28°C` / OFF `< 26°C`. |
| `n3_kitchen/` | **N3** Kitchen Bridge | Same as N2 + `32` Flame SW, `19` Siren | **Highest priority:** Flame `LOW` → local siren + retained `fire=1` (+ 30 s heartbeat); Fan hysteresis; `meshRole: "root"`. |
| `n4_bedroom/` | **N4** Bedroom | Same as N2 | Identical edge logic to N2 with `home/bedroom/...` prefix. |
| `n5_bathroom/` | **N5** Bathroom | Same as N2 | Exhaust fan ON `> 75% RH` / OFF `< 60% RH` (prevents relay chattering). |
| `n6_garden/` | **N6** Garden | `34` Soil Pot (ADC), `26` Pump Relay | Median of 5 ADC reads every 30 s; Pump ON `< 25%` / OFF `>= 60%`; **30 s runaway safety cutoff**; logs `meshHops: 1, viaNode: "N3"`. |

---

## 7. Private TCP Tunnel — Pinggy

Because Wokwi runs in the cloud (behind `Wokwi-GUEST`), it **cannot** reach `127.0.0.1:1883` on your laptop directly. This simulation uses a **Pinggy** SSH TCP tunnel (no extra software install required—uses Windows' built-in `ssh` client):

1. Make sure your laptop backend is running (`npm start`, Aedes listening on `0.0.0.0:1883`).
2. Open a separate PowerShell window and run:
   ```powershell
   ssh -p 443 -R0:127.0.0.1:1883 tcp@a.pinggy.io
   ```
3. Pinggy prints a temporary public TCP endpoint, for example:
   ```text
   tcp://abcde-123.a.pinggy.link:41234
   ```
4. Update the connection constants at the top of each Wokwi node's `main.py`:
   ```python
   MQTT_HOST = "abcde-123.a.pinggy.link"
   MQTT_PORT = 41234
   ```
5. Leave `MQTT_BRIDGE_URL=` empty in `.env` — Wokwi traffic flows **directly into your local Aedes broker**.

> **Note:** Pinggy's free URL and port change each time you restart the tunnel (and time out after ~60 min), so update `MQTT_HOST` and `MQTT_PORT` in each node's `main.py` when starting a new session.

---

## 8. Local Software Node Simulator (`scripts/sim_nodes.js`)

For instant end-to-end testing without opening 6 Wokwi tabs or setting up a tunnel:
```bash
npm run sim
```
It connects directly to `mqtt://127.0.0.1:1883`, simulates all 6 rooms every 5 s, respects `home/config/thresholds`, simulates 10 s door auto-relock, and supports interactive keyboard triggers:

| Key | Simulated Event |
| :-: | :--- |
| `b` | Ring Entryway Doorbell (`N1`) → chime + notification + card pulse |
| `f` | Toggle Kitchen Fire Alarm (`N3`) → siren + inline red card + notification |
| `d` | Drop Garden Soil Moisture to `18%` (triggers `AUTO` pump ON) |
| `s` | Set Garden Soil Moisture to `68%` (triggers `AUTO` pump OFF) |
| `q` | Mark all 6 nodes `offline` and exit cleanly |

---

## 9. Complete Demo Run Checklist

1. **Laragon:** Start MySQL.
2. **Database (first time only):** `npm run init-db` (creates `smart_home_garden` + seed data).
3. **Backend:** `npm start` (starts Aedes `:1883` + Dashboard/API `:3000`).
4. **Dashboard:** Open `http://localhost:3000` and click anywhere once to unlock browser audio & desktop notifications.
5. **Nodes:** Either run `npm run sim` (Terminal 2) **or** start your tunnel + run `n1_entry`–`n6_garden` in Wokwi.
6. **Verify features:**
   - Toggle `ON` / `OFF` / `AUTO` (smooth sliding pill animation).
   - Unlock Front Door with PIN `1234` (auto-relocks after 10 s, logged in `security_audit_logs`).
   - Run **Sleep / Away / Guest** routines (check idempotency + 200 ms stagger).
   - Trigger **Doorbell** (`b` or N1 button) and **Fire Alarm** (`f` or N3 slide switch).
   - Adjust thresholds in **Thresholds** modal and confirm nodes receive retained `home/config/thresholds`.

---

## 10. Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| `ECONNREFUSED 127.0.0.1:1883` in `npm run sim` | Backend isn't running yet | Run `npm start` first in Terminal 1. |
| `DB Could not connect to MySQL: ETIMEDOUT` | Laragon MySQL is stopped or wrong port/password | Start MySQL in Laragon and check `.env` (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`). |
| No audio / no OS notification on fire or doorbell | Browser autoplay/notification policy | Click once inside the dashboard tab and allow notifications when prompted. |
| Wokwi node prints `Connect failed (offline mode)` | Wrong `MQTT_HOST`/`MQTT_PORT`, stopped Pinggy tunnel, or Firewall | Confirm Pinggy is running, update `MQTT_HOST` and `MQTT_PORT` in `main.py`, and allow Node.js on TCP `1883`. |
