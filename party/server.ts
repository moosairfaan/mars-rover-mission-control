import type * as Party from "partykit/server";

// ── Game constants (authoritative on server) ──────────────────
const WORLD = { width: 3200, height: 2400 };
const SAMPLE_COUNT = 28;
const SAMPLE_RADIUS = 14;
const GOLDEN_RADIUS = 22;
const ROVER_RADIUS = 16;
const ROUND_DURATION_MS = 120_000;
const INTERMISSION_MS = 5_000;
const GOLDEN_INTERVAL_MIN_MS = 20_000;
const GOLDEN_INTERVAL_MAX_MS = 30_000;
const NORMAL_SAMPLE_POINTS = 1;
const GOLDEN_SAMPLE_POINTS = 10;
const FUEL_MAX = 100;
const FUEL_BONUS_NORMAL = 20;
const FUEL_BONUS_GOLDEN = 35;
const TICK_MS = 1_000;

type Sample = {
  x: number;
  y: number;
  collected: boolean;
  collectedBy: string | null;
  type: "normal";
};

type GoldenSample = {
  x: number;
  y: number;
  collected: boolean;
  collectedBy: string | null;
};

type RoundState = {
  roundNumber: number;
  phase: "playing" | "complete";
  endsAt: number;
  completeAt: number | null;
  winnerName: string | null;
  winnerScore: number;
  nextGoldenAt: number;
  golden: GoldenSample | null;
};

type PlayerState = {
  name: string;
  color: string;
  x: number;
  y: number;
  angle: number;
  score: number;
  fuel: number;
  stalledUntil: number;
};

type GameState = {
  samples: Record<string, Sample>;
  round: RoundState;
  players: Record<string, PlayerState>;
};

type ClientMessage =
  | { type: "join"; name: string; color: string }
  | {
      type: "update";
      x: number;
      y: number;
      angle: number;
      fuel: number;
      stalledUntil: number;
    }
  | { type: "collectSample"; id: string }
  | { type: "collectGolden" };

function createRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function randomGoldenDelay() {
  return (
    GOLDEN_INTERVAL_MIN_MS +
    Math.random() * (GOLDEN_INTERVAL_MAX_MS - GOLDEN_INTERVAL_MIN_MS)
  );
}

function randomGoldenPosition() {
  const margin = 120;
  return {
    x: margin + Math.random() * (WORLD.width - margin * 2),
    y: margin + Math.random() * (WORLD.height - margin * 2),
  };
}

function generateSamplePositions(roundNumber: number) {
  const rng = createRng(0x53414d50 + roundNumber);
  const list: Sample[] = [];
  const margin = 100;
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    let attempts = 0;
    let x = 0;
    let y = 0;
    let ok = false;
    do {
      x = margin + rng() * (WORLD.width - margin * 2);
      y = margin + rng() * (WORLD.height - margin * 2);
      ok = !list.some((s) => Math.hypot(s.x - x, s.y - y) < 90);
      attempts++;
    } while (!ok && attempts < 40);
    list.push({
      x,
      y,
      collected: false,
      collectedBy: null,
      type: "normal",
    });
  }
  const obj: Record<string, Sample> = {};
  list.forEach((s, i) => {
    obj["s" + i] = s;
  });
  return obj;
}

function createInitialRound(roundNumber = 1): RoundState {
  const now = Date.now();
  return {
    roundNumber,
    phase: "playing",
    endsAt: now + ROUND_DURATION_MS,
    completeAt: null,
    winnerName: null,
    winnerScore: 0,
    nextGoldenAt: now + randomGoldenDelay(),
    golden: null,
  };
}

function createInitialState(): GameState {
  const round = createInitialRound(1);
  return {
    samples: generateSamplePositions(1),
    round,
    players: {},
  };
}

function pickWinner(players: Record<string, PlayerState>) {
  let best = { name: "No one", score: 0 };
  for (const id in players) {
    const p = players[id];
    if ((p.score || 0) > best.score) {
      best = { name: p.name || "Unknown", score: p.score || 0 };
    }
  }
  return best;
}

function spawnPosition() {
  return {
    x: WORLD.width / 2 + (Math.random() - 0.5) * 200,
    y: WORLD.height / 2 + (Math.random() - 0.5) * 200,
  };
}

export default class MarsMissionServer implements Party.Server {
  state: GameState = createInitialState();

  constructor(readonly room: Party.Room) {}

  async onStart() {
    const saved = await this.room.storage.get<GameState>("game");
    if (saved?.round?.phase) {
      this.state = saved;
    } else {
      this.state = createInitialState();
      await this.persist();
    }
    await this.scheduleTick();
  }

  async onConnect(connection: Party.Connection) {
    connection.send(
      JSON.stringify({ type: "welcome", id: connection.id, state: this.state })
    );
  }

  async onMessage(raw: string | ArrayBuffer, sender: Party.Connection) {
    if (typeof raw !== "string") return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    switch (msg.type) {
      case "join":
        await this.handleJoin(sender, msg.name, msg.color);
        break;
      case "update":
        await this.handleUpdate(sender, msg);
        break;
      case "collectSample":
        await this.handleCollectSample(sender, msg.id);
        break;
      case "collectGolden":
        await this.handleCollectGolden(sender);
        break;
    }
  }

