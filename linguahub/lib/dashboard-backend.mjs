import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createAnonClient } from "./supabase.mjs";

export const LEVEL_MILESTONES_CONFIG = [
  { level: 1, title: "Newcomer", min_xp: 0, reward_diamonds: 0, diamonds: 0 },
  { level: 2, title: "Learner", min_xp: 250, reward_diamonds: 30, diamonds: 30 },
  { level: 3, title: "Explorer", min_xp: 600, reward_diamonds: 50, diamonds: 50 },
  { level: 5, title: "Speaker", min_xp: 1500, reward_diamonds: 100, diamonds: 100 },
  { level: 10, title: "Master", min_xp: 4000, reward_diamonds: 300, diamonds: 300 }
];

export const STREAK_MILESTONES_CONFIG = [
  { days: 3, badge_code: "streak_3d", diamonds: 20, freeze_gift: 0, emit_feed: false },
  { days: 7, badge_code: "streak_7d", diamonds: 50, freeze_gift: 0, emit_feed: false },
  { days: 14, badge_code: "streak_14d", diamonds: 100, freeze_gift: 0, emit_feed: false },
  { days: 30, badge_code: "streak_30d", diamonds: 200, freeze_gift: 1, frame_code: "frame_30d", emit_feed: true },
  { days: 60, badge_code: "streak_60d", diamonds: 350, freeze_gift: 1, emit_feed: true },
  { days: 90, badge_code: "streak_90d", diamonds: 500, freeze_gift: 1, background_code: "bg_streak_90d", emit_feed: true },
  { days: 120, badge_code: "streak_120d", diamonds: 700, freeze_gift: 2, emit_feed: true },
  { days: 180, badge_code: "streak_180d", diamonds: 1000, freeze_gift: 2, background_code: "bg_streak_180d", emit_feed: true },
  { days: 270, badge_code: "streak_270d", diamonds: 1800, freeze_gift: 2, frame_code: "frame_270d", emit_feed: true },
  { days: 365, badge_code: "streak_365d", diamonds: 3000, freeze_gift: 3, frame_code: "frame_year_dragon", background_code: "bg_year_dragon", emit_feed: true }
];

const MAX_LEVEL = 100;

export function thresholdForLevel(lv) {
  if (lv <= 1) return 0;
  if (lv === 2) return 250;
  if (lv === 3) return 600;
  if (lv === 4) return 1000;
  if (lv === 5) return 1500;
  return 1500 + (lv - 5) * 500;
}

export function computeLevelMetrics(rawXp) {
  const totalXp = Math.max(0, Math.floor(Number(rawXp) || 0));
  let level = 1;
  while (level < MAX_LEVEL && totalXp >= thresholdForLevel(level + 1)) {
    level += 1;
  }
  const isMax = level >= MAX_LEVEL;
  const curFloor = thresholdForLevel(level);
  const nextFloor = isMax ? curFloor : thresholdForLevel(level + 1);
  const currentXp = totalXp - curFloor;
  const nextLevelXp = isMax ? 0 : nextFloor - curFloor;
  const xpToNextLevel = isMax ? 0 : Math.max(0, nextFloor - totalXp);
  const progressPct = isMax || nextLevelXp <= 0
    ? 100
    : Math.min(100, Math.max(0, Math.round((currentXp / nextLevelXp) * 100)));
  return {
    level,
    totalXp,
    currentXp,
    nextLevelXp,
    xpToNextLevel,
    progressPct,
    isMax
  };
}

export function buildLevelState(profile) {
  const m = computeLevelMetrics(profile?.xp || 0);
  return {
    level: m.level,
    level_number: m.level,
    xp: m.totalXp,
    total_xp: m.totalXp,
    current_xp: m.currentXp,
    next_level_xp: m.nextLevelXp,
    xp_to_next_level: m.xpToNextLevel,
    progress_pct: m.progressPct,
    progress_percent: m.progressPct,
    is_max: m.isMax
  };
}

export function buildStreakState(profile, timeZone, isoDateFn) {
  const todayStr = isoDateFn(timeZone);
  const checkedInToday =
    profile.last_streak_day === todayStr ||
    (Array.isArray(profile.checkin_dates) && profile.checkin_dates.includes(todayStr));
  const currentStreak = profile.current_streak || 0;
  const claimedSet = new Set(profile.claimed_streak_milestones || []);
  const pendingMilestoneCount = STREAK_MILESTONES_CONFIG.filter(
    (m) => currentStreak >= m.days && !claimedSet.has(m.days)
  ).length;
  return {
    current_streak: currentStreak,
    longest_streak: profile.longest_streak || 0,
    freeze_count: profile.freeze_count || 0,
    last_activity_date: profile.last_streak_date,
    last_streak_date: profile.last_streak_date,
    has_checked_in_today: checkedInToday,
    checkin_dates: profile.checkin_dates || [],
    claimed_milestones: profile.claimed_streak_milestones || [],
    pending_milestone_count: pendingMilestoneCount
  };
}

export function decodeProtectedPayload(body) {
  if (!body || typeof body !== "object") return {};
  if (typeof body.data === "string") {
    const parts = body.data.split(".");
    if (parts.length === 3 && parts[1]) {
      try {
        const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
        const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
        const parsed = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
        if (parsed && typeof parsed === "object") return parsed;
      } catch {
      }
    }
  }
  if (body.data && typeof body.data === "object" && !Array.isArray(body.data)) {
    return body.data;
  }
  return body;
}

