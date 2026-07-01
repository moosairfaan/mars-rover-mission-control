/* ═══════════════════════════════════════════════════════════════
   Mars Rover Mission Control — PartyKit client
   ─────────────────────────────────────────────────────────────
   1. npm install
   2. npx partykit dev          (WebSocket server on :1999)
   3. npx serve .  (or any static server for index.html)

   Set window.PARTYKIT_HOST before app.js loads to override the host,
   e.g. "your-project.your-user.partykit.dev" after deploy.
   ═══════════════════════════════════════════════════════════════ */

const PARTYKIT_HOST =
  window.PARTYKIT_HOST ||
  (location.hostname === "localhost" || location.hostname === "127.0.0.1"
    ? "localhost:1999"
    : "marsProj.moosairfaan.partykit.dev");

const ROOM_ID = new URLSearchParams(location.search).get("room") || "mission-control";

// ── World constants ───────────────────────────────────────────
const WORLD = { width: 3200, height: 2400 };
const SAMPLE_RADIUS = 14;
const GOLDEN_RADIUS = 22;
const ROVER_RADIUS = 16;
const SYNC_INTERVAL_MS = 250;
const FUEL_MAX = 100;
const FUEL_DRAIN_PER_SEC = 14;
const FUEL_REGEN_PER_SEC = 7;
const STALL_MIN_MS = 2000;
const STALL_MAX_MS = 3000;
const MOVE_SPEED_THRESHOLD = 4;
const COLORS = [
  "#4fc3f7", "#81c784", "#ffb74d", "#ce93d8",
  "#ef5350", "#fff176", "#80cbc4", "#f48fb1",
];

const PHYSICS = {
  maxSpeed: 200,
  acceleration: 520,
  friction: 0.88,
};

// ── DOM ───────────────────────────────────────────────────────
const canvas = document.getElementById("gameCanvas");
const ctx = canvas.getContext("2d");
const joinOverlay = document.getElementById("joinOverlay");
const hud = document.getElementById("hud");
const nameInput = document.getElementById("playerName");
const joinBtn = document.getElementById("joinBtn");
const scoreboardEl = document.getElementById("scoreboard");
const roverCountEl = document.getElementById("roverCount");
const samplesLeftEl = document.getElementById("samplesLeft");
const toastEl = document.getElementById("toast");
const connectionWarning = document.getElementById("connectionWarning");
const roundTimerEl = document.getElementById("roundTimer");
const roundLabelEl = document.getElementById("roundLabel");
const timerDisplayEl = document.getElementById("timerDisplay");
const missionCompleteEl = document.getElementById("missionComplete");
const winnerTextEl = document.getElementById("winnerText");

// ── State ─────────────────────────────────────────────────────
let socket = null;
let playerId = null;
let playerName = "";
let playerColor = "";
let myRover = null;
let otherPlayers = {};
let samples = {};
let round = null;
let lastSeenRoundNumber = 0;
let mouseWorld = { x: WORLD.width / 2, y: WORLD.height / 2 };
let camera = { x: 0, y: 0 };
let lastSyncTime = 0;
let toastTimer = null;
let stars = [];
let terrainFeatures = [];
let isConnected = false;
let isRoundPlaying = false;
let pendingJoinName = null;

// ── Seeded RNG (terrain only — samples come from server) ──────
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const worldRng = createRng(0x4d415253);

function randomStallDuration() {
  return STALL_MIN_MS + Math.random() * (STALL_MAX_MS - STALL_MIN_MS);
}