  async onClose(connection: Party.Connection) {
    if (this.state.players[connection.id]) {
      delete this.state.players[connection.id];
      await this.persist();
      this.broadcastState();
    }
  }

  async onAlarm() {
    await this.tickRound();
    await this.scheduleTick();
  }

  async handleJoin(connection: Party.Connection, name: string, color: string) {
    const pos = spawnPosition();
    this.state.players[connection.id] = {
      name: (name || "Rover").trim().slice(0, 20),
      color: color || "#4fc3f7",
      x: pos.x,
      y: pos.y,
      angle: 0,
      score: 0,
      fuel: FUEL_MAX,
      stalledUntil: 0,
    };
    await this.persist();
    this.broadcastState();
  }

  async handleUpdate(connection: Party.Connection, msg: Extract<ClientMessage, { type: "update" }>) {
    const player = this.state.players[connection.id];
    if (!player) return;

    player.x = msg.x;
    player.y = msg.y;
    player.angle = msg.angle;
    player.fuel = Math.max(0, Math.min(FUEL_MAX, msg.fuel));
    player.stalledUntil = msg.stalledUntil || 0;
    this.broadcastState([connection.id]);
  }

  async handleCollectSample(connection: Party.Connection, id: string) {
    if (this.state.round.phase !== "playing") return;
    const player = this.state.players[connection.id];
    const sample = this.state.samples[id];
    if (!player || !sample || sample.collected) return;

    if (Math.hypot(player.x - sample.x, player.y - sample.y) > ROVER_RADIUS + SAMPLE_RADIUS) {
      return;
    }

    sample.collected = true;
    sample.collectedBy = connection.id;
    player.score += NORMAL_SAMPLE_POINTS;

    await this.persist();
    this.broadcastState();
    connection.send(
      JSON.stringify({
        type: "collected",
        kind: "normal",
        points: NORMAL_SAMPLE_POINTS,
        fuelBonus: FUEL_BONUS_NORMAL,
      })
    );
  }

  async handleCollectGolden(connection: Party.Connection) {
    if (this.state.round.phase !== "playing") return;
    const player = this.state.players[connection.id];
    const golden = this.state.round.golden;
    if (!player || !golden || golden.collected) return;

    if (Math.hypot(player.x - golden.x, player.y - golden.y) > ROVER_RADIUS + GOLDEN_RADIUS) {
      return;
    }

    golden.collected = true;
    golden.collectedBy = connection.id;
    player.score += GOLDEN_SAMPLE_POINTS;

    await this.persist();
    this.broadcastState();
    connection.send(
      JSON.stringify({
        type: "collected",
        kind: "golden",
        points: GOLDEN_SAMPLE_POINTS,
        fuelBonus: FUEL_BONUS_GOLDEN,
      })
    );
  }

  async tickRound() {
    const round = this.state.round;
    const now = Date.now();

    if (round.phase === "playing") {
      if (now >= round.endsAt) {
        const winner = pickWinner(this.state.players);
        round.phase = "complete";
        round.completeAt = now;
        round.winnerName = winner.name;
        round.winnerScore = winner.score;
        await this.persist();
        this.broadcastState();
        return;
      }

      if (
        now >= round.nextGoldenAt &&
        (!round.golden || round.golden.collected)
      ) {
        const pos = randomGoldenPosition();
        round.golden = {
          x: pos.x,
          y: pos.y,
          collected: false,
          collectedBy: null,
        };
        round.nextGoldenAt = now + randomGoldenDelay();
        await this.persist();
        this.broadcastState();
        this.room.broadcast(JSON.stringify({ type: "event", message: "golden" }));
      }
    } else if (
      round.phase === "complete" &&
      round.completeAt &&
      now >= round.completeAt + INTERMISSION_MS
    ) {
      await this.startNewRound();
    }
  }

  async startNewRound() {
    const nextNumber = (this.state.round.roundNumber || 1) + 1;
    this.state.round = createInitialRound(nextNumber);
    this.state.samples = generateSamplePositions(nextNumber);

    for (const id in this.state.players) {
      const pos = spawnPosition();
      const p = this.state.players[id];
      p.score = 0;
      p.fuel = FUEL_MAX;
      p.stalledUntil = 0;
      p.x = pos.x;
      p.y = pos.y;
      p.angle = 0;
    }

    await this.persist();
    this.broadcastState();
    this.room.broadcast(JSON.stringify({ type: "event", message: "newRound" }));
  }

  async persist() {
    await this.room.storage.put("game", this.state);
  }

  async scheduleTick() {
    await this.room.storage.setAlarm(Date.now() + TICK_MS);
  }

  broadcastState(exclude: string[] = []) {
    this.room.broadcast(
      JSON.stringify({ type: "sync", state: this.state }),
      exclude
    );
  }
}

MarsMissionServer satisfies Party.Worker;