function addDaysToIsoDate(isoDate, deltaDays) {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + deltaDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function computeLeaderboardRange(period, timeZone, isoDateFn) {
  const toDate = isoDateFn(timeZone, 0);
  let fromDate = toDate;
  if (period === "monthly") {
    fromDate = `${toDate.slice(0, 7)}-01`;
  } else {
    const dt = new Date(`${toDate}T00:00:00Z`);
    const weekdayOffset = (dt.getUTCDay() + 6) % 7;
    fromDate = addDaysToIsoDate(toDate, -weekdayOffset);
  }
  return {
    from_unix_day: Math.floor(Date.parse(`${fromDate}T00:00:00Z`) / 86400000),
    to_unix_day: Math.floor(Date.parse(`${toDate}T00:00:00Z`) / 86400000),
    from_date: fromDate,
    to_date: toDate
  };
}

export async function recordDailyActivity(userClient, userId, dateStr, deltas = {}) {
  const { data: existing } = await userClient
    .from("daily_activity")
    .select("*")
    .eq("user_id", userId)
    .eq("activity_date", dateStr)
    .maybeSingle();

  const row = {
    user_id: userId,
    activity_date: dateStr,
    active_time_seconds: Math.max(0, Number(existing?.active_time_seconds || 0) + Number(deltas.active_time_seconds || 0)),
    diamonds_earned: Math.max(0, Number(existing?.diamonds_earned || 0) + Number(deltas.diamonds_earned || 0)),
    xp_earned: Math.max(0, Number(existing?.xp_earned || 0) + Number(deltas.xp_earned || 0)),
    shadowing: Math.max(0, Number(existing?.shadowing || 0) + Number(deltas.shadowing || 0)),
    dictation: Math.max(0, Number(existing?.dictation || 0) + Number(deltas.dictation || 0)),
    vocabulary: Math.max(0, Number(existing?.vocabulary || 0) + Number(deltas.vocabulary || 0)),
    exam: Math.max(0, Number(existing?.exam || 0) + Number(deltas.exam || 0)),
    checked_in: Boolean(existing?.checked_in || deltas.checked_in),
    updated_at: new Date().toISOString()
  };

  await userClient
    .from("daily_activity")
    .upsert(row, { onConflict: "user_id,activity_date" });

  return row;
}

export async function applyProfileRewards(userClient, profile, opts, helpers) {
  const {
    xpDelta = 0,
    diamondsDelta = 0,
    activityType = null,
    activityCount = 1,
    activeSeconds = 0,
    checkedIn = false,
    tz = "Asia/Ho_Chi_Minh",
    autoMissionType = null,
    extraProfileFields = {}
  } = opts || {};

  const todayStr = helpers.isoDateInTimezone(tz);
  const nextXp = Math.max(0, Number(profile.xp || 0) + Math.max(0, Number(xpDelta || 0)));
  const metrics = computeLevelMetrics(nextXp);
  const nextDiamonds = Math.max(0, Number(profile.diamonds || 0) + Number(diamondsDelta || 0));

  const updateFields = {
    ...extraProfileFields,
    xp: metrics.totalXp,
    level: metrics.level,
    level_xp: metrics.currentXp,
    next_level_xp: metrics.nextLevelXp,
    diamonds: nextDiamonds,
    updated_at: new Date().toISOString()
  };

  if (autoMissionType) {
    const baseMissions = helpers.isValidMissionsPayload(profile.missions, todayStr)
      ? profile.missions
      : helpers.createDefaultMissions(todayStr);
    const items = baseMissions.items.map((item) => {
      if (item.type !== autoMissionType) return item;
      const nextStatus = item.status === "claimed" ? "claimed" : "completed";
      return {
        ...item,
        status: nextStatus,
        attempts: typeof item.attempts === "number" ? item.attempts + 1 : item.attempts
      };
    });
    updateFields.missions = { date: todayStr, items };
  }

  const { data: updated, error } = await userClient
    .from("profiles")
    .update(updateFields)
    .eq("id", profile.id)
    .select("*")
    .single();

  const nextProfile = !error && updated ? helpers.normalizeProfileRow(updated) : { ...profile, ...updateFields };

  const activityDeltas = {
    xp_earned: Math.max(0, Number(xpDelta || 0)),
    diamonds_earned: Math.max(0, Number(diamondsDelta || 0)),
    active_time_seconds: Math.max(0, Number(activeSeconds || 0)),
    checked_in: Boolean(checkedIn)
  };
  if (activityType && ["shadowing", "dictation", "vocabulary", "exam"].includes(activityType)) {
    activityDeltas[activityType] = Math.max(0, Number(activityCount || 1));
  }
  await recordDailyActivity(userClient, profile.id, todayStr, activityDeltas);

  return {
    profile: nextProfile,
    levelState: buildLevelState(nextProfile),
    diamondsEarned: Math.max(0, Number(diamondsDelta || 0)),
    xpEarned: Math.max(0, Number(xpDelta || 0))
  };
}

function mapVocabRowToCard(row) {
  const payload = row.card_payload && typeof row.card_payload === "object" ? row.card_payload : {};
  const dict = payload.dictionary && typeof payload.dictionary === "object" ? payload.dictionary : {};
  const vc = payload.vocabularyCard && typeof payload.vocabularyCard === "object" ? payload.vocabularyCard : {};
  const word = row.word || payload.word || vc.word || dict.word || "";
  const explanation = payload.explanation || vc.explanation || dict.explanation || payload.meaning || { vi: payload.translation?.vi || "", en: "" };
  const translation = payload.translation || vc.translation || dict.translation || { vi: typeof payload.meaning === "string" ? payload.meaning : "", en: word };
  const phonetics = payload.phonetics || vc.phonetics || dict.phonetics || (payload.phonetic ? [payload.phonetic] : []);
  const example = payload.example || vc.example || dict.example || null;
  return {
    _id: row.card_id || row.id,
    card_id: row.card_id || row.id,
    word,
    explanation,
    type: payload.type || vc.type || dict.type || payload.part_of_speech || "noun",
    phonetics,
    group_name: payload.group_name || payload.group || "",
    group_id: row.group_id || payload.group_id || null,
    deck_id: row.deck_id || payload.deck_id || null,
    example,
    translation,
    image_url: payload.image_url || vc.image_url || null,
    state: row.state || "learning",
    next_review_at: row.next_review_at || row.created_at
  };
}

function computeSm2Schedule(existing, rating) {
  const r = Math.max(1, Math.min(4, Number(rating) || 3));
  let ease = Number(existing?.ease_factor || 2.5);
  let reps = Number(existing?.repetitions || 0);
  let interval = Number(existing?.interval_days || 0);
  let state = existing?.state || "learning";

  let nextReviewMs = Date.now();
  if (r === 1) {
    reps = 0;
    interval = 0;
    ease = Math.max(1.3, ease - 0.2);
    state = "learning";
    nextReviewMs += 10 * 60 * 1000;
  } else if (r === 2) {
    reps = Math.max(1, reps);
    interval = Math.max(1, interval > 0 ? Math.round(interval * 1.2) : 1);
    ease = Math.max(1.3, ease - 0.15);
    state = interval >= 7 ? "reviewing" : "learning";
    nextReviewMs += interval * 86400000;
  } else if (r === 3) {
    reps += 1;
    if (reps === 1) interval = 1;
    else if (reps === 2) interval = 3;
    else interval = Math.max(1, Math.round(interval * ease));
    state = interval >= 21 ? "mastered" : interval >= 3 ? "reviewing" : "learning";
    nextReviewMs += interval * 86400000;
  } else {
    reps += 1;
    ease = Math.min(3.0, ease + 0.15);
    if (reps === 1) interval = 4;
    else interval = Math.max(4, Math.round(interval * ease * 1.3));
    state = interval >= 21 ? "mastered" : "reviewing";
    nextReviewMs += interval * 86400000;
  }

  return {
    ease_factor: Number(ease.toFixed(2)),
    repetitions: reps,
    interval_days: interval,
    state,
    next_review_at: new Date(nextReviewMs).toISOString(),
    isCorrect: r >= 2
  };
}

function formatLeaderboardUser(profileRow) {
  return {
    uid: profileRow.id,
    username: profileRow.username || null,
    displayName: profileRow.display_name || "Learner",
    photoURL: profileRow.photo_url || "/assets/images/favicon/logo.png",
    selected_avatar_frame: profileRow.selected_avatar_frame ?? null,
    selected_background: profileRow.selected_background ?? null,
    selected_badge: profileRow.selected_badge ?? null,
    level: Number(profileRow.level ?? 1),
    premium: profileRow.premium || { status: "active", is_lifetime: true, expires_at: null },
    role: profileRow.role || null
  };
}

const CAPTURED_YOUTUBE_META = {
  "stranger-things-5-official-trailer-netflix": {
    _id: "696d056d44e458858732f307",
    title: "Stranger Things 5 | Official Trailer | Netflix",
    slug: "stranger-things-5-official-trailer-netflix",
    difficulty: "B1",
    thumbnail: "/assets/assets/lessons/696d056d44e458858732f307/thumbnail-696d056d44e458858732f307-1768752493258.jpg",
    type: "youtube",
    is_pro: false,
    view_count: 0,
    fake_count: 0,
    total_view_count: 23282
  },
  "kikis-delivery-service-official-english-trailer": {
    _id: "686f7e607c5fd89a7883eec3",
    title: "KIKI'S DELIVERY SERVICE | Official English Trailer",
    slug: "kikis-delivery-service-official-english-trailer",
    difficulty: "B1",
    thumbnail: "/assets/assets/lessons/686f7e607c5fd89a7883eec3/thumbnail-J7BQpBD8LCWNgALrJr95C.webp.webp",
    type: "youtube",
    is_pro: false,
    view_count: 0,
    fake_count: 0,
    total_view_count: 103236
  },
  "tom-jerry-official-trailer": {
    _id: "68b80e6db51868ee1bfd872c",
    title: "TOM & JERRY - Official Trailer",
    slug: "tom-jerry-official-trailer",
    difficulty: "B2",
    thumbnail: "/assets/assets/lessons/68b80e6db51868ee1bfd872c/thumbnail-68b80e6db51868ee1bfd872c-1756892781547.jpg",
    type: "youtube",
    is_pro: false,
    view_count: 0,
    fake_count: 0,
    total_view_count: 22523
  },
  "mass-crocodile-hatching": {
    _id: "684e358271f8f4d140d52748",
    title: "Mass Crocodile Hatching",
    slug: "mass-crocodile-hatching",
    difficulty: "B2",
    thumbnail: "/assets/assets/lessons/684e358271f8f4d140d52748/thumbnail-6JyxkPwF-zXpYCsdeC4qp.webp",
    type: "youtube",
    is_pro: false,
    view_count: 0,
    fake_count: 0,
    total_view_count: 9327
  }
};

async function buildDailyLessonsList(dataDir, publicDir, assetReader = null) {
  let buildId = assetReader?.buildId || "5yvq-OgoPecVqxR6LR8-B";
  if (!assetReader?.readPublicText) {
    try {
      const routesRaw = await fsp.readFile(path.join(dataDir, "routes.json"), "utf8");
      const routesParsed = JSON.parse(routesRaw);
      if (routesParsed?.buildId) buildId = routesParsed.buildId;
    } catch {
    }
  }

  const metaBySlug = new Map(Object.entries(CAPTURED_YOUTUBE_META));
  for (const fixtureName of ["lessons.6f9f17e7ca.json", "lessons.6a012a80a3.json"]) {
    try {
      const raw = assetReader?.readPublicText
        ? await assetReader.readPublicText(`api/${fixtureName}`)
        : await fsp.readFile(path.join(publicDir, "api", fixtureName), "utf8");
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const list = parsed?.data?.data?.lessons || parsed?.data?.lessons || [];
      for (const l of list) {
        if (l?.slug && !metaBySlug.has(l.slug)) {
          metaBySlug.set(l.slug, {
            _id: l._id,
            title: l.title,
            slug: l.slug,
            difficulty: l.difficulty || "B1",
            thumbnail: l.thumbnail || "/assets/images/penguin-mascot.png",
            type: l.type || "audio",
            is_pro: false,
            view_count: Number(l.view_count || 0),
            fake_count: Number(l.fake_count || 0),
            total_view_count: Number(l.total_view_count || 12000)
          });
        }
      }
    } catch {
    }
  }

  const preferredOrder = [
    "stranger-things-5-official-trailer-netflix",
    "kikis-delivery-service-official-english-trailer",
    "tom-jerry-official-trailer",
    "mass-crocodile-hatching",
    "cam-20-test-1-part-1",
    "first-class-upgrade-perks",
    "holiday-shipping-hustle",
    "investing-in-stocks-a-long-term-strategy",
    "sarahs-sales-success-mvp-debate",
    "cam-20-test-1-part-2"
  ];

  const hasCapturedData = async (slug) => {
    for (const loc of ["vi", "en"]) {
      const rel = `_next/data/${buildId}/${loc}/lessons/dictation/${slug}.json`;
      if (assetReader?.existsPublic) {
        if (await assetReader.existsPublic(rel)) return true;
      } else {
        const p = path.join(publicDir, "_next", "data", buildId, loc, "lessons", "dictation", `${slug}.json`);
        if (fs.existsSync(p)) return true;
      }
    }
    return false;
  };

  const results = [];
  for (const slug of preferredOrder) {
    if (!(await hasCapturedData(slug))) continue;
    const item = metaBySlug.get(slug);
    if (!item) continue;
    let thumb = item.thumbnail || "/assets/images/penguin-mascot.png";
    if (thumb.startsWith("/assets/")) {
      const relThumb = thumb.replace(/^\/+/, "");
      const exists = assetReader?.existsPublic
        ? await assetReader.existsPublic(relThumb)
        : fs.existsSync(path.join(publicDir, relThumb));
      if (!exists) thumb = "/assets/images/penguin-mascot.png";
    }
    results.push({ ...item, thumbnail: thumb, is_pro: false });
  }
  return results;
}

export async function handleDashboardApi(ctx) {
  const { req, res, url, method, pathname, dataDir, publicDir, assetReader, helpers } = ctx;
  const {
    sendJson,
    requireAuth,
    resolveSession,
    parseJsonBody,
    cookieHeaders,
    isoDateInTimezone,
    getTimezone
  } = helpers;

  if (pathname === "/api/lessons/daily" && method === "GET") {
    const lessons = await buildDailyLessonsList(dataDir, publicDir, assetReader);
    sendJson(req, res, 200, { status: "success", message: "OK", data: lessons });
    return true;
  }

  if (pathname === "/api/missions/feed" && method === "GET") {
    const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit") || 20)));
    const dateFilter = url.searchParams.get("date");
    const typeFilter = url.searchParams.get("type");
    const beforeFilter = Number(url.searchParams.get("before") || 0);
    const anon = createAnonClient();

    let actQuery = anon
      .from("daily_activity")
      .select("user_id, activity_date, shadowing, dictation, vocabulary, xp_earned, updated_at")
      .order("activity_date", { ascending: false })
      .order("updated_at", { ascending: false })
      .limit(80);
    if (dateFilter) actQuery = actQuery.eq("activity_date", dateFilter);

    const [{ data: profiles }, { data: activities }] = await Promise.all([
      anon
        .from("public_profiles")
        .select("id, username, display_name, photo_url, selected_avatar_frame, selected_background, selected_badge, level, premium, role, is_private")
        .eq("is_private", false),
      actQuery
    ]);

    const profileMap = new Map((profiles || []).map((p) => [p.id, p]));
    const items = [];
    for (const row of activities || []) {
      const prof = profileMap.get(row.user_id);
      if (!prof) continue;
      const types = [];
      if (Number(row.shadowing || 0) > 0) types.push({ type: "shadowing", score: Math.min(100, 82 + (Number(row.shadowing) % 18)) });
      if (Number(row.dictation || 0) > 0) types.push({ type: "dictation", score: Math.min(100, 85 + (Number(row.dictation) % 15)) });
      if (Number(row.vocabulary || 0) > 0) types.push({ type: "vocabulary", score: 100 });
      const baseTs = Math.floor(new Date(row.updated_at || `${row.activity_date}T12:00:00Z`).getTime() / 1000);
      const unixDay = Math.floor(Date.parse(`${row.activity_date}T00:00:00Z`) / 86400000);
      for (let i = 0; i < types.length; i += 1) {
        const t = types[i];
        if (typeFilter && t.type !== typeFilter) continue;
        const completedAt = baseTs - i * 120;
        if (beforeFilter > 0 && completedAt >= beforeFilter) continue;
        items.push({
          id: `${row.user_id}_${row.activity_date}_${t.type}`,
          user_id: row.user_id,
          type: t.type,
          unix_day: unixDay,
          audio_url: null,
          score: t.score,
          completed_at: completedAt,
          user: formatLeaderboardUser(prof)
        });
      }
    }

    items.sort((a, b) => b.completed_at - a.completed_at);
    const sliced = items.slice(0, limit);
    const hasMore = items.length > limit;
    const nextBefore = hasMore && sliced.length ? sliced[sliced.length - 1].completed_at : null;
    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: { items: sliced, next_before: nextBefore, has_more: hasMore }
    });
    return true;
  }

  if (pathname === "/api/streak/calendar" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const tz = getTimezone(req, null);
    const to = url.searchParams.get("to") || isoDateInTimezone(tz, 0);
    const from = url.searchParams.get("from") || isoDateInTimezone(tz, -89);

    const { data: rows } = await resolved.userClient
      .from("daily_activity")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .gte("activity_date", from)
      .lte("activity_date", to)
      .order("activity_date", { ascending: true });

    const byDate = new Map();
    for (const row of rows || []) {
      byDate.set(row.activity_date, {
        date: row.activity_date,
        checked_in: Boolean(row.checked_in),
        active_time_seconds: Number(row.active_time_seconds || 0),
        shadowing: Number(row.shadowing || 0),
        dictation: Number(row.dictation || 0),
        vocabulary: Number(row.vocabulary || 0),
        exam: Number(row.exam || 0)
      });
    }

    const dates = (resolved.profile.checkin_dates || []).filter((d) => (!from || d >= from) && (!to || d <= to));
    for (const d of dates) {
      const existing = byDate.get(d);
      if (existing) {
        existing.checked_in = true;
      } else {
        byDate.set(d, {
          date: d,
          checked_in: true,
          active_time_seconds: 0,
          shadowing: 0,
          dictation: 0,
          vocabulary: 0,
          exam: 0
        });
      }
    }

    const days = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    sendJson(
      req,
      res,
      200,
      { status: "success", message: "OK", data: { dates, checkin_dates: dates, days } },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/streak/milestones" && method === "GET") {
    const resolved = await resolveSession(req);
    const claimed = new Set(resolved?.profile?.claimed_streak_milestones || []);
    const current = resolved?.profile?.current_streak || 0;
    const milestones = STREAK_MILESTONES_CONFIG.map((m) => {
      const reached = current >= m.days;
      const isClaimed = claimed.has(m.days);
      return {
        ...m,
        cycle: 0,
        reached,
        claimed: isClaimed,
        status: isClaimed ? "claimed" : reached ? "pending" : "locked"
      };
    });
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          current_streak: current,
          milestones
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/level/milestones" && method === "GET") {
    const resolved = await resolveSession(req);
    const claimed = new Set(resolved?.profile?.claimed_level_milestones || []);
    const level = resolved?.profile?.level || 1;
    const milestones = LEVEL_MILESTONES_CONFIG.map((m) => {
      const reached = level >= m.level;
      const isClaimed = claimed.has(m.level);
      return {
        ...m,
        reached,
        claimed: isClaimed,
        status: isClaimed ? "claimed" : reached ? "pending" : "locked"
      };
    });
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          level,
          milestones
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if ((pathname === "/api/sentences/submit" || pathname === "/api/sentences/submit-shadowing") && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const rawBody = await parseJsonBody(req);
    if (!rawBody) {
      sendJson(req, res, 400, { status: "error", message: "Invalid JSON body", data: null });
      return true;
    }
    const payload = decodeProtectedPayload(rawBody);
    const isShadowing = pathname === "/api/sentences/submit-shadowing";
    const mode = isShadowing ? "shadowing" : "dictation";
    const tz = getTimezone(req, payload);
    const sentenceId = String(payload.sentence_id || payload.sentenceId || payload._id || `s_${Date.now()}`);
    const lessonId = String(payload.lesson_id || payload.lessonId || "general");
    const lessonSlug = payload.lesson_slug || payload.lessonSlug || null;
    const mistakes = Math.max(0, Number(payload.mistakes || 0));
    const replayCount = Math.max(0, Number(payload.replay_count || 0));

    let sentenceScore = 100;
    if (isShadowing && Array.isArray(payload.attempts) && payload.attempts.length) {
      const accs = payload.attempts.map((a) => Number(a?.accuracy || 0)).filter((n) => Number.isFinite(n));
      sentenceScore = accs.length ? Math.round(Math.max(...accs)) : 100;
    } else if (Number.isFinite(Number(payload.score))) {
      sentenceScore = Math.max(0, Math.min(100, Math.round(Number(payload.score))));
    } else {
      sentenceScore = Math.max(0, 100 - mistakes * 15 - replayCount * 5);
    }

    const completedSentences = { ...(resolved.profile.completed_sentences || {}) };
    const sentenceStoreKey = isShadowing ? `shadowing:${lessonId}` : lessonId;
    const existingList = Array.isArray(completedSentences[sentenceStoreKey]) ? [...completedSentences[sentenceStoreKey]] : [];
    if (!existingList.includes(sentenceId)) {
      existingList.push(sentenceId);
    }
    completedSentences[sentenceStoreKey] = existingList;

    const prevStats = resolved.profile.stats || {};
    const prevOverall = prevStats.overall_stats || {};
    const prevShadow = prevStats.shadowing_stats || {};
    const prevShadowTotal = Number(prevShadow.total_sentences || 0);
    const prevShadowAvg = Number(prevShadow.average_score || 0);
    const nextShadowAvg = prevShadowTotal > 0
      ? Math.round((prevShadowAvg * prevShadowTotal + sentenceScore) / (prevShadowTotal + 1))
      : sentenceScore;
    const nextStats = {
      ...prevStats,
      overall_stats: {
        ...prevOverall,
        total_sentences: Number(prevOverall.total_sentences || 0) + 1
      },
      shadowing_stats: isShadowing
        ? {
            ...prevShadow,
            total_sentences: prevShadowTotal + 1,
            average_score: nextShadowAvg
          }
        : prevShadow
    };

    const lp = {
      completed: Array.isArray(resolved.profile.lesson_progress?.completed) ? [...resolved.profile.lesson_progress.completed] : [],
      in_progress: Array.isArray(resolved.profile.lesson_progress?.in_progress) ? [...resolved.profile.lesson_progress.in_progress] : []
    };
    const matchIdAndMode = (it) =>
      String(it?.lesson_id?._id || it?.lesson_id || it?._id || it) === lessonId &&
      String(it?.type || "dictation").toLowerCase() === mode;
    if (lessonId !== "general") {
      const isAlreadyCompleted = lp.completed.some(matchIdAndMode);
      if (!isAlreadyCompleted) {
        const idx = lp.in_progress.findIndex(matchIdAndMode);
        const entry = {
          lesson_id: lessonSlug ? { _id: lessonId, slug: lessonSlug, title: payload.lesson_title || "", thumbnail: payload.lesson_thumbnail || "" } : lessonId,
          type: mode,
          score: sentenceScore,
          progress: Math.min(99, existingList.length * 10),
          updated_at: new Date().toISOString()
        };
        if (idx >= 0) {
          lp.in_progress[idx] = { ...lp.in_progress[idx], ...entry };
        } else {
          lp.in_progress.unshift(entry);
        }
      }
    }

    if (mistakes > 0 || sentenceScore < 85) {
      await resolved.userClient
        .from("sentence_reviews")
        .upsert(
          {
            user_id: resolved.profile.id,
            sentence_id: sentenceId,
            mode,
            lesson_id: lessonId === "general" ? null : lessonId,
            lesson_slug: lessonSlug,
            payload: payload.sentence && typeof payload.sentence === "object"
              ? payload.sentence
              : {
                  _id: sentenceId,
                  text: payload.text || "",
                  start_ms: payload.start_ms || 0,
                  end_ms: payload.end_ms || 0,
                  youtube_url: payload.youtube_url || "",
                  lesson_type: payload.lesson_type || "audio"
                },
            mistakes,
            score: sentenceScore,
            next_review_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          },
          { onConflict: "user_id,sentence_id,mode" }
        );
    }

    const reward = await applyProfileRewards(
      resolved.userClient,
      resolved.profile,
      {
        xpDelta: 10,
        diamondsDelta: 5,
        activityType: mode,
        activityCount: 1,
        tz,
        autoMissionType: mode,
        extraProfileFields: {
          completed_sentences: completedSentences,
          stats: nextStats,
          lesson_progress: lp
        }
      },
      helpers
    );

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          sentence_score: sentenceScore,
          diamonds_earned: reward.diamondsEarned,
          xp_earned: reward.xpEarned,
          level_state: reward.levelState,
          streak_updated: false
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/lessons/complete" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const rawBody = await parseJsonBody(req);
    if (!rawBody) {
      sendJson(req, res, 400, { status: "error", message: "Invalid JSON body", data: null });
      return true;
    }
    const payload = decodeProtectedPayload(rawBody);
    const tz = getTimezone(req, payload);
    const lessonId = String(payload.lesson_id || payload.lessonId || payload._id || "");
    if (!lessonId) {
      sendJson(req, res, 400, { status: "error", message: "lesson_id is required", data: null });
      return true;
    }
    const mode = payload.type === "shadowing" ? "shadowing" : "dictation";
    const score = Number(payload.shadowing_score ?? payload.score ?? 100);
    const lp = {
      completed: Array.isArray(resolved.profile.lesson_progress?.completed) ? [...resolved.profile.lesson_progress.completed] : [],
      in_progress: Array.isArray(resolved.profile.lesson_progress?.in_progress) ? [...resolved.profile.lesson_progress.in_progress] : []
    };
    const matchId = (it) =>
      String(it?.lesson_id?._id || it?.lesson_id || it?._id || it) === lessonId &&
      String(it?.type || "dictation").toLowerCase() === mode;
    const prevEntry = lp.in_progress.find(matchId) || lp.completed.find(matchId);
    lp.in_progress = lp.in_progress.filter((it) => !matchId(it));

    const wasCompleted = lp.completed.some(matchId);
    const nextCompletedEntry = {
      lesson_id: typeof prevEntry?.lesson_id === "object" && prevEntry.lesson_id ? prevEntry.lesson_id : lessonId,
      topic_id: payload.topic_id || prevEntry?.topic_id || null,
      type: mode,
      score,
      progress: 100,
      completed_at: new Date().toISOString()
    };
    if (wasCompleted) {
      lp.completed = lp.completed.map((it) => (matchId(it) ? nextCompletedEntry : it));
    } else {
      lp.completed.unshift(nextCompletedEntry);
    }

    const prevStats = resolved.profile.stats || {};
    const prevOverall = prevStats.overall_stats || {};
    const prevShadow = prevStats.shadowing_stats || {};
    const prevShadowLessons = Number(prevShadow.total_lessons || 0);
    const prevShadowAvg = Number(prevShadow.average_score || 0);
    const nextShadowLessons = prevShadowLessons + (wasCompleted ? 0 : 1);
    const nextShadowAvg = prevShadowLessons > 0 && !wasCompleted
      ? Math.round((prevShadowAvg * prevShadowLessons + score) / nextShadowLessons)
      : score;
    const nextStats = {
      ...prevStats,
      overall_stats: {
        ...prevOverall,
        total_lessons: Number(prevOverall.total_lessons || 0) + (wasCompleted ? 0 : 1)
      },
      shadowing_stats: mode === "shadowing"
        ? {
            ...prevShadow,
            total_lessons: nextShadowLessons,
            average_score: nextShadowAvg
          }
        : prevShadow
    };

    const reward = await applyProfileRewards(
      resolved.userClient,
      resolved.profile,
      {
        xpDelta: 50,
        diamondsDelta: 20,
        activityType: mode,
        activityCount: 1,
        tz,
        autoMissionType: mode,
        extraProfileFields: {
          lesson_progress: lp,
          stats: nextStats
        }
      },
      helpers
    );

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "Lesson completed",
        data: {
          completed: true,
          diamonds_earned: reward.diamondsEarned,
          xp_earned: reward.xpEarned,
          level_state: reward.levelState
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/lessons/reset" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const lessonId = String(body?.lesson_id || "");
    const reqMode = String(body?.type || "").trim().toLowerCase();
    const shouldKeep = (it) => {
      const sameId = String(it?.lesson_id?._id || it?.lesson_id || it?._id || it) === lessonId;
      if (!sameId) return true;
      if (reqMode === "shadowing" || reqMode === "dictation") {
        return String(it?.type || "dictation").toLowerCase() !== reqMode;
      }
      return false;
    };
    const lp = {
      completed: (resolved.profile.lesson_progress?.completed || []).filter(shouldKeep),
      in_progress: (resolved.profile.lesson_progress?.in_progress || []).filter(shouldKeep)
    };
    const completedSentences = { ...(resolved.profile.completed_sentences || {}) };
    if (lessonId) {
      if (reqMode === "shadowing") {
        delete completedSentences[`shadowing:${lessonId}`];
      } else if (reqMode === "dictation") {
        delete completedSentences[lessonId];
      } else {
        delete completedSentences[lessonId];
        delete completedSentences[`shadowing:${lessonId}`];
      }
    }
    await resolved.userClient
      .from("profiles")
      .update({
        lesson_progress: lp,
        completed_sentences: completedSentences,
        updated_at: new Date().toISOString()
      })
      .eq("id", resolved.profile.id);
    sendJson(req, res, 200, { status: "success", message: "Reset", data: { reset: true } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname.startsWith("/api/sentences/review") && method === "GET") {
    const resolved = await resolveSession(req);
    if (!resolved) {
      if (pathname.endsWith("/count")) {
        sendJson(req, res, 200, { status: "success", message: "OK", data: { count: 0 } });
        return true;
      }
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: { total_count: 0, normal_sentences: [], shadowing_sentences: [] }
      });
      return true;
    }

    const nowIso = new Date().toISOString();
    const { data: rows } = await resolved.userClient
      .from("sentence_reviews")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .lte("next_review_at", nowIso)
      .order("next_review_at", { ascending: true });

    const list = rows || [];
    const formatSentenceItem = (r) => ({
      _id: r.sentence_id,
      sentence_id: {
        _id: r.sentence_id,
        ...(r.payload || {})
      },
      lesson_id: r.lesson_id,
      lesson_slug: r.lesson_slug,
      lesson_type: r.payload?.lesson_type || "audio",
      youtube_url: r.payload?.youtube_url || "",
      mistakes: r.mistakes || 0,
      score: r.score || 0
    });

    const normalSentences = list.filter((r) => r.mode !== "shadowing").map(formatSentenceItem);
    const shadowingSentences = list.filter((r) => r.mode === "shadowing").map(formatSentenceItem);
    const totalCount = normalSentences.length + shadowingSentences.length;

    if (pathname.endsWith("/count")) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: { count: totalCount } }, cookieHeaders(resolved));
      return true;
    }

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          total_count: totalCount,
          normal_sentences: normalSentences,
          shadowing_sentences: shadowingSentences
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if ((pathname === "/api/sentences/review/submit" || pathname === "/api/sentences/review/submit-shadowing") && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const rawBody = await parseJsonBody(req);
    const payload = decodeProtectedPayload(rawBody);
    const isShadowing = pathname.endsWith("/submit-shadowing");
    const mode = isShadowing ? "shadowing" : "dictation";
    const tz = getTimezone(req, payload);
    const sentenceId = String(payload.sentence_id || payload.sentenceId || "");
    const mistakes = Math.max(0, Number(payload.mistakes || 0));
    const replayCount = Math.max(0, Number(payload.replay_count || 0));

    let sentenceScore = 100;
    if (isShadowing && Array.isArray(payload.attempts) && payload.attempts.length) {
      const accs = payload.attempts.map((a) => Number(a?.accuracy || 0)).filter((n) => Number.isFinite(n));
      sentenceScore = accs.length ? Math.round(Math.max(...accs)) : 100;
    } else {
      sentenceScore = Math.max(0, 100 - mistakes * 15 - replayCount * 5);
    }

    if (sentenceId) {
      const { data: existing } = await resolved.userClient
        .from("sentence_reviews")
        .select("*")
        .eq("user_id", resolved.profile.id)
        .eq("sentence_id", sentenceId)
        .eq("mode", mode)
        .maybeSingle();

      const reviewCount = Number(existing?.review_count || 0) + 1;
      const delayMs = mistakes > 0 && !isShadowing
        ? 10 * 60 * 1000
        : (reviewCount === 1 ? 1 : reviewCount === 2 ? 3 : 7) * 86400000;

      await resolved.userClient
        .from("sentence_reviews")
        .upsert(
          {
            user_id: resolved.profile.id,
            sentence_id: sentenceId,
            mode,
            lesson_id: existing?.lesson_id || null,
            lesson_slug: existing?.lesson_slug || null,
            payload: existing?.payload || {},
            mistakes,
            score: sentenceScore,
            review_count: reviewCount,
            next_review_at: new Date(Date.now() + delayMs).toISOString(),
            updated_at: new Date().toISOString()
          },
          { onConflict: "user_id,sentence_id,mode" }
        );
    }

    const reward = await applyProfileRewards(
      resolved.userClient,
      resolved.profile,
      {
        xpDelta: 10,
        diamondsDelta: 5,
        activityType: mode,
        activityCount: 1,
        tz,
        autoMissionType: mode
      },
      helpers
    );

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          sentence_score: sentenceScore,
          diamonds_earned: reward.diamondsEarned,
          xp_earned: reward.xpEarned,
          level_state: reward.levelState
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/learning-vocabulary/stats" && method === "GET") {
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: {
          total_cards: 0,
          new_cards: 0,
          learning_cards: 0,
          reviewing_cards: 0,
          review_cards: 0,
          mastered_cards: 0,
          due_cards: 0,
          due_today: 0,
          total_reviews: 0,
          accuracy: 0,
          today_learned: 0,
          today_reviewed: 0,
          streak_days: 0
        }
      });
      return true;
    }

    const tz = getTimezone(req, null);
    const todayStr = isoDateInTimezone(tz, 0);
    const nowIso = new Date().toISOString();

    const [{ data: progressRows }, { data: savedRows }] = await Promise.all([
      resolved.userClient
        .from("vocab_learning_progress")
        .select("*")
        .eq("user_id", resolved.profile.id),
      resolved.userClient
        .from("vocabulary_reviews")
        .select("id")
        .eq("user_id", resolved.profile.id)
    ]);

    const rows = progressRows || [];
    const trackedIds = new Set(rows.map((r) => r.card_id));
    const unsyncedSavedCount = (savedRows || []).filter((r) => !trackedIds.has(r.id)).length;

    let learningCards = 0;
    let reviewingCards = 0;
    let masteredCards = 0;
    let dueCards = unsyncedSavedCount;
    let totalReviews = 0;
    let correctReviews = 0;
    let todayLearned = 0;
    let todayReviewed = 0;

    for (const r of rows) {
      if (r.state === "mastered") masteredCards += 1;
      else if (r.state === "reviewing") reviewingCards += 1;
      else learningCards += 1;

      if (!r.next_review_at || r.next_review_at <= nowIso) dueCards += 1;
      totalReviews += Number(r.total_reviews || 0);
      correctReviews += Number(r.correct_reviews || 0);
      if (typeof r.created_at === "string" && r.created_at.slice(0, 10) === todayStr) todayLearned += 1;
      if (typeof r.last_reviewed_at === "string" && r.last_reviewed_at.slice(0, 10) === todayStr) todayReviewed += 1;
    }

    const totalCards = rows.length + unsyncedSavedCount;
    const accuracy = totalReviews > 0 ? Math.round((correctReviews / totalReviews) * 100) : 0;

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          total_cards: totalCards,
          new_cards: unsyncedSavedCount,
          learning_cards: learningCards,
          reviewing_cards: reviewingCards,
          review_cards: reviewingCards,
          mastered_cards: masteredCards,
          due_cards: dueCards,
          due_today: dueCards,
          total_reviews: totalReviews,
          accuracy,
          today_learned: todayLearned,
          today_reviewed: todayReviewed,
          streak_days: resolved.profile.current_streak || 0
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if ((pathname === "/api/learning-vocabulary/cards/due" || pathname === "/api/learning-vocabulary/enc/due") && method === "GET") {
    const resolved = await resolveSession(req);
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 100)));
    if (!resolved) {
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: { count: 0, cards: [], total: 0, items: [], pagination: { page: 1, limit, total: 0, totalPages: 1 } }
      });
      return true;
    }

    const nowIso = new Date().toISOString();
    const [{ data: dueRows }, { data: savedRows }] = await Promise.all([
      resolved.userClient
        .from("vocab_learning_progress")
        .select("*")
        .eq("user_id", resolved.profile.id)
        .lte("next_review_at", nowIso)
        .order("next_review_at", { ascending: true })
        .limit(limit),
      resolved.userClient
        .from("vocabulary_reviews")
        .select("*")
        .eq("user_id", resolved.profile.id)
        .order("created_at", { ascending: false })
        .limit(limit)
    ]);

    const cards = (dueRows || []).map(mapVocabRowToCard);
    const seen = new Set(cards.map((c) => c.card_id));
    for (const sr of savedRows || []) {
      if (cards.length >= limit) break;
      if (seen.has(sr.id)) continue;
      seen.add(sr.id);
      cards.push(
        mapVocabRowToCard({
          card_id: sr.id,
          word: sr.word,
          card_payload: sr.payload,
          state: "new",
          next_review_at: sr.created_at
        })
      );
    }

    const total = cards.length;
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          count: total,
          cards,
          total,
          items: cards,
          pagination: { page: 1, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/learning-vocabulary/submit" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const rawBody = await parseJsonBody(req);
    if (!rawBody) {
      sendJson(req, res, 400, { status: "error", message: "Invalid JSON body", data: null });
      return true;
    }
    const body = decodeProtectedPayload(rawBody);
    const cardId = String(body.cardId || body.card_id || "").trim();
    if (!cardId) {
      sendJson(req, res, 400, { status: "error", message: "cardId is required", data: null });
      return true;
    }
    const tz = getTimezone(req, body);

    const { data: existing } = await resolved.userClient
      .from("vocab_learning_progress")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .eq("card_id", cardId)
      .maybeSingle();

    let fallbackPayload = body.card && typeof body.card === "object" ? body.card : existing?.card_payload || {};
    let fallbackWord = body.word || existing?.word || fallbackPayload.word || "";
    if (!existing && cardId.startsWith("vr_")) {
      const { data: vr } = await resolved.userClient
        .from("vocabulary_reviews")
        .select("*")
        .eq("user_id", resolved.profile.id)
        .eq("id", cardId)
        .maybeSingle();
      if (vr) {
        fallbackPayload = vr.payload || fallbackPayload;
        fallbackWord = vr.word || fallbackWord;
      }
    }

    const sm2 = computeSm2Schedule(existing, body.rating);
    const nowIso = new Date().toISOString();
    const totalReviews = Number(existing?.total_reviews || 0) + 1;
    const correctReviews = Number(existing?.correct_reviews || 0) + (sm2.isCorrect ? 1 : 0);

    await resolved.userClient
      .from("vocab_learning_progress")
      .upsert(
        {
          user_id: resolved.profile.id,
          card_id: cardId,
          deck_id: body.deckId || body.deck_id || existing?.deck_id || null,
          group_id: body.groupId || body.group_id || existing?.group_id || null,
          word: fallbackWord,
          card_payload: fallbackPayload,
          state: sm2.state,
          ease_factor: sm2.ease_factor,
          interval_days: sm2.interval_days,
          repetitions: sm2.repetitions,
          next_review_at: sm2.next_review_at,
          last_reviewed_at: nowIso,
          total_reviews: totalReviews,
          correct_reviews: correctReviews,
          updated_at: nowIso
        },
        { onConflict: "user_id,card_id" }
      );

    const reward = await applyProfileRewards(
      resolved.userClient,
      resolved.profile,
      {
        xpDelta: 10,
        diamondsDelta: 5,
        activityType: "vocabulary",
        activityCount: 1,
        tz,
        autoMissionType: "vocabulary"
      },
      helpers
    );

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          success: true,
          diamonds_earned: reward.diamondsEarned,
          xp_earned: reward.xpEarned,
          level_state: reward.levelState,
          next_review_at: sm2.next_review_at,
          state: sm2.state
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/learning-vocabulary/session/current" && method === "GET") {
    const resolved = await resolveSession(req);
    const current = resolved?.profile?.learning_sessions?.vocab_session || null;
    sendJson(req, res, 200, { status: "success", message: "OK", data: current }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/learning-vocabulary/session/history" && method === "GET") {
    const resolved = await resolveSession(req);
    const sessions = Array.isArray(resolved?.profile?.learning_sessions?.vocab_session_history)
      ? resolved.profile.learning_sessions.vocab_session_history
      : [];
    sendJson(req, res, 200, { status: "success", message: "OK", data: { sessions } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/learning-vocabulary/session/start" && method === "POST") {
    const resolved = await resolveSession(req);
    const body = await parseJsonBody(req);
    const session = {
      _id: "vs_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12),
      deckId: body?.deckId || body?.deck_id || null,
      groupId: body?.groupId || body?.group_id || null,
      deck: body?.deck || (body?.deckId ? { _id: body.deckId, name: body.deckName || "Vocabulary Deck", thumbnail: body.thumbnail || null } : null),
      cards: Array.isArray(body?.cards) ? body.cards : [],
      status: "in_progress",
      startedAt: new Date().toISOString()
    };
    if (resolved) {
      const ls = resolved.profile.learning_sessions || { total_seconds: 0 };
      const history = Array.isArray(ls.vocab_session_history) ? [...ls.vocab_session_history] : [];
      history.unshift(session);
      await resolved.userClient
        .from("profiles")
        .update({
          learning_sessions: {
            ...ls,
            vocab_session: session,
            vocab_session_history: history.slice(0, 20)
          },
          updated_at: new Date().toISOString()
        })
        .eq("id", resolved.profile.id);
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: { session } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname.startsWith("/api/learning-vocabulary/card/") && (method === "DELETE" || method === "PUT")) {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const rest = decodeURIComponent(pathname.slice("/api/learning-vocabulary/card/".length));
    if (method === "DELETE") {
      await resolved.userClient
        .from("vocab_learning_progress")
        .delete()
        .eq("user_id", resolved.profile.id)
        .eq("card_id", rest);
      sendJson(req, res, 200, { status: "success", message: "Deleted", data: { deleted: true } }, cookieHeaders(resolved));
      return true;
    }
    if (rest.endsWith("/master")) {
      const cardId = rest.slice(0, -"/master".length);
      await resolved.userClient
        .from("vocab_learning_progress")
        .update({
          state: "mastered",
          interval_days: 30,
          next_review_at: new Date(Date.now() + 30 * 86400000).toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq("user_id", resolved.profile.id)
        .eq("card_id", cardId);
      sendJson(req, res, 200, { status: "success", message: "Mastered", data: { mastered: true } }, cookieHeaders(resolved));
      return true;
    }
  }

  if (pathname.startsWith("/api/learning-vocabulary/deck/") && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const deckId = decodeURIComponent(pathname.slice("/api/learning-vocabulary/deck/".length));
    await resolved.userClient
      .from("vocab_learning_progress")
      .delete()
      .eq("user_id", resolved.profile.id)
      .eq("deck_id", deckId);
    sendJson(req, res, 200, { status: "success", message: "Deleted", data: { deleted: true } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/learning-vocabulary/cards/remove" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const cardIds = Array.isArray(body?.cardIds) ? body.cardIds.map(String) : [];
    if (cardIds.length) {
      await resolved.userClient
        .from("vocab_learning_progress")
        .delete()
        .eq("user_id", resolved.profile.id)
        .in("card_id", cardIds);
    }
    sendJson(req, res, 200, { status: "success", message: "Removed", data: { removed: cardIds.length } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/learning-vocabulary/cards/reset" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const cardIds = Array.isArray(body?.cardIds) ? body.cardIds.map(String) : [];
    if (cardIds.length) {
      await resolved.userClient
        .from("vocab_learning_progress")
        .update({
          state: "learning",
          ease_factor: 2.5,
          interval_days: 0,
          repetitions: 0,
          next_review_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq("user_id", resolved.profile.id)
        .in("card_id", cardIds);
    }
    sendJson(req, res, 200, { status: "success", message: "Reset", data: { reset: cardIds.length } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/leaderboard/home" && method === "GET") {
    const period = url.searchParams.get("period") === "monthly" ? "monthly" : "weekly";
    const metric = url.searchParams.get("metric") === "diamonds_earned" ? "diamonds_earned" : "active_time";
    const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit") || 20)));
    const tz = getTimezone(req, null);
    const range = computeLeaderboardRange(period, tz, isoDateInTimezone);

    const resolved = await resolveSession(req);
    const anon = createAnonClient();

    const [{ data: profiles }, { data: activities }] = await Promise.all([
      anon
        .from("public_profiles")
        .select("id, username, display_name, photo_url, selected_avatar_frame, selected_background, selected_badge, level, xp, diamonds, premium, role, is_private")
        .eq("is_private", false),
      anon
        .from("daily_activity")
        .select("user_id, active_time_seconds, diamonds_earned, xp_earned")
        .gte("activity_date", range.from_date)
        .lte("activity_date", range.to_date)
    ]);

    const totalsByUser = new Map();
    for (const row of activities || []) {
      const prev = totalsByUser.get(row.user_id) || { active_time: 0, diamonds_earned: 0 };
      prev.active_time += Number(row.active_time_seconds || 0);
      prev.diamonds_earned += Number(row.xp_earned || 0) || Number(row.diamonds_earned || 0);
      totalsByUser.set(row.user_id, prev);
    }

    const profileRows = [...(profiles || [])];
    if (resolved?.profile && !profileRows.some((p) => p.id === resolved.profile.id) && !resolved.profile.isPrivate) {
      profileRows.push({
        id: resolved.profile.id,
        username: resolved.profile.username,
        display_name: resolved.profile.displayName,
        photo_url: resolved.profile.photoURL,
        selected_avatar_frame: resolved.profile.selected_avatar_frame,
        selected_background: resolved.profile.selected_background,
        selected_badge: resolved.profile.selected_badge,
        level: resolved.profile.level,
        xp: resolved.profile.xp,
        diamonds: resolved.profile.diamonds,
        premium: resolved.profile.premium,
        role: resolved.profile.role
      });
    }

    const ranked = profileRows
      .map((p) => {
        const agg = totalsByUser.get(p.id);
        const total = metric === "diamonds_earned"
          ? (agg ? agg.diamonds_earned : Number(p.xp || 0))
          : (agg ? agg.active_time : 0);
        return {
          user_id: p.id,
          total,
          level: Number(p.level || 1),
          xp: Number(p.xp || 0),
          user: formatLeaderboardUser(p)
        };
      })
      .sort((a, b) => (b.total - a.total) || (b.xp - a.xp) || (b.level - a.level));

    let userRank = null;
    let userTotal = null;
    if (resolved?.profile) {
      const idx = ranked.findIndex((r) => r.user_id === resolved.profile.id);
      if (idx >= 0) {
        userRank = idx + 1;
        userTotal = ranked[idx].total;
      } else {
        const agg = totalsByUser.get(resolved.profile.id);
        userTotal = metric === "diamonds_earned"
          ? (agg ? agg.diamonds_earned : Number(resolved.profile.xp || 0))
          : (agg ? agg.active_time : 0);
      }
    }

    const entries = ranked.slice(0, limit).map((item, idx) => ({
      rank: idx + 1,
      user_id: item.user_id,
      total: item.total,
      user: item.user,
      level: item.level
    }));

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          period,
          metric,
          range,
          entries,
          user_rank: userRank,
          user_total: userTotal
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/leaderboard/monthly" && method === "GET") {
    const tz = getTimezone(req, null);
    const todayStr = isoDateInTimezone(tz, 0);
    const monthParam = url.searchParams.get("month") || todayStr.slice(0, 7).replace("-", "");
    const sortBy = url.searchParams.get("sortBy") || "sentences";
    const year = monthParam.slice(0, 4);
    const mon = monthParam.slice(4, 6);
    const fromDate = `${year}-${mon}-01`;
    const nextMonthNum = Number(mon) === 12 ? 1 : Number(mon) + 1;
    const nextYearNum = Number(mon) === 12 ? Number(year) + 1 : Number(year);
    const toDateExclusive = `${nextYearNum}-${String(nextMonthNum).padStart(2, "0")}-01`;

    const resolved = await resolveSession(req);
    const anon = createAnonClient();

    const [{ data: profiles }, { data: activities }] = await Promise.all([
      anon
        .from("public_profiles")
        .select("id, username, display_name, photo_url, selected_avatar_frame, selected_background, selected_badge, level, xp, stats, premium, role, is_private")
        .eq("is_private", false),
      anon
        .from("daily_activity")
        .select("user_id, active_time_seconds, shadowing, dictation, vocabulary")
        .gte("activity_date", fromDate)
        .lt("activity_date", toDateExclusive)
    ]);

    const aggMap = new Map();
    for (const row of activities || []) {
      const prev = aggMap.get(row.user_id) || { sentences: 0, vocabulary: 0, activeTime: 0 };
      prev.sentences += Number(row.shadowing || 0) + Number(row.dictation || 0);
      prev.vocabulary += Number(row.vocabulary || 0);
      prev.activeTime += Number(row.active_time_seconds || 0);
      aggMap.set(row.user_id, prev);
    }

    const leaderboard = (profiles || [])
      .map((p) => {
        const agg = aggMap.get(p.id) || { sentences: 0, vocabulary: 0, activeTime: 0 };
        const shadowCount = Number(p.stats?.shadowing_stats?.total_sentences || 0);
        const overallCount = Number(p.stats?.overall_stats?.total_sentences || 0);
        return {
          user_id: p.id,
          sentences_completed: agg.sentences || overallCount,
          vocabulary_cards_completed: agg.vocabulary,
          active_time: agg.activeTime || Number(p.stats?.overall_stats?.total_time || 0),
          user: formatLeaderboardUser(p),
          shadowing_level: shadowCount,
          dictation_level: Math.max(0, overallCount - shadowCount)
        };
      })
      .sort((a, b) => {
        if (sortBy === "vocabulary") {
          return (b.vocabulary_cards_completed - a.vocabulary_cards_completed) || (b.active_time - a.active_time);
        }
        return (b.sentences_completed - a.sentences_completed) || (b.active_time - a.active_time);
      })
      .slice(0, 50);

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "Monthly leaderboard retrieved successfully",
        data: {
          month: monthParam,
          leaderboard,
          updated_at: Math.floor(Date.now() / 1000)
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  return false;
}
