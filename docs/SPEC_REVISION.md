# Technical Specification Revision & Suggested Edits

This document reviews the original specification ([`technical_specifications_smart_home_garden.md`](file:///e:/uni/fourth/term1/IoT/project/code/md/technical_specifications_smart_home_garden.md)) and records the concrete edits adopted for this **Laragon (MySQL) + Node.js (Aedes/Express/Socket.io) + Wokwi (ESP32 MicroPython)** implementation.

---

## Summary of Suggested Edits

### 1. Hardware & Simulation Alignment (ESP32 + MicroPython)
| Original Spec | Issue | Adopted Revision |
| :--- | :--- | :--- |
| ESP8266EX for N1, N2, N4, N5, N6; ESP32 for N3 | Wokwi's MicroPython environment is best supported on **ESP32 DevKit v1**, and `painlessMesh` is an Arduino C++ library (unavailable in MicroPython and not natively routable across separate Wokwi browser tabs). | Standardize all **6 simulated nodes on ESP32 (MicroPython `main.py`)**. Keep the logical `N6 -> N3` mesh bridge represented in telemetry/diagnostics metadata (`viaNode: "N3"`, `meshHops: 1`), while connecting N6 directly to MQTT over `Wokwi-GUEST` in simulation. |
| Arduino APIs (`millis()`, `ESP.wdtEnable()`) | Not applicable to MicroPython. | Use `time.ticks_ms()` / `time.ticks_diff()` for non-blocking loops and `machine.WDT` (optional/configurable in Wokwi to avoid unintended resets while debugging). |
| Real sensors (capacitive soil moisture, IR flame, 220V relay fan, active buzzer) | Not all physical modules exist natively in Wokwi's component catalog. | Document Wokwi part mappings clearly: Potentiometer → soil moisture (ADC), Slide Switch → flame sensor (`SAFE`/`FIRE`), Photoresistor module → LDR, Relay + LED → AC fan / water pump, Servo → door lock, Buzzer → chime/alarm, DHT22 → DHT22. |

### 2. Database Schema Normalization (MySQL / Laragon)
| Original Spec | Issue | Adopted Revision |
| :--- | :--- | :--- |
| `devices.current_state` stores `ON`/`OFF`/`AUTO`/`LOCKED`/`UNLOCKED` | Mixes **control mode** (`AUTO` vs `MANUAL`) with **physical actuator state** (`ON`/`OFF`). Makes idempotent routine checks and UI badges ambiguous. | Split into `mode` (`ENUM('AUTO','MANUAL')`) and `current_state` (`VARCHAR(16)`: `ON`/`OFF`/`LOCKED`/`UNLOCKED`), plus `name` (friendly label), `updated_at`, and `UNIQUE KEY (room, device_type)`. |
| `routine_actions` holds `routine_name` directly | Denormalized; editing or renaming a routine risks inconsistent rows across actions. | Add a parent `routines` table (`id`, `slug`, `name`, `description`, `icon`) and link `routine_actions.routine_id` as a foreign key (`ON DELETE CASCADE`). |
| `sensor_logs` indexes only `recorded_at` | Time-range queries filter by `room` and `sensor_type` as well as time. | Add composite index `idx_sensor_room_type_time (room, sensor_type, recorded_at)`. |
| `security_audit_logs` has no severity or room | The unified Recent Events panel needs consistent badge styling (`INFO`, `WARN`, `CRITICAL`) and optional room context. | Add `severity` (`ENUM('INFO','WARN','CRITICAL')`) and nullable `room` column. |
| No persistent config table for thresholds / PIN | Spec references dynamic `home/config/thresholds` and bcrypt PIN checks without storing them. | Add `system_settings` table for thresholds (`tempHigh`, `tempLow`, `bathHumHigh`, `bathHumLow`, `soilLow`, `soilHigh`, `maxPumpRunSec`) and keep `ADMIN_PIN` / `ADMIN_PIN_HASH` in `.env` (default simulation PIN: `1234`). |

### 3. Control Logic & Hysteresis Gaps
- **Missing Bathroom hysteresis lower bound:** Original spec specified `bathHumHigh: 75` without a turn-off threshold, which causes relay chattering near 75%. **Added `bathHumLow: 60`.**
- **Missing Garden pump safety cutoff duration:** Original spec required a safety cutoff without defining a limit. **Added `maxPumpRunSec: 30`** (auto-shuts off pump and logs a `WARN` event if exceeded).
- **Entryway (N1) UI card ambiguity:** Spec wrote "Temp/Humidity (if shown) or LDR status" even though N1 has no DHT22. **Removed Temp/Humidity from N1's card** so UI matches hardware exactly.
- **Node ID casing:** DB uses `N1`–`N6`; MQTT topics use lowercase `n1`–`n6`. Documented explicitly so topic parsing and DB lookups always normalize to uppercase for SQL and lowercase for MQTT.

### 4. Backend API & MQTT Broker Refinements
- **Missing CRUD endpoints referenced by UI:** Added:
  - `GET /api/routines` and `PUT /api/routines/:id` (so the Routine Manager modal can read and save changes).
  - `GET /api/events` (initial feed for the single Recent Events panel).
  - `GET /api/config/thresholds` and `PUT /api/config/thresholds` (publishes retained `home/config/thresholds`).
  - `POST /api/alarms/fire/ack` (logs fire alarm acknowledgment to `security_audit_logs`).
- **Aedes echo & loop prevention:** `aedes.on('publish', ...)` must ignore `$SYS/*` internal topics and never write `/set` command topics into `sensor_logs`.
- **Presence tracking:** Subscribe/hook `home/{n1..n6}/online` to update `devices.online` in MySQL and emit `node_presence` over Socket.io.
- **Security mode toggle:** Add `SECURITY_MODE=sim|hardened` in `.env`.
  - `sim`: Easy Wokwi & local testing (allows open MQTT connections, still validates PIN and logs audit trail, optionally signs door payload).
  - `hardened`: Enforces per-node MQTT auth, topic ACLs (blocking nodes from publishing to `.../set`), bcrypt PIN verification, and strict HMAC-SHA256 + nonce + 10 s timestamp verification on `home/entry/door/set`.
- **Standardized WebSocket layer:** Use **Socket.io** for built-in auto-reconnection and named events (`telemetry_update`, `device_status`, `fire_alarm`, `doorbell_ring`, `security_alert`, `node_presence`, `thresholds_update`, `event_log`).

### 5. Wokwi Networking Caveat (Important!)
Wokwi's cloud simulator (`Wokwi-GUEST` Wi-Fi) **cannot reach `127.0.0.1:1883` directly** on your PC. You have two clean options:
1. **Local Testing (Recommended for full-stack demo):** Run the included **Node.js Software Node Simulator** (`npm run sim`) which talks directly to Aedes on `127.0.0.1:1883` — zero tunneling required.
2. **Wokwi Cloud + Local Backend:** Either use **Wokwi Private IoT Gateway** (available via VS Code Wokwi extension) or bridge through a public test broker (e.g., `broker.hivemq.com:1883`) by setting `MQTT_HOST` in the ESP32 `main.py` and optionally enabling `MQTT_BRIDGE_URL` in `.env`.
