# Mars Rover Mission Control

A multiplayer Mars rover game in plain HTML, CSS, and JavaScript. Drive your rover with the mouse, collect samples, manage fuel, and race other players on the same map in real time.

No frameworks. No build step for the client. Real-time sync is handled by a small [PartyKit](https://www.partykit.io) server.

## Features

- **Shared Mars map** — starfield, dusty surface, craters, and rocks
- **Mouse-driven rovers** — smooth momentum-based movement
- **Multiplayer** — everyone on the same link sees each other's rovers live
- **Sample collection** — glowing dots add to your score
- **Fuel system** — passive regen at all times, bonus refuel from samples, brief 2–3s stall if you run dry
- **Golden samples** — spawn every 20–30 seconds, worth 10× points
- **2-minute rounds** — synced countdown, mission complete screen, auto-reset

## Tech stack

| Layer | Stack |
|-------|-------|
| Client | `index.html` + `app.js` + `<canvas>` |
| Sync | PartyKit WebSocket server (`party/server.ts`) |
| Hosting | Static files anywhere + PartyKit for realtime |

## Project structure

```
├── index.html          # UI, HUD, overlays
├── app.js              # Game loop, rendering, WebSocket client
├── party/
│   └── server.ts       # Authoritative game state (players, rounds, samples)
├── partykit.json       # PartyKit config
└── package.json        # PartyKit dev/deploy scripts
```

## Local development

### 1. Install dependencies

```bash
npm install
```

### 2. Start the PartyKit server

```bash
npm run dev
```

Runs on `http://localhost:1999`.

### 3. Serve the client

In a second terminal:

```bash
python3 -m http.server 8080
```

Open **http://localhost:8080**, enter your name, and play. Open multiple tabs or share the link to test multiplayer.

The client auto-connects to `localhost:1999` when served from localhost. Use `?room=custom` to join a specific room (default: `mission-control`).

## Deploy

### PartyKit server

```bash
npm run deploy
```

After deploy, set your PartyKit host in `app.js` or before loading the script:

```html
<script>window.PARTYKIT_HOST = "your-project.your-user.partykit.dev";</script>
<script src="app.js"></script>
```

### Static client

Host `index.html` and `app.js` on any static host (GitHub Pages, Netlify, etc.). The page must be served over HTTP — opening the HTML file directly (`file://`) will not work.

## How to play

1. Open the page and enter your callsign.
2. Move your **mouse** to drive your rover toward the cursor.
3. Collect **blue samples** for points and a fuel bonus.
4. Chase **golden samples** (10× points) when they appear.
5. Watch the **2-minute timer** — highest score wins the round.

Share the same URL with friends so everyone joins the same mission.

## License

MIT
