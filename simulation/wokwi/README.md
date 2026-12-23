# Wokwi ESP32 MicroPython Simulations

Each folder under `simulation/wokwi/` is a **self-contained Wokwi project** targeting the **ESP32 DevKit v1** running **MicroPython**.

## How to Run a Node on Wokwi.com
1. Go to [https://wokwi.com](https://wokwi.com) and create a new **ESP32 → MicroPython** project.
2. Replace `main.py` with the contents of `simulation/wokwi/<node>/main.py`.
3. Switch to the `diagram.json` tab and replace it with `simulation/wokwi/<node>/diagram.json`.
4. Set `MQTT_HOST` at the top of `main.py`:
   - **Wokwi Cloud (`wokwi.com`):** Use a public MQTT test broker such as `broker.hivemq.com` (and set `MQTT_BRIDGE_URL=mqtt://broker.hivemq.com:1883` in your `.env` so your local Node.js backend bridges automatically!).
   - **VS Code Wokwi Extension + Private IoT Gateway:** You can keep `MQTT_HOST = "host.wokwi.internal"` or your PC's LAN IP to reach the embedded Aedes broker on port `1883` directly.
5. Click **Start Simulation**.

> **Note:** All Wokwi ESP32 MicroPython builds include `umqtt.simple` preinstalled. Every node works in **offline/degraded mode** even if MQTT is unreachable — test the buttons, LDR, flame switch, and soil potentiometer right inside the circuit!

## Node Hardware Mapping (Real → Wokwi)

| Node | Room | Real Hardware | Wokwi Simulated Part | GPIO |
| :--- | :--- | :--- | :--- | :--- |
| **N1** | Entryway | Doorbell Button (`S1`) | Pushbutton (green) | `GPIO 12` |
| **N1** | Entryway | Wall Switch (`S2`) | Pushbutton (blue) | `GPIO 14` |
| **N1** | Entryway | LDR Module (`S3`) | Photoresistor Sensor (DO) | `GPIO 27` |
| **N1** | Entryway | MG996R Servo (`A1`) | Servo Motor | `GPIO 18` |
| **N1** | Entryway | Piezo Buzzer (`A2`) | Buzzer | `GPIO 19` |
| **N1** | Entryway | Room LED (`A3`) | White LED + 220 Ω | `GPIO 23` |
| **N2/N4** | Living / Bedroom | Wall Switch (`S2`) | Pushbutton (blue) | `GPIO 14` |
| **N2/N4** | Living / Bedroom | LDR Module (`S3`) | Photoresistor Sensor (DO) | `GPIO 27` |
| **N2/N4** | Living / Bedroom | DHT22 (`S4`) | DHT22 Sensor | `GPIO 15` |
| **N2/N4** | Living / Bedroom | Cooling Fan Relay (`A4`) | Relay Module + Cyan LED | `GPIO 26` |
| **N2/N4** | Living / Bedroom | Room LED (`A3`) | White LED + 220 Ω | `GPIO 23` |
| **N3** | Kitchen Bridge | Same as N2 + Flame (`S5`) | Slide Switch (`SAFE`/`FIRE`) | `GPIO 32` |
| **N3** | Kitchen Bridge | Fire Alarm Buzzer (`A5`) | Buzzer | `GPIO 19` |
| **N5** | Bathroom | Same as N2 (Exhaust Fan) | Relay Module + Cyan LED | `GPIO 26` |
| **N6** | Garden | Soil Moisture v1.2 (`S6`) | Potentiometer (ADC) | `GPIO 34` |
| **N6** | Garden | Water Pump Relay (`A6`) | Relay Module + Blue LED | `GPIO 26` |
