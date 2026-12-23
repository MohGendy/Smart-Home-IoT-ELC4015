# Smart Home & Automated Garden System (IoT Simulation)

A complete university IoT simulation stack using **Laragon (MySQL)**, a unified **Node.js backend (Aedes MQTT + Express + Socket.io)**, a real-time **Web Dashboard**, and **Wokwi ESP32 MicroPython** hardware simulations for all 6 nodes (`N1`–`N6`).

## Documentation
- **Spec Review & Edits:** [`docs/SPEC_REVISION.md`](docs/SPEC_REVISION.md)
- **Folder Structure:** [`docs/PROJECT_STRUCTURE.md`](docs/PROJECT_STRUCTURE.md)
- **Wokwi Hardware Guide:** [`simulation/wokwi/README.md`](simulation/wokwi/README.md)

## Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment
Copy `.env.example` to `.env`:
```powershell
Copy-Item .env.example .env
```
Laragon defaults (`127.0.0.1:3306`, user `root`, empty password) are already pre-filled.

### 3. Initialize MySQL Database (Laragon)
1. Start **Laragon** and ensure **MySQL** is running.
2. Either import [`database/schema.sql`](database/schema.sql) in **HeidiSQL / phpMyAdmin**, **or** run:
```bash
npm run init-db
```

### 4. Start the Backend & Dashboard
```bash
npm start
```
Open **[http://localhost:3000](http://localhost:3000)** in your browser.
- Embedded Aedes MQTT broker listens on port **`1883`**.
- Default Admin PIN for Front Door Unlock: **`1234`**.

### 5. Simulate the 6 Nodes
You have two options:
- **Option A — Instant Local Simulator (Recommended for live demo):**
  In a second terminal:
  ```bash
  npm run sim
  ```
  Interactive keys: `b` (Doorbell), `f` (Toggle Fire Alarm), `d` (Dry Soil), `s` (Wet Soil), `q` (Quit).
- **Option B — Wokwi ESP32 MicroPython Hardware Simulation:**
  Follow [`simulation/wokwi/README.md`](simulation/wokwi/README.md) to load any of `n1_entry`–`n6_garden` into Wokwi.
