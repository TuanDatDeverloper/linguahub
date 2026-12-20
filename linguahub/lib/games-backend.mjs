import { createAnonClient } from "./supabase.mjs";
import { applyProfileRewards, decodeProtectedPayload } from "./dashboard-backend.mjs";

export const SOLO_GAMES = new Set([
  "word-shooter",
  "word-rain",
  "spelling-bee",
  "word-match",
  "quiz-meteor",
  "word-guess",
  "bubble-pop",
  "fruit-toss",
  "sky-runner",
  "bridge-builder"
]);

export const ALL_GAMES = new Set(["vocab-battle", ...SOLO_GAMES]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clampInt(value, min, max, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function normalizeIsoTimestamp(value) {
  if (value === null || value === undefined || value === "") return null;
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) {
    const ms = Number(raw);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return new Date(ms).toISOString();
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

export function formatGameUser(profileRow) {
  if (!profileRow) {
    return {
      userId: null,
      username: null,
      displayName: "Learner",
      photoURL: null,
      avatarFrame: null,
      background: null,
      isPremium: true,
      selected_avatar_frame: null,
      selected_background: null,
      selected_badge: null,
      level: 1,
      premium: { status: "active", is_lifetime: true, expires_at: null, activated_at: null, price_id: null, total_months: 0 },
      role: null
    };
  }
  const selectedFrame = profileRow.selected_avatar_frame || null;
  const selectedBg = profileRow.selected_background || null;
  const avatarFrame = selectedFrame?.image_url
    ? { imageUrl: selectedFrame.image_url, config: selectedFrame.config || undefined }
    : profileRow.avatarFrame || null;
  const background = selectedBg?.image_url
    ? { imageUrl: selectedBg.image_url }
    : profileRow.background || null;
  const premiumObj = profileRow.premium && typeof profileRow.premium === "object"
    ? profileRow.premium
    : { status: "active", is_lifetime: true, expires_at: null, activated_at: null, price_id: null, total_months: 0 };
  return {
    userId: profileRow.id || profileRow.userId || null,
    username: profileRow.username || null,
    displayName: profileRow.display_name || profileRow.displayName || profileRow.username || "Learner",
    photoURL: profileRow.photo_url || profileRow.photoURL || null,
    avatarFrame,
    background,
    isPremium: true,
    selected_avatar_frame: selectedFrame,
    selected_background: selectedBg,
    selected_badge: profileRow.selected_badge || null,
    level: Math.max(1, Number(profileRow.level || 1)),
    premium: premiumObj,
    role: profileRow.role || null
  };
}

export async function fetchPublicProfilesMap(userIds) {
  const uniqueIds = Array.from(new Set((userIds || []).filter((id) => typeof id === "string" && UUID_RE.test(id))));
  const map = new Map();
  if (!uniqueIds.length) return map;
  const anon = createAnonClient();
  const { data } = await anon
    .from("public_profiles")
    .select("id,username,display_name,photo_url,level,premium,role,selected_avatar_frame,selected_background,selected_badge")
    .in("id", uniqueIds);
  for (const row of data || []) {
    map.set(row.id, row);
  }
  return map;
}

function computeSoloRewards({ score, victory, milestonesCleared, wordsCleared }) {
  const baseXp = victory ? 30 : 12;
  const progressXp = Math.min(25, Math.floor(wordsCleared / 2) * 2 + milestonesCleared * 5);
  const scoreBonusXp = Math.min(15, Math.floor(score / 1000));
  const xpEarned = clampInt(baseXp + progressXp + scoreBonusXp, 5, 70, 12);

  const baseDiamonds = victory ? 12 : 4;
  const progressDiamonds = Math.min(15, milestonesCleared * 2 + Math.floor(wordsCleared / 5));
  const diamondsEarned = clampInt(baseDiamonds + progressDiamonds, 2, 30, 4);
  return { xpEarned, diamondsEarned };
}

function computeEloDelta(myElo, opponentElo, result) {
  const k = 32;
  const expected = 1 / (1 + Math.pow(10, (opponentElo - myElo) / 400));
  const actual = result === "win" ? 1 : result === "draw" ? 0.5 : 0;
  return Math.round(k * (actual - expected));
}

function formatBattleStatsResponse(userId, row) {
  if (!row) {
    return {
      userId,
      elo: 1000,
      totalGames: 0,
      totalWins: 0,
      totalLosses: 0,
      totalDraws: 0,
      totalRoundsWon: 0,
      winRate: 0,
      currentWinStreak: 0,
      bestWinStreak: 0,
      lastPlayedAt: null
    };
  }
  const totalGames = Math.max(0, Number(row.total_games || 0));
  const totalWins = Math.max(0, Number(row.total_wins || 0));
  const winRate = totalGames > 0 ? Math.round((totalWins / totalGames) * 100) : 0;
  return {
    userId: row.user_id,
    elo: Math.max(0, Number(row.elo ?? 1000)),
    totalGames,
    totalWins,
    totalLosses: Math.max(0, Number(row.total_losses || 0)),
    totalDraws: Math.max(0, Number(row.total_draws || 0)),
    totalRoundsWon: Math.max(0, Number(row.total_rounds_won || 0)),
    winRate,
    currentWinStreak: Math.max(0, Number(row.current_win_streak || 0)),
    bestWinStreak: Math.max(0, Number(row.best_win_streak || 0)),
    lastPlayedAt: row.last_played_at ? Date.parse(row.last_played_at) : null
  };
}

export async function recordVocabBattleResult({
  userClient,
  profile,
  opponentId = null,
  opponentSnapshot = null,
  result,
  roundsWon = 0,
  roundsLost = 0,
  opponentElo = 1000,
  durationMs = 0,
  tz = "Asia/Ho_Chi_Minh",
  rewardHelpers
}) {
  const safeResult = result === "win" || result === "draw" ? result : "loss";
  const safeRoundsWon = clampInt(roundsWon, 0, 100, 0);
  const safeRoundsLost = clampInt(roundsLost, 0, 100, 0);
  const safeOpponentElo = clampInt(opponentElo, 100, 4000, 1000);
  const safeDurationMs = clampInt(durationMs, 0, 3600000, 0);

  const { data: existingStats } = await userClient
    .from("vocab_battle_stats")
    .select("*")
    .eq("user_id", profile.id)
    .maybeSingle();

  const currentElo = existingStats ? Number(existingStats.elo ?? 1000) : 1000;
  const eloDelta = computeEloDelta(currentElo, safeOpponentElo, safeResult);
  const nextElo = Math.max(100, currentElo + eloDelta);
  const nextGames = Number(existingStats?.total_games || 0) + 1;
  const nextWins = Number(existingStats?.total_wins || 0) + (safeResult === "win" ? 1 : 0);
  const nextLosses = Number(existingStats?.total_losses || 0) + (safeResult === "loss" ? 1 : 0);
  const nextDraws = Number(existingStats?.total_draws || 0) + (safeResult === "draw" ? 1 : 0);
  const nextRoundsWon = Number(existingStats?.total_rounds_won || 0) + safeRoundsWon;
  const prevStreak = Number(existingStats?.current_win_streak || 0);
  const nextStreak = safeResult === "win" ? prevStreak + 1 : 0;
  const nextBestStreak = Math.max(Number(existingStats?.best_win_streak || 0), nextStreak);
  const nowIso = new Date().toISOString();

  await userClient.from("vocab_battle_stats").upsert(
    {
      user_id: profile.id,
      elo: nextElo,
      total_games: nextGames,
      total_wins: nextWins,
      total_losses: nextLosses,
      total_draws: nextDraws,
      total_rounds_won: nextRoundsWon,
      current_win_streak: nextStreak,
      best_win_streak: nextBestStreak,
      last_played_at: nowIso,
      updated_at: nowIso
    },
    { onConflict: "user_id" }
  );

  const baseXp = safeResult === "win" ? 40 : safeResult === "draw" ? 25 : 15;
  const xpEarned = clampInt(baseXp + safeRoundsWon * 5, 10, 120, 15);
  const diamondsEarned = clampInt(
    safeRoundsWon - safeRoundsLost + (safeResult === "win" ? 5 : 0),
    -20,
    50,
    0
  );

  const validOpponentId = typeof opponentId === "string" && UUID_RE.test(opponentId) ? opponentId : null;
  const { data: sessionRow } = await userClient
    .from("game_sessions")
    .insert({
      user_id: profile.id,
      game: "vocab-battle",
      deck_id: null,
      deck_name: null,
      score: safeRoundsWon,
      victory: safeResult === "win",
      milestones_cleared: null,
      milestones_total: null,
      words_cleared: safeRoundsWon,
      duration_ms: safeDurationMs,
      result: safeResult,
      opponent_id: validOpponentId,
      opponent_snapshot: opponentSnapshot || null,
      xp_earned: xpEarned,
      diamonds_earned: diamondsEarned
    })
    .select("id")
    .maybeSingle();

  const rewardResult = rewardHelpers
    ? await applyProfileRewards(
        userClient,
        profile,
        {
          xpDelta: xpEarned,
          diamondsDelta: diamondsEarned,
          activityType: "vocabulary",
          activityCount: Math.max(1, safeRoundsWon),
          activeSeconds: Math.max(10, Math.round(safeDurationMs / 1000)),
          tz,
          autoMissionType: "vocabulary"
        },
        rewardHelpers
      )
    : null;

  return {
    sessionId: sessionRow?.id || null,
    elo: nextElo,
    eloDelta,
    xpEarned,
    diamondsEarned,
    rewardResult
  };
}

export async function handleGamesApi(req, res, url, ctx) {
  const { method, pathname, helpers } = ctx;
  const {
    sendJson,
    requireAuth,
    parseJsonBody,
    cookieHeaders,
    getTimezone,
    rewardHelpers
  } = helpers;

  if (pathname === "/api/games/sessions" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    if (!body) {
      sendJson(req, res, 400, { status: "error", message: "Invalid JSON body", data: null }, cookieHeaders(resolved));
      return true;
    }
    const payload = decodeProtectedPayload(body);
    const game = String(payload?.game || "").trim().toLowerCase();
    if (!SOLO_GAMES.has(game)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid game identifier", data: null }, cookieHeaders(resolved));
      return true;
    }

    const score = clampInt(payload?.score, 0, 1000000, 0);
    const milestonesCleared = clampInt(payload?.milestones_cleared, 0, 10000, 0);
    const milestonesTotal = clampInt(payload?.milestones_total, 0, 10000, 0);
    const wordsCleared = clampInt(payload?.words_cleared, 0, 10000, 0);
    const durationMs = clampInt(payload?.duration_ms, 0, 3600000, 0);
    const victory = Boolean(payload?.victory);
    const deckId = payload?.deck_id ? String(payload.deck_id).trim().slice(0, 128) : null;
    let deckName = payload?.deck_name ? String(payload.deck_name).trim().slice(0, 200) : null;

    if (deckId && !deckName) {
      const { data: deckRow } = await resolved.userClient
        .from("vocabulary_decks")
        .select("name")
        .eq("id", deckId)
        .maybeSingle();
      if (deckRow?.name) deckName = deckRow.name;
    }

    const { xpEarned, diamondsEarned } = computeSoloRewards({
      score,
      victory,
      milestonesCleared,
      wordsCleared
    });

    const { data: inserted, error: insertErr } = await resolved.userClient
      .from("game_sessions")
      .insert({
        user_id: resolved.profile.id,
        game,
        deck_id: deckId,
        deck_name: deckName,
        score,
        victory,
        milestones_cleared: milestonesCleared,
        milestones_total: milestonesTotal,
        words_cleared: wordsCleared,
        duration_ms: durationMs,
        result: null,
        opponent_id: null,
        opponent_snapshot: null,
        xp_earned: xpEarned,
        diamonds_earned: diamondsEarned
      })
      .select("id")
      .single();

    if (insertErr) {
      sendJson(req, res, 500, { status: "error", message: insertErr.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const tz = getTimezone(req, url);
    const rewardResult = await applyProfileRewards(
      resolved.userClient,
      resolved.profile,
      {
        xpDelta: xpEarned,
        diamondsDelta: diamondsEarned,
        activityType: "vocabulary",
        activityCount: Math.max(1, wordsCleared || 1),
        activeSeconds: Math.max(5, Math.round(durationMs / 1000)),
        tz,
        autoMissionType: "vocabulary"
      },
      rewardHelpers
    );

    sendJson(
      req,
      res,
      201,
      {
        status: "success",
        message: "Game session recorded",
        data: {
          session_id: inserted.id,
          xp_earned: rewardResult.xpEarned,
          diamonds_earned: rewardResult.diamondsEarned,
          level_state: rewardResult.levelState
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/games/feed" && method === "GET") {
    const limit = clampInt(url.searchParams.get("limit"), 1, 50, 12);
    const beforeIso = normalizeIsoTimestamp(url.searchParams.get("before"));
    const gameFilter = String(url.searchParams.get("game") || "").trim().toLowerCase();
    const userFilter = String(url.searchParams.get("user_id") || "").trim();

    const anon = createAnonClient();
    let query = anon
      .from("game_sessions")
      .select("id,user_id,game,deck_name,score,victory,milestones_cleared,milestones_total,result,opponent_id,opponent_snapshot,created_at")
      .or("game.neq.vocab-battle,result.in.(win,draw)")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);

    if (beforeIso) query = query.lt("created_at", beforeIso);
    if (gameFilter && ALL_GAMES.has(gameFilter)) query = query.eq("game", gameFilter);
    if (userFilter && UUID_RE.test(userFilter)) query = query.eq("user_id", userFilter);

    const { data: rows, error } = await query;
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null });
      return true;
    }

    const list = rows || [];
    const hasMore = list.length > limit;
    const pageRows = hasMore ? list.slice(0, limit) : list;

    const userIds = [];
    for (const r of pageRows) {
      if (r.user_id) userIds.push(r.user_id);
      if (r.opponent_id) userIds.push(r.opponent_id);
    }
    const profileMap = await fetchPublicProfilesMap(userIds);

    const activities = pageRows.map((r) => {
      const isBattle = r.game === "vocab-battle";
      const oppProfile = r.opponent_id ? profileMap.get(r.opponent_id) : null;
      const opponent = isBattle
        ? oppProfile
          ? formatGameUser(oppProfile)
          : r.opponent_snapshot
            ? formatGameUser(r.opponent_snapshot)
            : null
        : null;
      return {
        id: r.id,
        game: r.game,
        createdAt: r.created_at ? Date.parse(r.created_at) : Date.now(),
        user: formatGameUser(profileMap.get(r.user_id)),
        score: isBattle ? null : Number(r.score ?? 0),
        victory: isBattle ? null : Boolean(r.victory),
        deckName: isBattle ? null : r.deck_name || null,
        milestonesCleared: isBattle ? null : Number(r.milestones_cleared ?? 0),
        milestonesTotal: isBattle ? null : Number(r.milestones_total ?? 0),
        result: isBattle ? r.result || "win" : null,
        opponent
      };
    });

    sendJson(req, res, 200, {
      status: "success",
      message: "Games feed retrieved successfully",
      data: {
        activities,
        has_more: hasMore
      }
    });
    return true;
  }

  if (pathname === "/api/games/top-players" && method === "GET") {
    const limit = clampInt(url.searchParams.get("limit"), 1, 50, 10);
    const hasExplicitWindow = url.searchParams.has("window_hours");
    const windowHours = clampInt(url.searchParams.get("window_hours"), 1, 720, 24);
    const sinceIso = new Date(Date.now() - windowHours * 3600000).toISOString();

    const anon = createAnonClient();
    let { data: rows, error } = await anon
      .from("game_sessions")
      .select("user_id,game,score,victory")
      .neq("game", "vocab-battle")
      .gt("score", 0)
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: false })
      .limit(2000);

    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null });
      return true;
    }

    if ((!rows || rows.length === 0) && !hasExplicitWindow) {
      const fallback = await anon
        .from("game_sessions")
        .select("user_id,game,score,victory")
        .neq("game", "vocab-battle")
        .gt("score", 0)
        .order("created_at", { ascending: false })
        .limit(2000);
      if (!fallback.error && fallback.data) {
        rows = fallback.data;
      }
    }

    const byGame = new Map();
    const userIds = new Set();
    for (const r of rows || []) {
      if (!SOLO_GAMES.has(r.game) || !r.user_id) continue;
      userIds.add(r.user_id);
      let playersMap = byGame.get(r.game);
      if (!playersMap) {
        playersMap = new Map();
        byGame.set(r.game, playersMap);
      }
      const prev = playersMap.get(r.user_id) || {
        userId: r.user_id,
        totalScore: 0,
        bestScore: 0,
        sessions: 0,
        victories: 0
      };
      const sc = Math.max(0, Number(r.score || 0));
      prev.totalScore += sc;
      prev.bestScore = Math.max(prev.bestScore, sc);
      prev.sessions += 1;
      if (r.victory) prev.victories += 1;
      playersMap.set(r.user_id, prev);
    }

    const profileMap = await fetchPublicProfilesMap(Array.from(userIds));
    const games = [];
    for (const [game, playersMap] of byGame.entries()) {
      const ranked = Array.from(playersMap.values())
        .sort((a, b) => b.totalScore - a.totalScore || b.bestScore - a.bestScore)
        .slice(0, limit)
        .map((p, idx) => ({
          rank: idx + 1,
          userId: p.userId,
          totalScore: p.totalScore,
          bestScore: p.bestScore,
          sessions: p.sessions,
          victories: p.victories,
          user: formatGameUser(profileMap.get(p.userId))
        }));
      if (ranked.length > 0) {
        games.push({ game, players: ranked });
      }
    }

    sendJson(req, res, 200, {
      status: "success",
      message: "Top players retrieved successfully",
      data: {
        window_hours: windowHours,
        games
      }
    });
    return true;
  }

  if (pathname === "/api/vocab-battle/leaderboard" && method === "GET") {
    const limit = clampInt(url.searchParams.get("limit"), 1, 100, 50);
    const anon = createAnonClient();
    const { data: rows, error } = await anon
      .from("vocab_battle_stats")
      .select("user_id,elo,total_games,total_wins,total_losses,total_draws,total_rounds_won")
      .gt("total_games", 0)
      .order("elo", { ascending: false })
      .order("total_wins", { ascending: false })
      .order("total_rounds_won", { ascending: false })
      .limit(limit);

    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null });
      return true;
    }

    const list = rows || [];
    const profileMap = await fetchPublicProfilesMap(list.map((r) => r.user_id));
    const leaderboard = list.map((r, idx) => {
      const u = formatGameUser(profileMap.get(r.user_id));
      const totalGames = Math.max(0, Number(r.total_games || 0));
      const totalWins = Math.max(0, Number(r.total_wins || 0));
      return {
        rank: idx + 1,
        userId: r.user_id,
        username: u.username,
        displayName: u.displayName,
        photoURL: u.photoURL,
        avatarFrame: u.avatarFrame,
        background: u.background,
        isPremium: u.isPremium,
        selected_badge: u.selected_badge,
        level: u.level,
        elo: Math.max(0, Number(r.elo ?? 1000)),
        totalGames,
        totalWins,
        totalLosses: Math.max(0, Number(r.total_losses || 0)),
        totalDraws: Math.max(0, Number(r.total_draws || 0)),
        totalRoundsWon: Math.max(0, Number(r.total_rounds_won || 0)),
        winRate: totalGames > 0 ? Math.round((totalWins / totalGames) * 100) : 0
      };
    });

    sendJson(req, res, 200, { status: "success", message: "OK", data: leaderboard });
    return true;
  }

  const battleActivityMatch = /^\/api\/vocab-battle\/activity\/([^/]+)$/.exec(pathname);
  if (battleActivityMatch && method === "GET") {
    const rawTarget = decodeURIComponent(battleActivityMatch[1]).trim();
    const anon = createAnonClient();
    let targetUserId = rawTarget;

    if (!UUID_RE.test(rawTarget)) {
      const { data: profileByName } = await anon
        .from("public_profiles")
        .select("id")
        .eq("username", rawTarget.toLowerCase())
        .maybeSingle();
      if (!profileByName?.id) {
        sendJson(req, res, 200, {
          status: "success",
          message: "OK",
          data: formatBattleStatsResponse(rawTarget, null)
        });
        return true;
      }
      targetUserId = profileByName.id;
    }

    const { data: statsRow, error } = await anon
      .from("vocab_battle_stats")
      .select("*")
      .eq("user_id", targetUserId)
      .maybeSingle();

    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null });
      return true;
    }

    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: formatBattleStatsResponse(targetUserId, statsRow)
    });
    return true;
  }

  return false;
}
