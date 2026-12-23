# Smart Home & Automated Garden — Project Folder Structure

This project is organized into clearly separated layers: database schema (Laragon MySQL), unified Node.js backend (Aedes MQTT + Express + Socket.io), responsive web dashboard (MMI), Wokwi ESP32 MicroPython simulations, and a local software simulator for rapid end-to-end testing.

```text
IoT_Project/
├── .env.example                    # Environment variables template (Laragon MySQL, MQTT, PIN, security mode)
├── .gitignore                      # Ignores node_modules, .env, logs
├── package.json                    # Dependencies and npm scripts (start, dev, sim, init-db)
├── README.md                       # Step-by-step setup guide for Laragon, backend, dashboard, and Wokwi
│
├── docs/
│   ├── SPEC_REVISION.md            # Review of original specs and all suggested/adopted edits
│   └── PROJECT_STRUCTURE.md        # This folder structure reference
│
├── database/
│   └── schema.sql                  # Complete MySQL schema + seed data (compatible with Laragon phpMyAdmin/HeidiSQL)
│
├── backend/
│   ├── config.js                   # Loads .env settings and defaults
│   ├── db.js                       # MySQL2 connection pool + helper queries
│   ├── mqttBroker.js               # Embedded Aedes MQTT broker + auth/ACL + telemetry/status hooks
│   ├── security.js                 # PIN verification (bcrypt/plain fallback), HMAC-SHA256 signing, nonce check
│   ├── routineEngine.js            # Idempotent routine runner with 200 ms relay stagger
│   └── server.js                   # Entry point: HTTP server, Express REST API, Socket.io, Aedes startup
│
├── public/                         # Frontend Web Dashboard (served by Express)
│   ├── index.html                  # Main dashboard markup (6 zone cards, alerts, modals, charts)
│   ├── styles.css                  # Responsive dark-glass UI styling, status badges, emergency banner
│   └── app.js                      # Socket.io live client, REST calls, Chart.js trends, Web Audio fire alarm
│
├── scripts/
│   ├── init-db.js                  # Optional CLI script to run database/schema.sql against Laragon MySQL
│   └── sim_nodes.js                # Local software simulator for all 6 nodes (N1–N6) over MQTT
│
└── simulation/
    └── wokwi/
        ├── README.md               # How to run each node in Wokwi + pinouts + broker connectivity guide
        ├── n1_entry/               # Node 1 — Entryway (Doorbell, Wall Switch, LDR, Servo Lock, Buzzer, LED)
        │   ├── main.py             # MicroPython firmware for ESP32
        │   ├── diagram.json        # Wokwi circuit schematic
        │   └── wokwi.toml          # Wokwi CLI / VS Code config
        ├── n2_living/              # Node 2 — Living Room (Wall Switch, LDR, DHT22, Fan Relay, LED)
        │   ├── main.py
        │   ├── diagram.json
        │   └── wokwi.toml
        ├── n3_kitchen/             # Node 3 — Kitchen Bridge (Flame Switch, DHT22, LDR, Fan Relay, Alarm, LED)
        │   ├── main.py
        │   ├── diagram.json
        │   └── wokwi.toml
        ├── n4_bedroom/             # Node 4 — Bedroom (Wall Switch, LDR, DHT22, Fan Relay, LED)
        │   ├── main.py
        │   ├── diagram.json
        │   └── wokwi.toml
        ├── n5_bathroom/            # Node 5 — Bathroom (Wall Switch, LDR, DHT22, Exhaust Fan Relay, LED)
        │   ├── main.py
        │   ├── diagram.json
        │   └── wokwi.toml
        └── n6_garden/              # Node 6 — Outdoor Garden (Soil Potentiometer, Pump Relay, LED)
            ├── main.py
            ├── diagram.json
            └── wokwi.toml
```

## Layer Responsibilities

| Layer | Folder | Key Tech |
| :--- | :--- | :--- |
| **Database** | `database/` | MySQL 8 / MariaDB via **Laragon** |
| **MQTT + API + Realtime** | `backend/` | Node.js, **Aedes**, **Express**, **Socket.io**, **mysql2** |
| **Dashboard (MMI)** | `public/` | HTML5, CSS3, Vanilla JS, **Chart.js**, **Socket.io client**, Web Audio API |
| **Hardware Simulation** | `simulation/wokwi/` | **ESP32 DevKit v1** running **MicroPython** (`umqtt.simple`) |
| **Software Simulation** | `scripts/sim_nodes.js` | Node.js `mqtt` client simulating all 6 rooms against `127.0.0.1:1883` |
