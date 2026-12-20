import { createAnonClient } from "./supabase.mjs";
import { resolveSession, getRewardHelpers } from "./auth-backend.mjs";
import { formatGameUser, recordVocabBattleResult } from "./games-backend.mjs";

const TOTAL_ROUNDS = 5;
const ROUND_MS = 30000;
const INTRO_MS = 2500;
const RESULT_MS = 3000;
const HINT_1_MS = 10000;
const HINT_2_MS = 20000;
const BOT_QUEUE_MS = 4500;
const REMATCH_TIMEOUT_MS = 30000;
const CARD_CACHE_TTL_MS = 5 * 60 * 1000;
const PING_INTERVAL_MS = 25000;
const PING_TIMEOUT_MS = 20000;
const WORD_RE = /^[a-zA-Z][a-zA-Z\s'-]{1,20}$/;

const BOT_PROFILES = [
  { name: "LinguaBot Nova", username: "linguabot_nova", level: 4 },
  { name: "LinguaBot Kai", username: "linguabot_kai", level: 5 },
  { name: "LinguaBot Mira", username: "linguabot_mira", level: 3 }
];

const WRONG_GUESSES = ["light", "bridge", "garden", "window", "market", "river", "travel", "simple", "energy", "friend"];

function randomId(len = 12) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function randomRoomId() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < 6; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function buildMask(word, revealIndices = new Set()) {
  let out = "";
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (/[a-zA-Z]/.test(ch)) {
      out += revealIndices.has(i) ? ch : "_";
    } else {
      out += ch;
    }
  }
  return out;
}

function pickRevealIndices(word, fraction) {
  const letterIndices = [];
  for (let i = 0; i < word.length; i++) {
    if (/[a-zA-Z]/.test(word[i])) letterIndices.push(i);
  }
  const targetCount = Math.max(1, Math.min(letterIndices.length - 1, Math.ceil(letterIndices.length * fraction)));
  const revealed = new Set();
  if (letterIndices.length > 0) revealed.add(letterIndices[0]);
  const pool = letterIndices.slice(1);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (const idx of pool) {
    if (revealed.size >= targetCount) break;
    revealed.add(idx);
  }
  return revealed;
}

function maskExampleText(text, word) {
  if (!text || typeof text !== "string") return "";
  const escaped = word.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return text;
  const re = new RegExp(`\\b${escaped}\\b`, "gi");
  if (re.test(text)) {
    return text.replace(re, "***");
  }
  return text.replace(new RegExp(escaped, "gi"), "***");
}

function maskExampleObject(example, word) {
  if (!example || typeof example !== "object") return { en: "", vi: "" };
  const out = {};
  for (const [k, v] of Object.entries(example)) {
    if (typeof v === "string") {
      out[k] = k === "en" ? maskExampleText(v, word) : v;
    }
  }
  return out;
}