// ── PartyKit connection ───────────────────────────────────────
function partySocketUrl() {
  const protocol = PARTYKIT_HOST.includes("localhost") || PARTYKIT_HOST.startsWith("127.")
    ? "ws:"
    : location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${PARTYKIT_HOST}/parties/main/${encodeURIComponent(ROOM_ID)}`;
}

function setConnectionStatus(msg, isError) {
  if (!connectionWarning) return;
  connectionWarning.textContent = msg;
  connectionWarning.classList.toggle("visible", !!msg);
  connectionWarning.classList.toggle("error", !!isError);
}

function connectParty() {
  if (socket) {
    socket.close();
    socket = null;
  }

  setConnectionStatus("Connecting to mission control…", false);

  socket = new WebSocket(partySocketUrl());

  socket.addEventListener("open", () => {
    isConnected = true;
    setConnectionStatus("", false);
    if (pendingJoinName) {
      sendJoin(pendingJoinName);
    }
  });

  socket.addEventListener("close", () => {
    isConnected = false;
    setConnectionStatus("Disconnected — retrying in 3s…", true);
    setTimeout(connectParty, 3000);
  });

  socket.addEventListener("error", () => {
    setConnectionStatus("Connection error — is partykit dev running?", true);
  });

  socket.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handleServerMessage(msg);
  });
}

function sendToServer(payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function sendJoin(name) {
  sendToServer({ type: "join", name, color: playerColor });
}

function handleServerMessage(msg) {
  switch (msg.type) {
    case "welcome":
      playerId = msg.id;
      if (msg.state) applyServerState(msg.state, true);
      if (pendingJoinName) sendJoin(pendingJoinName);
      break;

    case "sync":
      if (msg.state) applyServerState(msg.state, false);
      break;

    case "collected":
      if (myRover) {
        myRover.fuel = Math.min(FUEL_MAX, myRover.fuel + (msg.fuelBonus || 0));
        showToast(
          (msg.kind === "golden" ? "★ Golden sample!" : "Sample collected!") +
          " +" + msg.points + " pts"
        );
      }
      break;

    case "event":
      if (msg.message === "golden") showToast("★ Golden sample detected!");
      if (msg.message === "newRound") showToast("New round — go!");
      break;
  }
}

function applyServerState(state, isWelcome) {
  const prevRoundNumber = round ? round.roundNumber : 0;

  samples = state.samples ? { ...state.samples } : {};
  round = state.round ? { ...state.round } : null;
  isRoundPlaying = round && round.phase === "playing";

  const serverPlayers = state.players || {};
  otherPlayers = {};
  for (const id in serverPlayers) {
    if (id !== playerId) otherPlayers[id] = serverPlayers[id];
  }

  const roundChanged =
    round &&
    round.roundNumber !== prevRoundNumber &&
    round.roundNumber !== lastSeenRoundNumber;

  if (roundChanged) {
    lastSeenRoundNumber = round.roundNumber;
    if (playerId && serverPlayers[playerId] && myRover) {
      const sp = serverPlayers[playerId];
      myRover.x = sp.x;
      myRover.y = sp.y;
      myRover.angle = sp.angle;
      myRover.fuel = sp.fuel;
      myRover.stalledUntil = sp.stalledUntil || 0;
      myRover.score = sp.score;
      myRover.vx = 0;
      myRover.vy = 0;
      mouseWorld = { x: myRover.x, y: myRover.y };
    }
    if (!isWelcome) onRoundReset(false);
  } else if (isWelcome && round) {
    lastSeenRoundNumber = round.roundNumber;
  }

  if (playerId && serverPlayers[playerId] && myRover) {
    myRover.score = serverPlayers[playerId].score;
  }

  updateRoundUI();
  updateMissionCompleteOverlay();
  updateScoreboard(serverPlayers);
}

function getAllPlayersForScoreboard() {
  const all = { ...otherPlayers };
  if (playerId && myRover) {
    all[playerId] = {
      name: playerName,
      color: playerColor,
      score: myRover.score,
      fuel: myRover.fuel,
      stalledUntil: myRover.stalledUntil,
    };
  }
  return all;
}

// ── Terrain ───────────────────────────────────────────────────
function generateTerrain() {
  stars = [];
  for (let i = 0; i < 320; i++) {
    stars.push({
      x: worldRng() * WORLD.width,
      y: worldRng() * WORLD.height,
      r: worldRng() * 1.4 + 0.3,
      a: worldRng() * 0.5 + 0.3,
    });
  }

  terrainFeatures = [];
  for (let i = 0; i < 45; i++) {
    terrainFeatures.push({
      type: worldRng() > 0.55 ? "crater" : "rock",
      x: 80 + worldRng() * (WORLD.width - 160),
      y: 80 + worldRng() * (WORLD.height - 160),
      r: 18 + worldRng() * 55,
      shade: worldRng(),
    });
  }
}

function onRoundReset(showToastMsg) {
  if (!myRover) return;
  myRover.score = 0;
  myRover.fuel = FUEL_MAX;
  myRover.stalledUntil = 0;
  myRover.vx = 0;
  myRover.vy = 0;
  if (showToastMsg !== false) showToast("New round — go!");
  sendPlayerState(true);
}

function formatTime(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return String(min).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
}

function updateRoundUI() {
  if (!round || !myRover) {
    roundTimerEl.classList.add("hidden");
    return;
  }
  roundTimerEl.classList.remove("hidden");
  roundLabelEl.textContent = "Round " + (round.roundNumber || 1);

  if (round.phase === "playing") {
    const remaining = round.endsAt - Date.now();
    timerDisplayEl.textContent = formatTime(remaining);
    roundTimerEl.classList.toggle("urgent", remaining <= 15000);
    missionCompleteEl.classList.add("hidden");
  } else if (round.phase === "complete") {
    timerDisplayEl.textContent = "00:00";
    roundTimerEl.classList.add("urgent");
  }
}

function updateMissionCompleteOverlay() {
  if (!round || round.phase !== "complete") {
    missionCompleteEl.classList.add("hidden");
    return;
  }
  missionCompleteEl.classList.remove("hidden");
  const name = round.winnerName || "No one";
  const score = round.winnerScore || 0;
  winnerTextEl.innerHTML =
    "Winner<span class=\"winner-name\">" + escapeHtml(name) + "</span>" +
    score + " pts";
}

// ── Player sync ───────────────────────────────────────────────
function joinGame(name) {
  playerName = name.trim().slice(0, 20);
  playerColor = COLORS[Math.floor(Math.random() * COLORS.length)];
  pendingJoinName = playerName;

  myRover = {
    x: WORLD.width / 2 + (Math.random() - 0.5) * 200,
    y: WORLD.height / 2 + (Math.random() - 0.5) * 200,
    vx: 0,
    vy: 0,
    angle: 0,
    score: 0,
    fuel: FUEL_MAX,
    stalledUntil: 0,
  };
  mouseWorld = { x: myRover.x, y: myRover.y };

  joinOverlay.classList.add("hidden");
  hud.classList.remove("hidden");
  roundTimerEl.classList.remove("hidden");

  if (isConnected) sendJoin(playerName);
  showToast("Rover deployed — drive with your mouse");
}

function sendPlayerState(force) {
  if (!myRover || !playerId) return;
  const now = performance.now();
  if (!force && now - lastSyncTime < SYNC_INTERVAL_MS) return;
  lastSyncTime = now;

  sendToServer({
    type: "update",
    x: Math.round(myRover.x * 10) / 10,
    y: Math.round(myRover.y * 10) / 10,
    angle: Math.round(myRover.angle * 100) / 100,
    fuel: Math.round(myRover.fuel),
    stalledUntil: myRover.stalledUntil || 0,
  });
}

function fuelBarHtml(fuel, stalledUntil) {
  const now = Date.now();
  const stalled = stalledUntil && now < stalledUntil;
  const pct = Math.max(0, Math.min(100, fuel || 0));
  let cls = "fuel-fill";
  if (stalled) cls += " stalled";
  else if (pct <= 25) cls += " low";
  return `<span class="fuel-bar"><span class="${cls}" style="width:${pct}%"></span></span>`;
}

function updateScoreboard(allPlayers) {
  const rows = [];
  const players = allPlayers || getAllPlayersForScoreboard();

  if (myRover && playerId) {
    rows.push({
      name: playerName,
      color: playerColor,
      score: myRover.score,
      fuel: myRover.fuel,
      stalledUntil: myRover.stalledUntil,
      me: true,
    });
  }
  for (const id in otherPlayers) {
    const p = otherPlayers[id];
    if (p && p.name) {
      rows.push({
        name: p.name,
        color: p.color || "#aaa",
        score: p.score || 0,
        fuel: p.fuel != null ? p.fuel : FUEL_MAX,
        stalledUntil: p.stalledUntil || 0,
        me: false,
      });
    }
  }
  rows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  scoreboardEl.innerHTML = rows.length
    ? rows.map((r) =>
        `<div class="score-row${r.me ? " me" : ""}">` +
        `<span class="name"><span class="color-dot" style="background:${r.color}"></span>${escapeHtml(r.name)}</span>` +
        `<span class="stats">${fuelBarHtml(r.fuel, r.stalledUntil)}<span class="pts">${r.score}</span></span></div>`
      ).join("")
    : `<div class="score-row"><span class="name">—</span><span class="stats"><span class="pts">0</span></span></div>`;

  roverCountEl.textContent = rows.length + (rows.length === 1 ? " rover" : " rovers");

  let remaining = Object.values(samples).filter((s) => !s.collected).length;
  if (round && round.golden && !round.golden.collected) remaining++;
  samplesLeftEl.textContent = remaining + " samples remaining";
}

function escapeHtml(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ── Sample collection ─────────────────────────────────────────
const collectCooldown = {};

function tryCollectSamples() {
  if (!myRover || !isRoundPlaying || !playerId) return;

  for (const id in samples) {
    const s = samples[id];
    if (s.collected) continue;
    if (Math.hypot(myRover.x - s.x, myRover.y - s.y) < ROVER_RADIUS + SAMPLE_RADIUS) {
      if (!collectCooldown[id] || Date.now() > collectCooldown[id]) {
        collectCooldown[id] = Date.now() + 500;
        sendToServer({ type: "collectSample", id });
      }
    }
  }

  if (round && round.golden && !round.golden.collected) {
    const g = round.golden;
    if (Math.hypot(myRover.x - g.x, myRover.y - g.y) < ROVER_RADIUS + GOLDEN_RADIUS) {
      if (!collectCooldown.golden || Date.now() > collectCooldown.golden) {
        collectCooldown.golden = Date.now() + 500;
        sendToServer({ type: "collectGolden" });
      }
    }
  }
}

// ── Fuel & physics ────────────────────────────────────────────
function isStalled() {
  return myRover.stalledUntil && Date.now() < myRover.stalledUntil;
}

function updateFuel(dt, speed) {
  myRover.fuel = Math.min(FUEL_MAX, myRover.fuel + FUEL_REGEN_PER_SEC * dt);

  if (isStalled()) {
    if (Date.now() >= myRover.stalledUntil) {
      myRover.stalledUntil = 0;
      showToast("Systems online — drive!");
    }
    return;
  }

  if (speed > MOVE_SPEED_THRESHOLD) {
    myRover.fuel -= FUEL_DRAIN_PER_SEC * dt;
  }

  if (myRover.fuel <= 0) {
    myRover.fuel = 0;
    myRover.stalledUntil = Date.now() + randomStallDuration();
    myRover.vx = 0;
    myRover.vy = 0;
    showToast("Out of fuel — brief stall!");
  }
}

function updateRover(dt) {
  if (!myRover) return;

  updateRoundUI();

  if (!isRoundPlaying) {
    myRover.vx *= 0.85;
    myRover.vy *= 0.85;
    myRover.x += myRover.vx * dt;
    myRover.y += myRover.vy * dt;
    updateFuel(dt, 0);
    sendPlayerState();
    updateScoreboard();
    return;
  }

  const stalled = isStalled();
  let speed = Math.hypot(myRover.vx, myRover.vy);

  if (!stalled) {
    const dx = mouseWorld.x - myRover.x;
    const dy = mouseWorld.y - myRover.y;
    const dist = Math.hypot(dx, dy);

    if (dist > 8) {
      const nx = dx / dist;
      const ny = dy / dist;
      myRover.vx += nx * PHYSICS.acceleration * dt;
      myRover.vy += ny * PHYSICS.acceleration * dt;
    }

    speed = Math.hypot(myRover.vx, myRover.vy);
    if (speed > PHYSICS.maxSpeed) {
      myRover.vx = (myRover.vx / speed) * PHYSICS.maxSpeed;
      myRover.vy = (myRover.vy / speed) * PHYSICS.maxSpeed;
      speed = PHYSICS.maxSpeed;
    }

    myRover.vx *= PHYSICS.friction;
    myRover.vy *= PHYSICS.friction;
    myRover.x += myRover.vx * dt;
    myRover.y += myRover.vy * dt;
  } else {
    myRover.vx = 0;
    myRover.vy = 0;
  }

  updateFuel(dt, speed);

  myRover.x = Math.max(ROVER_RADIUS, Math.min(WORLD.width - ROVER_RADIUS, myRover.x));
  myRover.y = Math.max(ROVER_RADIUS, Math.min(WORLD.height - ROVER_RADIUS, myRover.y));

  if (speed > 2 && !stalled) myRover.angle = Math.atan2(myRover.vy, myRover.vx);

  tryCollectSamples();
  sendPlayerState();
  updateScoreboard();
}

// ── Camera ────────────────────────────────────────────────────
function updateCamera() {
  if (!myRover) return;
  const targetX = myRover.x - canvas.width / 2;
  const targetY = myRover.y - canvas.height / 2;
  camera.x += (targetX - camera.x) * 0.08;
  camera.y += (targetY - camera.y) * 0.08;
  camera.x = Math.max(0, Math.min(WORLD.width - canvas.width, camera.x));
  camera.y = Math.max(0, Math.min(WORLD.height - canvas.height, camera.y));
}

// ── Rendering ─────────────────────────────────────────────────
function worldToScreen(wx, wy) {
  return { x: wx - camera.x, y: wy - camera.y };
}

function drawBackground() {
  ctx.fillStyle = "#0a0814";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (const star of stars) {
    const sx = star.x - camera.x * 0.15;
    const sy = star.y - camera.y * 0.15;
    if (sx < -5 || sy < -5 || sx > canvas.width + 5 || sy > canvas.height + 5) continue;
    ctx.globalAlpha = star.a;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(sx, sy, star.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawMarsSurface() {
  const tl = worldToScreen(0, 0);
  const w = WORLD.width;
  const h = WORLD.height;

  const grad = ctx.createLinearGradient(tl.x, tl.y, tl.x + w, tl.y + h);
  grad.addColorStop(0, "#8b4513");
  grad.addColorStop(0.35, "#a0522d");
  grad.addColorStop(0.65, "#9a4e2a");
  grad.addColorStop(1, "#7a3b18");
  ctx.fillStyle = grad;
  ctx.fillRect(tl.x, tl.y, w, h);

  ctx.strokeStyle = "rgba(60, 30, 10, 0.12)";
  ctx.lineWidth = 2;
  const rng = createRng(0x44554e);
  for (let i = 0; i < 30; i++) {
    const fx = rng() * WORLD.width;
    const fy = rng() * WORLD.height;
    const p = worldToScreen(fx, fy);
    ctx.beginPath();
    for (let j = 0; j < 8; j++) {
      const px = p.x + j * 40 - 140;
      const py = p.y + Math.sin(j * 0.8 + i) * 6;
      j === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    }
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(196, 92, 38, 0.4)";
  ctx.lineWidth = 3;
  ctx.strokeRect(tl.x, tl.y, w, h);
}

function drawTerrainFeatures() {
  for (const f of terrainFeatures) {
    const p = worldToScreen(f.x, f.y);
    if (p.x < -100 || p.y < -100 || p.x > canvas.width + 100 || p.y > canvas.height + 100) continue;

    if (f.type === "crater") {
      const r = f.r;
      ctx.fillStyle = `rgba(${40 + f.shade * 20}, ${20 + f.shade * 10}, ${8}, 0.55)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(30, 15, 5, 0.6)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "rgba(120, 60, 30, 0.25)";
      ctx.beginPath();
      ctx.arc(p.x - r * 0.2, p.y - r * 0.2, r * 0.85, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const r = f.r * 0.5;
      ctx.fillStyle = `rgb(${90 + f.shade * 40}, ${45 + f.shade * 20}, ${20})`;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, r * 1.2, r * 0.8, f.shade * Math.PI, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(0,0,0,0.15)";
      ctx.beginPath();
      ctx.ellipse(p.x + 2, p.y + 3, r, r * 0.6, f.shade * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawGlowSample(p, t, radius, innerColor, outerColor, coreColor, pulseSpeed, pulseAmp) {
  const pulse = 0.5 + pulseAmp * Math.sin(t * pulseSpeed + p.x * 0.01);
  const glow = radius * (1.6 + pulse * 0.8);

  const glowGrad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glow);
  glowGrad.addColorStop(0, innerColor);
  glowGrad.addColorStop(0.45, outerColor);
  glowGrad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glowGrad;
  ctx.beginPath();
  ctx.arc(p.x, p.y, glow, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = coreColor;
  ctx.beginPath();
  ctx.arc(p.x, p.y, radius * 0.35, 0, Math.PI * 2);
  ctx.fill();
}

function drawSamples(t) {
  for (const id in samples) {
    const s = samples[id];
    if (s.collected) continue;
    const p = worldToScreen(s.x, s.y);
    if (p.x < -40 || p.y < -40 || p.x > canvas.width + 40 || p.y > canvas.height + 40) continue;

    drawGlowSample(p, t, SAMPLE_RADIUS,
      "rgba(100, 220, 255, 0.95)",
      "rgba(50, 180, 255, 0.35)",
      "#b8f0ff", 0.004, 0.5);
  }

  if (round && round.golden && !round.golden.collected) {
    const p = worldToScreen(round.golden.x, round.golden.y);
    if (p.x >= -80 && p.y >= -80 && p.x <= canvas.width + 80 && p.y <= canvas.height + 80) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 0.008);
      const ringR = GOLDEN_RADIUS * (2.2 + pulse * 1.2);
      ctx.strokeStyle = `rgba(255, 213, 79, ${0.3 + pulse * 0.4})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
      ctx.stroke();

      drawGlowSample(p, t, GOLDEN_RADIUS,
        "rgba(255, 230, 100, 1)",
        "rgba(255, 180, 0, 0.45)",
        "#ffd54f", 0.007, 0.5);

      ctx.font = '10px "Courier New", monospace';
      ctx.fillStyle = "#ffd54f";
      ctx.textAlign = "center";
      ctx.fillText("10×", p.x, p.y + GOLDEN_RADIUS + 14);
    }
  }
}

function drawRover(x, y, angle, color, name, isMe, fuel, stalledUntil) {
  const p = worldToScreen(x, y);
  if (p.x < -60 || p.y < -60 || p.x > canvas.width + 60 || p.y > canvas.height + 60) return;

  const stalled = stalledUntil && Date.now() < stalledUntil;

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(angle);

  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.beginPath();
  ctx.ellipse(3, 5, ROVER_RADIUS * 1.1, ROVER_RADIUS * 0.6, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = stalled ? "#555" : color;
  ctx.strokeStyle = isMe ? "#ffffff" : "rgba(255,255,255,0.35)";
  ctx.lineWidth = isMe ? 2.5 : 1.5;
  ctx.beginPath();
  ctx.roundRect(-ROVER_RADIUS, -ROVER_RADIUS * 0.7, ROVER_RADIUS * 2, ROVER_RADIUS * 1.4, 4);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#222";
  const wheelY = ROVER_RADIUS * 0.55;
  [-ROVER_RADIUS * 0.65, ROVER_RADIUS * 0.65].forEach((wx) => {
    ctx.beginPath();
    ctx.roundRect(wx - 4, -wheelY - 3, 8, 6, 2);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(wx - 4, wheelY - 3, 8, 6, 2);
    ctx.fill();
  });

  ctx.strokeStyle = stalled ? "#888" : color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -ROVER_RADIUS * 0.7);
  ctx.lineTo(0, -ROVER_RADIUS * 1.4);
  ctx.stroke();
  ctx.fillStyle = stalled ? "#666" : "#ff4444";
  ctx.beginPath();
  ctx.arc(0, -ROVER_RADIUS * 1.45, 3, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  ctx.font = '11px "Courier New", monospace';
  ctx.textAlign = "center";
  const label = name.slice(0, 16);
  const tw = ctx.measureText(label).width + 10;
  ctx.fillStyle = "rgba(10, 8, 6, 0.8)";
  ctx.fillRect(p.x - tw / 2, p.y - ROVER_RADIUS - 22, tw, 16);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(p.x - tw / 2, p.y - ROVER_RADIUS - 22, tw, 16);
  ctx.fillStyle = isMe ? "#ffffff" : color;
  ctx.fillText(label, p.x, p.y - ROVER_RADIUS - 10);

  if (isMe && fuel != null) {
    const barW = 30;
    const barH = 4;
    const bx = p.x - barW / 2;
    const by = p.y + ROVER_RADIUS + 6;
    ctx.fillStyle = "#2a1a10";
    ctx.fillRect(bx, by, barW, barH);
    ctx.fillStyle = stalled ? "#888" : (fuel <= 25 ? "#ef5350" : "#ffd54f");
    ctx.fillRect(bx, by, barW * (fuel / FUEL_MAX), barH);
  }
}

function render(t) {
  drawBackground();
  drawMarsSurface();
  drawTerrainFeatures();
  drawSamples(t);

  for (const id in otherPlayers) {
    const p = otherPlayers[id];
    if (p.x != null) {
      drawRover(p.x, p.y, p.angle || 0, p.color || "#aaa", p.name || "?",
        false, p.fuel, p.stalledUntil);
    }
  }

  if (myRover) {
    drawRover(myRover.x, myRover.y, myRover.angle, playerColor, playerName,
      true, myRover.fuel, myRover.stalledUntil);
  }

  if (myRover && isRoundPlaying && !isStalled()) {
    const sx = mouseWorld.x - camera.x;
    const sy = mouseWorld.y - camera.y;
    ctx.strokeStyle = "rgba(196, 92, 38, 0.5)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(sx, sy, 10, 0, Math.PI * 2);
    ctx.moveTo(sx - 14, sy);
    ctx.lineTo(sx + 14, sy);
    ctx.moveTo(sx, sy - 14);
    ctx.lineTo(sx, sy + 14);
    ctx.stroke();
  }
}

// ── Game loop ─────────────────────────────────────────────────
let lastTime = performance.now();

function gameLoop(now) {
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;

  if (myRover) {
    updateRover(dt);
    updateCamera();
  }
  render(now);
  requestAnimationFrame(gameLoop);
}

// ── Input ─────────────────────────────────────────────────────
function screenToWorld(sx, sy) {
  return { x: sx + camera.x, y: sy + camera.y };
}

function resizeCanvas() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
}

canvas.addEventListener("mousemove", (e) => {
  if (!myRover) return;
  const rect = canvas.getBoundingClientRect();
  mouseWorld = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
});

canvas.addEventListener("touchmove", (e) => {
  if (!myRover) return;
  e.preventDefault();
  const t = e.touches[0];
  const rect = canvas.getBoundingClientRect();
  mouseWorld = screenToWorld(t.clientX - rect.left, t.clientY - rect.top);
}, { passive: false });

nameInput.addEventListener("input", () => {
  joinBtn.disabled = nameInput.value.trim().length === 0;
});

nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !joinBtn.disabled) joinBtn.click();
});

joinBtn.addEventListener("click", () => {
  const name = nameInput.value.trim();
  if (name) joinGame(name);
});

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2200);
}

// ── Boot ──────────────────────────────────────────────────────
window.addEventListener("resize", resizeCanvas);
resizeCanvas();
generateTerrain();
connectParty();
requestAnimationFrame(gameLoop);