function normalizeAnswer(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function createBotClient(referenceElo = 1000) {
  const tpl = BOT_PROFILES[Math.floor(Math.random() * BOT_PROFILES.length)];
  const eloOffset = Math.floor(Math.random() * 121) - 60;
  const elo = Math.max(850, referenceElo + eloOffset);
  const botId = `bot-${tpl.username}`;
  return {
    isBot: true,
    sid: botId,
    userId: botId,
    elo,
    profile: {
      id: botId,
      username: tpl.username,
      display_name: tpl.name,
      photo_url: "/assets/images/penguin-mascot.png",
      level: tpl.level,
      diamonds: 250,
      selected_avatar_frame: null,
      selected_background: null,
      selected_badge: null,
      premium: { status: "active", is_lifetime: true, expires_at: null, activated_at: null, price_id: null, total_months: 0 },
      role: "bot"
    },
    userClient: null,
    roomId: null,
    matchId: null,
    sendEvent() {}
  };
}

class VocabBattleEngine {
  constructor() {
    this.clients = new Map();
    this.queue = [];
    this.rooms = new Map();
    this.matches = new Map();
    this.cardCache = [];
    this.cardCacheAt = 0;
  }

  async loadCards() {
    const now = Date.now();
    if (this.cardCache.length >= 20 && now - this.cardCacheAt < CARD_CACHE_TTL_MS) {
      return this.cardCache;
    }
    const anon = createAnonClient();
    const { data, error } = await anon
      .from("vocabulary_cards")
      .select("id,word,phonetics,translation,explanation,example,image_url")
      .limit(400);
    if (!error && Array.isArray(data)) {
      const usable = data.filter((c) => c && typeof c.word === "string" && WORD_RE.test(c.word.trim()));
      if (usable.length > 0) {
        this.cardCache = usable;
        this.cardCacheAt = now;
      }
    }
    return this.cardCache;
  }

  async pickMatchCards(count = TOTAL_ROUNDS) {
    const pool = (await this.loadCards()).slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, count);
  }

  formatPlayerPublic(client) {
    return formatGameUser(client.profile);
  }

  buildRoomListPayload() {
    const rooms = [];
    for (const room of this.rooms.values()) {
      const creator = this.clients.get(room.creatorSid);
      if (!creator && room.status === "waiting") continue;
      const opponent = room.opponentSid ? this.clients.get(room.opponentSid) : null;
      rooms.push({
        roomId: room.roomId,
        isPublic: room.isPublic,
        status: room.status,
        creator: room.creatorSnapshot || (creator ? this.formatPlayerPublic(creator) : formatGameUser(null)),
        opponent: room.status === "playing" ? room.opponentSnapshot || (opponent ? this.formatPlayerPublic(opponent) : null) : null
      });
    }
    return { rooms };
  }

  broadcastRoomList() {
    const payload = this.buildRoomListPayload();
    for (const client of this.clients.values()) {
      if (client.authenticated) {
        client.sendEvent("vocab-battle:room-list", payload);
      }
    }
  }

  async fetchUserElo(userId) {
    try {
      const anon = createAnonClient();
      const { data } = await anon
        .from("vocab_battle_stats")
        .select("elo")
        .eq("user_id", userId)
        .maybeSingle();
      return data ? Math.max(100, Number(data.elo ?? 1000)) : 1000;
    } catch {
      return 1000;
    }
  }

  removeFromQueue(client) {
    if (client.botQueueTimer) {
      clearTimeout(client.botQueueTimer);
      client.botQueueTimer = null;
    }
    this.queue = this.queue.filter((sid) => sid !== client.sid);
  }

  leaveWaitingRoom(client) {
    if (!client.roomId) return;
    const room = this.rooms.get(client.roomId);
    client.roomId = null;
    if (!room) return;
    if (room.status === "waiting" && room.creatorSid === client.sid) {
      this.rooms.delete(room.roomId);
      this.broadcastRoomList();
    }
  }

  handleJoinQueue(client) {
    if (client.matchId) return;
    this.leaveWaitingRoom(client);
    this.removeFromQueue(client);

    const partnerIndex = this.queue.findIndex((sid) => {
      const candidate = this.clients.get(sid);
      return candidate && candidate.authenticated && !candidate.matchId && candidate.userId !== client.userId;
    });

    client.sendEvent("vocab-battle:queue-joined", {});

    if (partnerIndex >= 0) {
      const partnerSid = this.queue.splice(partnerIndex, 1)[0];
      const partner = this.clients.get(partnerSid);
      if (partner) {
        this.removeFromQueue(partner);
        this.startMatch(partner, client, { isRoom: false, roomId: null });
        return;
      }
    }

    this.queue.push(client.sid);
    client.botQueueTimer = setTimeout(() => {
      client.botQueueTimer = null;
      if (!client.authenticated || client.matchId || !this.queue.includes(client.sid)) return;
      this.removeFromQueue(client);
      const bot = createBotClient(client.elo);
      this.startMatch(client, bot, { isRoom: false, roomId: null });
    }, BOT_QUEUE_MS);
  }

  handleCreateRoom(client, payload = {}) {
    if (client.matchId) {
      client.sendEvent("error", { code: "ALREADY_IN_GAME", message: "Already in a match" });
      return;
    }
    this.removeFromQueue(client);
    this.leaveWaitingRoom(client);

    const isPublic = payload?.isPublic !== false;
    const password = !isPublic && typeof payload?.password === "string" ? payload.password.trim() : "";
    let roomId = randomRoomId();
    while (this.rooms.has(roomId)) {
      roomId = randomRoomId();
    }

    this.rooms.set(roomId, {
      roomId,
      isPublic,
      password,
      status: "waiting",
      creatorSid: client.sid,
      creatorSnapshot: this.formatPlayerPublic(client),
      opponentSid: null,
      opponentSnapshot: null,
      createdAt: Date.now()
    });
    client.roomId = roomId;
    client.sendEvent("vocab-battle:room-created", { roomId, isPublic });
    this.broadcastRoomList();
  }

  handleJoinRoom(client, payload = {}) {
    if (client.matchId) {
      client.sendEvent("error", { code: "ALREADY_IN_GAME", message: "Already in a match" });
      return;
    }
    const roomId = String(payload?.roomId || "").trim();
    const room = this.rooms.get(roomId);
    if (!room) {
      client.sendEvent("error", { code: "ROOM_NOT_FOUND", message: "Room not found" });
      return;
    }
    if (room.status !== "waiting") {
      client.sendEvent("error", { code: "ROOM_FULL", message: "Room is already playing" });
      return;
    }
    if (room.creatorSid === client.sid) {
      client.sendEvent("error", { code: "OWN_ROOM", message: "Cannot join your own room" });
      return;
    }
    if (!room.isPublic && room.password) {
      const provided = typeof payload?.password === "string" ? payload.password.trim() : "";
      if (provided !== room.password) {
        client.sendEvent("error", { code: "INCORRECT_PASSWORD", message: "Incorrect password" });
        return;
      }
    }

    const creator = this.clients.get(room.creatorSid);
    if (!creator || !creator.authenticated) {
      this.rooms.delete(roomId);
      this.broadcastRoomList();
      client.sendEvent("error", { code: "ROOM_NOT_FOUND", message: "Room host disconnected" });
      return;
    }

    this.removeFromQueue(client);
    this.removeFromQueue(creator);
    this.leaveWaitingRoom(client);

    room.status = "playing";
    room.opponentSid = client.sid;
    room.opponentSnapshot = this.formatPlayerPublic(client);
    client.roomId = roomId;
    this.broadcastRoomList();
    this.startMatch(creator, client, { isRoom: true, roomId });
  }

  async startMatch(p1, p2, { isRoom = false, roomId = null } = {}) {
    const cards = await this.pickMatchCards(TOTAL_ROUNDS);
    if (!cards.length) {
      for (const p of [p1, p2]) {
        if (!p.isBot) p.sendEvent("error", { code: "NO_CARDS", message: "No vocabulary cards available" });
      }
      if (roomId) {
        this.rooms.delete(roomId);
        this.broadcastRoomList();
      }
      return;
    }

    const gameId = randomId(16);
    const totalRounds = Math.min(TOTAL_ROUNDS, cards.length);
    const match = {
      gameId,
      isRoom,
      roomId,
      startedAt: Date.now(),
      totalRounds,
      currentRound: 0,
      cards,
      roundActive: false,
      roundResolved: false,
      finished: false,
      timers: [],
      rematchTimer: null,
      rematchReady: new Set(),
      players: [
        {
          client: p1,
          userId: p1.userId,
          score: 0,
          diamonds: Math.max(0, Number(p1.profile.diamonds ?? 0)),
          snapshot: this.formatPlayerPublic(p1)
        },
        {
          client: p2,
          userId: p2.userId,
          score: 0,
          diamonds: Math.max(0, Number(p2.profile.diamonds ?? 0)),
          snapshot: this.formatPlayerPublic(p2)
        }
      ]
    };

    this.matches.set(gameId, match);
    p1.matchId = gameId;
    p2.matchId = gameId;

    const p1Opp = { ...match.players[1].snapshot, diamonds: match.players[1].diamonds };
    const p2Opp = { ...match.players[0].snapshot, diamonds: match.players[0].diamonds };

    if (!p1.isBot) {
      p1.sendEvent("vocab-battle:game-start", {
        gameId,
        opponent: p1Opp,
        yourDiamonds: match.players[0].diamonds,
        totalRounds
      });
    }
    if (!p2.isBot) {
      p2.sendEvent("vocab-battle:game-start", {
        gameId,
        opponent: p2Opp,
        yourDiamonds: match.players[1].diamonds,
        totalRounds
      });
    }

    this.scheduleMatchTimer(match, INTRO_MS, () => this.startNextRound(match));
  }

  scheduleMatchTimer(match, ms, fn) {
    const t = setTimeout(() => {
      match.timers = match.timers.filter((id) => id !== t);
      if (match.finished) return;
      fn();
    }, ms);
    match.timers.push(t);
    return t;
  }

  clearMatchTimers(match) {
    for (const t of match.timers) clearTimeout(t);
    match.timers = [];
  }

  playersSummary(match) {
    return match.players.map((p) => ({
      userId: p.userId,
      score: p.score,
      diamonds: p.diamonds
    }));
  }

  emitToMatch(match, event, payload) {
    for (const p of match.players) {
      if (!p.client.isBot) p.client.sendEvent(event, payload);
    }
  }

  startNextRound(match) {
    if (match.finished) return;
    if (match.currentRound >= match.totalRounds) {
      this.finishMatch(match, "completed", null);
      return;
    }

    this.clearMatchTimers(match);
    match.currentRound += 1;
    match.roundActive = true;
    match.roundResolved = false;

    const card = match.cards[match.currentRound - 1];
    const word = String(card.word || "").trim();
    const initialMask = buildMask(word);

    this.emitToMatch(match, "vocab-battle:round-start", {
      round: match.currentRound,
      totalRounds: match.totalRounds,
      timeMs: ROUND_MS,
      card: {
        cardId: card.id,
        wordMask: initialMask,
        translation: card.translation || {},
        explanation: card.explanation || {},
        exampleMasked: maskExampleObject(card.example, word),
        image_url: card.image_url || null
      }
    });

    const reveal1 = pickRevealIndices(word, 0.25);
    const reveal2 = pickRevealIndices(word, 0.5);
    for (const idx of reveal1) reveal2.add(idx);

    this.scheduleMatchTimer(match, HINT_1_MS, () => {
      if (!match.roundActive || match.roundResolved) return;
      this.emitToMatch(match, "vocab-battle:hint", {
        wordMask: buildMask(word, reveal1),
        phonetics: Array.isArray(card.phonetics) ? card.phonetics : []
      });
    });

    this.scheduleMatchTimer(match, HINT_2_MS, () => {
      if (!match.roundActive || match.roundResolved) return;
      this.emitToMatch(match, "vocab-battle:hint", {
        wordMask: buildMask(word, reveal2)
      });
    });

    this.scheduleMatchTimer(match, ROUND_MS, () => {
      if (!match.roundActive || match.roundResolved) return;
      match.roundActive = false;
      match.roundResolved = true;
      this.emitToMatch(match, "vocab-battle:round-timeout", {
        word,
        players: this.playersSummary(match)
      });
      this.scheduleMatchTimer(match, RESULT_MS, () => this.startNextRound(match));
    });

    const botPlayer = match.players.find((p) => p.client.isBot);
    if (botPlayer) {
      const willSolve = Math.random() < 0.65;
      if (Math.random() < 0.45) {
        const wrongDelay = 4000 + Math.floor(Math.random() * 5000);
        this.scheduleMatchTimer(match, wrongDelay, () => {
          if (!match.roundActive || match.roundResolved) return;
          const guess = WRONG_GUESSES[Math.floor(Math.random() * WRONG_GUESSES.length)];
          if (normalizeAnswer(guess) !== normalizeAnswer(word)) {
            this.submitAnswer(botPlayer.client, guess);
          }
        });
      }
      if (willSolve) {
        const solveDelay = 11000 + Math.floor(Math.random() * 14000);
        this.scheduleMatchTimer(match, solveDelay, () => {
          if (!match.roundActive || match.roundResolved) return;
          this.submitAnswer(botPlayer.client, word);
        });
      }
    }
  }

  submitAnswer(client, rawAnswer) {
    if (!client.matchId) return;
    const match = this.matches.get(client.matchId);
    if (!match || match.finished || !match.roundActive || match.roundResolved) return;

    const answer = String(rawAnswer || "").trim();
    if (!answer) return;

    const card = match.cards[match.currentRound - 1];
    const targetWord = String(card?.word || "").trim();
    const isCorrect = normalizeAnswer(answer) === normalizeAnswer(targetWord);

    const sender = match.players.find((p) => p.userId === client.userId);
    const opponent = match.players.find((p) => p.userId !== client.userId);
    if (!sender || !opponent) return;

    if (!isCorrect) {
      if (!client.isBot) {
        client.sendEvent("vocab-battle:answer-result", { correct: false });
      }
      if (!opponent.client.isBot) {
        opponent.client.sendEvent("vocab-battle:opponent-answer", { answer, correct: false });
      }
      return;
    }

    match.roundActive = false;
    match.roundResolved = true;
    this.clearMatchTimers(match);

    sender.score += 1;
    sender.diamonds += 1;
    opponent.diamonds = Math.max(0, opponent.diamonds - 1);

    if (!opponent.client.isBot) {
      opponent.client.sendEvent("vocab-battle:opponent-answer", { answer, correct: true });
    }

    this.emitToMatch(match, "vocab-battle:round-result", {
      winnerId: sender.userId,
      word: targetWord,
      players: this.playersSummary(match)
    });

    this.scheduleMatchTimer(match, RESULT_MS, () => this.startNextRound(match));
  }

  handleQuitOrDisconnect(client, reason = "player_quit") {
    this.removeFromQueue(client);
    const match = client.matchId ? this.matches.get(client.matchId) : null;
    if (!match || match.finished) {
      if (match && match.isRoom && match.rematchTimer) {
        clearTimeout(match.rematchTimer);
        match.rematchTimer = null;
        const other = match.players.find((p) => p.userId !== client.userId);
        if (other && !other.client.isBot) {
          other.client.sendEvent("vocab-battle:rematch-declined", { reason: "opponent_left" });
        }
        this.cleanupMatchReferences(match);
      }
      this.leaveWaitingRoom(client);
      return;
    }

    const other = match.players.find((p) => p.userId !== client.userId);
    if (other && !other.client.isBot) {
      other.client.sendEvent("vocab-battle:opponent-quit", { quitterId: client.userId });
    }
    this.finishMatch(match, reason, client.userId);
  }

  async finishMatch(match, reason = "completed", quitterId = null) {
    if (match.finished) return;
    match.finished = true;
    match.roundActive = false;
    this.clearMatchTimers(match);

    const [p1, p2] = match.players;
    let winnerId = null;
    let loserId = null;

    if (quitterId) {
      const winner = p1.userId === quitterId ? p2 : p1;
      const loser = p1.userId === quitterId ? p1 : p2;
      winnerId = winner.userId;
      loserId = loser.userId;
    } else if (p1.score > p2.score) {
      winnerId = p1.userId;
      loserId = p2.userId;
    } else if (p2.score > p1.score) {
      winnerId = p2.userId;
      loserId = p1.userId;
    }

    const canRematch = match.isRoom && !quitterId && !p1.client.isBot && !p2.client.isBot;
    const gameOverPayload = {
      winnerId,
      loserId,
      reason,
      quitterId,
      players: this.playersSummary(match),
      ...(canRematch ? { canRematch: true } : {})
    };

    this.emitToMatch(match, "vocab-battle:game-over", gameOverPayload);

    if (match.roomId) {
      this.rooms.delete(match.roomId);
      this.broadcastRoomList();
    }

    const durationMs = Math.max(0, Date.now() - match.startedAt);
    const rewardHelpers = getRewardHelpers();

    const savePromises = match.players.map(async (p) => {
      if (p.client.isBot || !p.client.userClient) return;
      const opp = p === p1 ? p2 : p1;
      const result = winnerId === null ? "draw" : winnerId === p.userId ? "win" : "loss";
      try {
        const res = await recordVocabBattleResult({
          userClient: p.client.userClient,
          profile: p.client.profile,
          opponentId: opp.client.isBot ? null : opp.userId,
          opponentSnapshot: opp.snapshot,
          result,
          roundsWon: p.score,
          roundsLost: opp.score,
          opponentElo: opp.client.elo || 1000,
          durationMs,
          rewardHelpers
        });
        if (res?.elo) p.client.elo = res.elo;
        if (res?.rewardResult?.profile) p.client.profile = res.rewardResult.profile;
      } catch {
      }
    });
    await Promise.allSettled(savePromises);

    if (canRematch) {
      match.rematchTimer = setTimeout(() => {
        match.rematchTimer = null;
        for (const p of match.players) {
          if (!p.client.isBot && p.client.matchId === match.gameId) {
            p.client.sendEvent("vocab-battle:rematch-declined", { reason: "timeout" });
          }
        }
        this.cleanupMatchReferences(match);
      }, REMATCH_TIMEOUT_MS);
    } else {
      this.cleanupMatchReferences(match);
    }
  }

  cleanupMatchReferences(match) {
    if (match.rematchTimer) {
      clearTimeout(match.rematchTimer);
      match.rematchTimer = null;
    }
    for (const p of match.players) {
      if (p.client.matchId === match.gameId) p.client.matchId = null;
      if (match.roomId && p.client.roomId === match.roomId) p.client.roomId = null;
    }
    this.matches.delete(match.gameId);
  }

  handleRematch(client) {
    if (!client.matchId) return;
    const match = this.matches.get(client.matchId);
    if (!match || !match.finished || !match.isRoom) return;
    match.rematchReady.add(client.userId);
    const other = match.players.find((p) => p.userId !== client.userId);
    if (!other || other.client.isBot || !this.clients.has(other.client.sid)) {
      if (match.rematchTimer) {
        clearTimeout(match.rematchTimer);
        match.rematchTimer = null;
      }
      client.sendEvent("vocab-battle:rematch-declined", { reason: "opponent_left" });
      this.cleanupMatchReferences(match);
      return;
    }
    if (match.rematchReady.size < 2) {
      other.client.sendEvent("vocab-battle:rematch-waiting", {});
      return;
    }
    if (match.rematchTimer) {
      clearTimeout(match.rematchTimer);
      match.rematchTimer = null;
    }
    const p1 = match.players[0].client;
    const p2 = match.players[1].client;
    const roomId = match.roomId;
    this.cleanupMatchReferences(match);
    this.startMatch(p1, p2, { isRoom: true, roomId });
  }

  attachSocket(wsAdapter, { cookieHeader = "" } = {}) {
    const sid = randomId(20);
    const client = {
      isBot: false,
      sid,
      ws: wsAdapter,
      authenticated: false,
      userId: null,
      profile: null,
      userClient: null,
      elo: 1000,
      roomId: null,
      matchId: null,
      botQueueTimer: null,
      pingTimer: null,
      sendRaw(text) {
        if (wsAdapter.readyState === 1) wsAdapter.send(text);
      },
      sendEvent(event, payload) {
        if (wsAdapter.readyState === 1) {
          wsAdapter.send(`42${JSON.stringify([event, payload])}`);
        }
      }
    };

    client.sendRaw(
      `0${JSON.stringify({
        sid,
        upgrades: [],
        pingInterval: PING_INTERVAL_MS,
        pingTimeout: PING_TIMEOUT_MS,
        maxPayload: 1000000
      })}`
    );

    client.pingTimer = setInterval(() => {
      if (wsAdapter.readyState === 1) {
        client.sendRaw("2");
      } else if (client.pingTimer) {
        clearInterval(client.pingTimer);
        client.pingTimer = null;
      }
    }, PING_INTERVAL_MS);

    const onDisconnect = () => {
      if (client.pingTimer) {
        clearInterval(client.pingTimer);
        client.pingTimer = null;
      }
      this.handleQuitOrDisconnect(client, "player_disconnected");
      this.clients.delete(sid);
    };

    wsAdapter.onClose(onDisconnect);

    wsAdapter.onMessage(async (raw) => {
      const msg = String(raw || "");
      if (!msg) return;
      if (msg === "2") {
        client.sendRaw("3");
        return;
      }
      if (msg === "3") {
        return;
      }
      if (msg === "41") {
        wsAdapter.close(1000, "Namespace disconnect");
        return;
      }
      if (msg.startsWith("40")) {
        let authObj = {};
        const rest = msg.slice(2).trim();
        if (rest.startsWith("{")) {
          try {
            authObj = JSON.parse(rest);
          } catch {
            authObj = {};
          }
        }
        const token = typeof authObj?.firebaseToken === "string"
          ? authObj.firebaseToken.trim()
          : typeof authObj?.token === "string"
            ? authObj.token.trim()
            : "";
        const headers = { cookie: cookieHeader || "" };
        if (token) headers.authorization = `Bearer ${token}`;
        const resolved = await resolveSession({ headers });
        if (!resolved) {
          client.sendRaw(`44${JSON.stringify({ message: "Authentication required" })}`);
          wsAdapter.close(1008, "Authentication required");
          return;
        }
        client.authenticated = true;
        client.userId = resolved.profile.id;
        client.profile = resolved.profile;
        client.userClient = resolved.userClient;
        client.elo = await this.fetchUserElo(resolved.profile.id);
        this.clients.set(sid, client);
        client.sendRaw(`40${JSON.stringify({ sid })}`);
        client.sendEvent("vocab-battle:room-list", this.buildRoomListPayload());
        return;
      }
      if (msg.startsWith("42")) {
        if (!client.authenticated) {
          client.sendEvent("error", { code: "UNAUTHORIZED", message: "Authentication required" });
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(msg.slice(2));
        } catch {
          return;
        }
        if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return;
        const [eventName, payload] = parsed;
        if (eventName === "join-vocab-battle") {
          this.handleJoinQueue(client);
        } else if (eventName === "leave-vocab-battle-queue") {
          this.removeFromQueue(client);
        } else if (eventName === "vocab-battle-answer") {
          this.submitAnswer(client, payload?.answer);
        } else if (eventName === "quit-vocab-battle") {
          this.handleQuitOrDisconnect(client, "player_quit");
        } else if (eventName === "create-vocab-battle-room") {
          this.handleCreateRoom(client, payload);
        } else if (eventName === "join-vocab-battle-room") {
          this.handleJoinRoom(client, payload);
        } else if (eventName === "leave-vocab-battle-room") {
          this.leaveWaitingRoom(client);
        } else if (eventName === "get-vocab-battle-rooms") {
          client.sendEvent("vocab-battle:room-list", this.buildRoomListPayload());
        } else if (eventName === "vocab-battle-rematch") {
          this.handleRematch(client);
        }
      }
    });
  }
}

let singletonEngine = null;

export function createVocabBattleEngine() {
  return new VocabBattleEngine();
}

export function getVocabBattleEngine() {
  if (!singletonEngine) {
    singletonEngine = new VocabBattleEngine();
  }
  return singletonEngine;
}
