import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { createAnonClient, createUserClient } from "./supabase.mjs";
import { applyProfileRewards, decodeProtectedPayload } from "./dashboard-backend.mjs";

const BUILD_ID = "5yvq-OgoPecVqxR6LR8-B";
const MAX_USER_DECKS = 10;
const MAX_USER_GROUPS = 250;
const MAX_USER_CARDS = 8000;
const RATING_MAP = { again: 1, hard: 2, good: 3, easy: 4 };

function makeId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function normalizeText(value) {
  return String(value ?? "").trim();
}

function parseRating(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(1, Math.min(4, Math.round(raw)));
  }
  const key = String(raw ?? "").trim().toLowerCase();
  if (RATING_MAP[key]) return RATING_MAP[key];
  const parsed = Number(key);
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 4) {
    return Math.round(parsed);
  }
  return 3;
}

function computeSm2Schedule(existing, rawRating) {
  const r = parseRating(rawRating);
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
    rating: r,
    ease_factor: Number(ease.toFixed(2)),
    repetitions: reps,
    interval_days: interval,
    state,
    next_review_at: new Date(nextReviewMs).toISOString(),
    isCorrect: r >= 2
  };
}

function normalizeDictField(input, locale = "vi") {
  if (!input) return {};
  if (typeof input === "string") {
    const clean = input.trim();
    return clean ? { [locale || "vi"]: clean } : {};
  }
  if (typeof input !== "object" || Array.isArray(input)) return {};
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string" && v.trim()) out[k] = v.trim();
  }
  return out;
}

function normalizePhonetics(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      text: typeof item.text === "string" ? item.text.trim() : "",
      audio: typeof item.audio === "string" ? item.audio.trim() : "",
      locale: item.locale === "en-UK" ? "en-UK" : "en-US"
    }))
    .filter((item) => item.text || item.audio);
}

function slugifyName(name, fallbackId) {
  const base = String(name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base ? `${base}-${fallbackId.slice(-6)}` : fallbackId;
}

function extractAccessTokenFromReq(req) {
  const headers = req?.headers;
  if (!headers) return null;
  const auth = typeof headers.get === "function"
    ? headers.get("authorization")
    : headers.authorization || headers.Authorization;
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const cookieHeader = typeof headers.get === "function"
    ? headers.get("cookie")
    : headers.cookie || headers.Cookie;
  if (typeof cookieHeader === "string" && cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === "access_token" && v) {
        try {
          return decodeURIComponent(v);
        } catch {
          return v;
        }
      }
    }
  }
  return null;
}

function formatCategory(row) {
  return {
    _id: row.id,
    id: row.id,
    name: row.name,
    order: Number(row.display_order || 0),
    meta: row.meta || {}
  };
}

function formatDeck(row, author = null) {
  const meta = row.meta && typeof row.meta === "object" ? row.meta : {};
  const translations = {};
  if (meta.translations && typeof meta.translations === "object") {
    for (const [loc, val] of Object.entries(meta.translations)) {
      if (typeof val === "string") translations[loc] = val;
      else if (val && typeof val === "object" && typeof val.name === "string") translations[loc] = val.name;
    }
  }
  const deck = {
    _id: row.id,
    id: row.id,
    user_id: row.user_id || null,
    slug: row.slug || row.id,
    name: row.name,
    description: row.description || "",
    thumbnail: row.thumbnail || null,
    difficulty: row.difficulty || "A1",
    locale: row.locale || "vi",
    tags: Array.isArray(row.tags) ? row.tags : [],
    category: row.category_id || null,
    is_public: Boolean(row.is_public),
    is_official: Boolean(row.is_official),
    is_pro: false,
    status: row.status || (row.is_public ? "published" : "draft"),
    total_groups: Number(row.total_groups || 0),
    total_cards: Number(row.total_cards || 0),
    study_count: Number(row.study_count || 0),
    meta,
    translations,
    created_at: row.created_at,
    updated_at: row.updated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (author) {
    deck.user = {
      uid: author.id,
      username: author.username || null,
      displayName: author.display_name || "Learner",
      photoURL: author.photo_url || "/assets/images/favicon/logo.png"
    };
  }
  return deck;
}

function formatGroup(row) {
  return {
    _id: row.id,
    id: row.id,
    deck_id: row.deck_id,
    user_id: row.user_id || null,
    name: row.name,
    thumbnail: row.thumbnail || null,
    order: Number(row.display_order || 1),
    total_cards: Number(row.total_cards || 0),
    meta: row.meta || {},
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function formatCard(row, groupName = "", extra = {}) {
  return {
    _id: row.id,
    id: row.id,
    card_id: row.id,
    deck_id: row.deck_id,
    group_id: row.group_id,
    group_name: groupName || extra.group_name || "",
    group: groupName || extra.group_name || "",
    word: row.word,
    type: row.type || "",
    phonetics: Array.isArray(row.phonetics) ? row.phonetics : [],
    translation: row.translation && typeof row.translation === "object" ? row.translation : {},
    explanation: row.explanation && typeof row.explanation === "object" ? row.explanation : {},
    example: row.example && typeof row.example === "object" ? row.example : {},
    image_url: row.image_url || null,
    notes: row.notes || "",
    difficulty: row.difficulty || "",
    order: Number(row.display_order || 1),
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...extra
  };
}

function formatSavedReviewAsCard(row) {
  const payload = row.payload && typeof row.payload === "object" ? row.payload : {};
  const dict = payload.dictionary && typeof payload.dictionary === "object" ? payload.dictionary : {};
  const vc = payload.vocabularyCard && typeof payload.vocabularyCard === "object" ? payload.vocabularyCard : {};
  const word = row.word || payload.word || vc.word || dict.word || "";
  return {
    _id: row.id,
    id: row.id,
    card_id: row.id,
    deck_id: payload.deck_id || payload.deckId || null,
    group_id: payload.group_id || payload.groupId || null,
    group_name: payload.group_name || payload.group || "",
    word,
    type: payload.type || vc.type || dict.type || payload.part_of_speech || "",
    phonetics: normalizePhonetics(payload.phonetics || vc.phonetics || dict.phonetics || (payload.phonetic ? [payload.phonetic] : [])),
    translation: normalizeDictField(payload.translation || vc.translation || dict.translation || payload.meaning || {}),
    explanation: normalizeDictField(payload.explanation || vc.explanation || dict.explanation || {}),
    example: normalizeDictField(payload.example || vc.example || dict.example || {}),
    image_url: payload.image_url || vc.image_url || null,
    notes: payload.notes || "",
    difficulty: payload.difficulty || "",
    order: 1,
    created_at: row.created_at,
    updated_at: row.created_at
  };
}

function formatProgressPayloadAsCard(row, catalogCard = null, deckName = "") {
  const base = catalogCard
    ? formatCard(catalogCard, "", {})
    : formatSavedReviewAsCard({
        id: row.card_id,
        word: row.word,
        payload: row.card_payload,
        created_at: row.created_at
      });
  const totalReviews = Number(row.total_reviews || 0);
  const correctReviews = Number(row.correct_reviews || 0);
  const status = row.state || "learning";
  return {
    ...base,
    _id: row.card_id,
    id: row.card_id,
    card_id: row.card_id,
    deck_id: row.deck_id || base.deck_id || null,
    deck_name: deckName || "",
    group_id: row.group_id || base.group_id || null,
    status,
    state: status,
    review_count: totalReviews,
    correct_count: correctReviews,
    next_review_at: row.next_review_at || row.created_at,
    last_reviewed_at: row.last_reviewed_at || null,
    progress: {
      status,
      state: status,
      review_count: totalReviews,
      correct_count: correctReviews,
      ease_factor: Number(row.ease_factor || 2.5),
      interval_days: Number(row.interval_days || 0),
      repetitions: Number(row.repetitions || 0),
      next_review_at: row.next_review_at || row.created_at
    }
  };
}

function shuffleArray(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function buildQuizOptionsForCard(card, pool) {
  const targetId = String(card.card_id || card._id);
  const targetWord = String(card.word || "").trim().toLowerCase();
  const distractors = [];
  const usedWords = new Set([targetWord]);
  for (const cand of shuffleArray(pool)) {
    const cid = String(cand.card_id || cand._id || cand.id);
    const cw = String(cand.word || "").trim().toLowerCase();
    if (!cw || cid === targetId || usedWords.has(cw)) continue;
    usedWords.add(cw);
    distractors.push(cand);
    if (distractors.length >= 3) break;
  }
  const toOpt = (item, isCorrect) => {
    const ph = Array.isArray(item.phonetics) ? item.phonetics.find((p) => p && p.text) : null;
    return {
      _id: item.card_id || item._id || item.id,
      word: item.word || "",
      translation: item.translation || {},
      explanation: item.explanation || {},
      phonetic: ph ? { text: ph.text } : undefined,
      is_correct: isCorrect
    };
  };
  return shuffleArray([toOpt(card, true), ...distractors.map((d) => toOpt(d, false))]);
}

async function fetchQuizDistractorPool(client, deckId, initialCards) {
  const pool = [...initialCards];
  if (pool.length >= 8) return pool;
  if (deckId) {
    const { data: sameDeck } = await client
      .from("vocabulary_cards")
      .select("id, word, phonetics, translation, explanation")
      .eq("deck_id", deckId)
      .limit(40);
    for (const row of sameDeck || []) {
      pool.push(row);
    }
  }
  if (pool.length >= 8) return pool;
  const anon = createAnonClient();
  const { data: officialPool } = await anon
    .from("vocabulary_cards")
    .select("id, word, phonetics, translation, explanation")
    .is("user_id", null)
    .limit(40);
  for (const row of officialPool || []) {
    pool.push(row);
  }
  return pool;
}

async function lookupDeckRow(client, idOrSlug) {
  const key = normalizeText(idOrSlug);
  if (!key) return null;
  const { data: bySlug } = await client
    .from("vocabulary_decks")
    .select("*")
    .eq("slug", key)
    .maybeSingle();
  if (bySlug) return bySlug;
  const { data: byId } = await client
    .from("vocabulary_decks")
    .select("*")
    .eq("id", key)
    .maybeSingle();
  return byId || null;
}

async function lookupCardForTracking(client, userId, cardId) {
  const { data: catalogCard } = await client
    .from("vocabulary_cards")
    .select("*")
    .eq("id", cardId)
    .maybeSingle();
  if (catalogCard) {
    return {
      deck_id: catalogCard.deck_id,
      group_id: catalogCard.group_id,
      word: catalogCard.word,
      card_payload: formatCard(catalogCard)
    };
  }
  const { data: saved } = await client
    .from("vocabulary_reviews")
    .select("*")
    .eq("user_id", userId)
    .eq("id", cardId)
    .maybeSingle();
  if (saved) {
    const mapped = formatSavedReviewAsCard(saved);
    return {
      deck_id: mapped.deck_id,
      group_id: mapped.group_id,
      word: mapped.word,
      card_payload: mapped
    };
  }
  return null;
}

function deckMatchesSearch(deck, catRow, searchLower) {
  if (!searchLower) return true;
  if (String(deck.name || "").toLowerCase().includes(searchLower)) return true;
  if (String(deck.slug || "").toLowerCase().includes(searchLower)) return true;
  if (Array.isArray(deck.tags) && deck.tags.some((t) => String(t).toLowerCase().includes(searchLower))) return true;
  if (catRow && String(catRow.name || "").toLowerCase().includes(searchLower)) return true;
  const trans = deck.meta?.translations;
  if (trans && typeof trans === "object") {
    for (const v of Object.values(trans)) {
      const n = typeof v === "string" ? v : v?.name;
      if (typeof n === "string" && n.toLowerCase().includes(searchLower)) return true;
    }
  }
  const catTrans = catRow?.meta?.translations;
  if (catTrans && typeof catTrans === "object") {
    for (const v of Object.values(catTrans)) {
      const n = typeof v === "string" ? v : v?.name;
      if (typeof n === "string" && n.toLowerCase().includes(searchLower)) return true;
    }
  }
  return false;
}

async function fetchExternalDictionaryEntries(word, locale) {
  const results = [];
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, {
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return results;
    const data = await res.json();
    if (!Array.isArray(data) || !data.length) return results;
    let translatedWord = "";
    if (locale && locale !== "en") {
      try {
        const tRes = await fetch(
          `https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=en|${encodeURIComponent(locale)}`,
          { signal: AbortSignal.timeout(4000) }
        );
        if (tRes.ok) {
          const tJson = await tRes.json();
          const candidate = tJson?.responseData?.translatedText;
          if (typeof candidate === "string" && candidate.trim() && candidate.trim().toLowerCase() !== word.toLowerCase()) {
            translatedWord = candidate.trim();
          }
        }
      } catch {
      }
    }
    const entry = data[0];
    const phonetics = (Array.isArray(entry.phonetics) ? entry.phonetics : [])
      .filter((p) => p && (p.text || p.audio))
      .slice(0, 2)
      .map((p) => ({
        text: p.text || "",
        audio: p.audio || "",
        locale: p.audio && p.audio.includes("-uk") ? "en-UK" : "en-US"
      }));
    const meanings = Array.isArray(entry.meanings) ? entry.meanings : [];
    for (const m of meanings.slice(0, 4)) {
      const def = Array.isArray(m.definitions) && m.definitions[0] ? m.definitions[0] : null;
      if (!def || !def.definition) continue;
      results.push({
        word: entry.word || word,
        type: m.partOfSpeech || "",
        phonetics,
        translation: translatedWord ? { [locale]: translatedWord } : { en: entry.word || word },
        explanation: { en: def.definition },
        example: def.example ? { en: def.example } : {}
      });
    }
  } catch {
  }
  return results;
}

async function readPublicTextCompat(relPath, ctx = {}) {
  const clean = String(relPath || "").replace(/^\/+/, "");
  if (!clean) return null;
  if (ctx.assetReader && typeof ctx.assetReader.readPublicText === "function") {
    return ctx.assetReader.readPublicText(clean);
  }
  if (!ctx.publicDir) return null;
  try {
    return await fsp.readFile(path.join(ctx.publicDir, clean), "utf8");
  } catch {
    return null;
  }
}

export async function buildDynamicVocabularyDeckData(slugOrId, locale, req, ctx = {}) {
  const token = extractAccessTokenFromReq(req);
  const client = token ? createUserClient(token) : createAnonClient();
  let deckRow = await lookupDeckRow(client, slugOrId);
  if (!deckRow && token) {
    deckRow = await lookupDeckRow(createAnonClient(), slugOrId);
  }
  if (!deckRow) return null;

  const [{ data: groupRows }, { data: cardRows }] = await Promise.all([
    client
      .from("vocabulary_groups")
      .select("*")
      .eq("deck_id", deckRow.id)
      .order("display_order", { ascending: true }),
    client
      .from("vocabulary_cards")
      .select("*")
      .eq("deck_id", deckRow.id)
      .order("display_order", { ascending: true })
      .limit(24)
  ]);

  const loc = locale === "en" ? "en" : "vi";
  let nextI18Next = null;
  const templateRaw = await readPublicTextCompat(`_next/data/${BUILD_ID}/${loc}/vocabulary/common-1000.json`, ctx);
  if (templateRaw) {
    try {
      const parsed = JSON.parse(templateRaw);
      nextI18Next = parsed?.pageProps?._nextI18Next || null;
    } catch {
    }
  }

  const formattedDeck = formatDeck(deckRow);
  const formattedGroups = (groupRows || []).map(formatGroup);
  const groupNameMap = new Map(formattedGroups.map((g) => [g._id, g.name]));
  const previewCards = (cardRows || []).map((c) => formatCard(c, groupNameMap.get(c.group_id) || ""));
  const localizedName = formattedDeck.translations?.[locale] || formattedDeck.translations?.vi || formattedDeck.name;
  const meta = {
    name: localizedName,
    page_title: formattedDeck.meta?.page_title || `${localizedName} | LinguaHub`,
    page_description: formattedDeck.meta?.page_description || formattedDeck.description || `${localizedName} - LinguaHub`
  };

  const pageProps = {
    initialDeck: formattedDeck,
    deckId: formattedDeck._id,
    previewCards,
    meta,
    initialGroups: formattedGroups
  };
  if (nextI18Next) pageProps._nextI18Next = nextI18Next;

  return {
    pageProps,
    __N_SSP: true
  };
}

export async function handleVocabularyApi(req, res, url, ctx) {
  const { method, pathname, helpers } = ctx;
  const {
    sendJson,
    requireAuth,
    resolveSession,
    parseJsonBody,
    cookieHeaders,
    getTimezone,
    rewardHelpers
  } = helpers;

  if (pathname === "/api/vocab-battle/leaderboard" && method === "GET") {
    sendJson(req, res, 200, { status: "success", message: "OK", data: [] });
    return true;
  }

  if ((pathname === "/api/vocabulary/enc/public" || pathname === "/api/vocabulary/public") && method === "GET") {
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") || 12)));
    const searchLower = normalizeText(url.searchParams.get("search")).toLowerCase();
    const anon = createAnonClient();

    const [{ data: catRows, error: catErr }, { data: deckRows, error: deckErr }] = await Promise.all([
      anon.from("vocab_categories").select("*").order("display_order", { ascending: true }),
      anon
        .from("vocabulary_decks")
        .select("*")
        .eq("is_official", true)
        .gt("total_cards", 0)
        .order("created_at", { ascending: true })
    ]);
    if (catErr || deckErr) {
      sendJson(req, res, 500, { status: "error", message: (catErr || deckErr).message, data: null });
      return true;
    }

    const catById = new Map((catRows || []).map((c) => [c.id, c]));
    const filteredDecks = (deckRows || []).filter((d) => deckMatchesSearch(d, catById.get(d.category_id), searchLower));
    const total = filteredDecks.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const paged = filteredDecks.slice((page - 1) * limit, page * limit);
    const formattedDecks = paged.map((d) => formatDeck(d));

    const groupsMap = new Map();
    for (const d of paged) {
      const catId = d.category_id || "uncategorized";
      if (!groupsMap.has(catId)) {
        const catRow = catById.get(catId);
        groupsMap.set(catId, {
          category: catRow ? formatCategory(catRow) : null,
          decks: [],
          total_decks: 0
        });
      }
      const entry = groupsMap.get(catId);
      entry.decks.push(formatDeck(d));
      entry.total_decks = entry.decks.length;
    }

    const categories = Array.from(groupsMap.values()).sort((a, b) => {
      const ao = a.category ? a.category.order : 9999;
      const bo = b.category ? b.category.order : 9999;
      return ao - bo;
    });

    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        categories,
        decks: formattedDecks,
        total,
        page,
        limit,
        total_pages: totalPages
      }
    });
    return true;
  }

  if ((pathname === "/api/vocabulary/enc/public/user-published" || pathname === "/api/vocabulary/public/user-published") && method === "GET") {
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.max(1, Math.min(60, Number(url.searchParams.get("limit") || 12)));
    const searchLower = normalizeText(url.searchParams.get("search")).toLowerCase();
    const localeFilter = normalizeText(url.searchParams.get("locale"));
    const sortBy = normalizeText(url.searchParams.get("sort_by") || "created_at");
    const anon = createAnonClient();

    let query = anon
      .from("vocabulary_decks")
      .select("*")
      .eq("is_official", false)
      .eq("is_public", true)
      .eq("status", "published");

    if (localeFilter && localeFilter !== "all") {
      query = query.eq("locale", localeFilter);
    }
    if (sortBy === "study_count") {
      query = query.order("study_count", { ascending: false }).order("created_at", { ascending: false });
    } else if (sortBy === "total_cards") {
      query = query.order("total_cards", { ascending: false }).order("created_at", { ascending: false });
    } else {
      query = query.order("created_at", { ascending: false });
    }

    const { data: rows, error } = await query;
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null });
      return true;
    }

    const filtered = (rows || []).filter((r) => deckMatchesSearch(r, null, searchLower));
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const paged = filtered.slice((page - 1) * limit, page * limit);

    const authorIds = Array.from(new Set(paged.map((r) => r.user_id).filter(Boolean)));
    const authorsMap = new Map();
    if (authorIds.length) {
      const { data: authors } = await anon
        .from("public_profiles")
        .select("id, username, display_name, photo_url")
        .in("id", authorIds);
      for (const a of authors || []) {
        authorsMap.set(a.id, a);
      }
    }

    const decks = paged.map((r) => formatDeck(r, authorsMap.get(r.user_id) || null));
    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        decks,
        total,
        page,
        limit,
        totalPages
      }
    });
    return true;
  }

  const bySlugMatch = /^\/api\/vocabulary\/(?:enc\/)?public\/by-slug\/([^/]+)$/.exec(pathname);
  if (bySlugMatch && method === "GET") {
    const slug = decodeURIComponent(bySlugMatch[1]);
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const row = await lookupDeckRow(client, slug);
    if (!row) {
      sendJson(req, res, 404, { status: "error", message: "Deck not found", data: null }, cookieHeaders(resolved));
      return true;
    }
    if (url.searchParams.get("incrementView") === "true") {
      const { data: nextCount } = await client.rpc("increment_vocab_deck_study", { p_deck_id: row.id });
      if (typeof nextCount === "number") row.study_count = nextCount;
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: formatDeck(row) }, cookieHeaders(resolved));
    return true;
  }

  const publicGroupsMatch = /^\/api\/vocabulary\/(?:enc\/)?public\/([^/]+)\/groups$/.exec(pathname);
  if (publicGroupsMatch && method === "GET") {
    const deckId = decodeURIComponent(publicGroupsMatch[1]);
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const deckRow = await lookupDeckRow(client, deckId);
    const resolvedDeckId = deckRow ? deckRow.id : deckId;
    const { data, error } = await client
      .from("vocabulary_groups")
      .select("*")
      .eq("deck_id", resolvedDeckId)
      .order("display_order", { ascending: true });
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: (data || []).map(formatGroup) }, cookieHeaders(resolved));
    return true;
  }

  const publicGroupCardsMatch = /^\/api\/vocabulary\/(?:enc\/)?public\/([^/]+)\/groups\/([^/]+)\/cards$/.exec(pathname);
  if (publicGroupCardsMatch && method === "GET") {
    const deckId = decodeURIComponent(publicGroupCardsMatch[1]);
    const groupId = decodeURIComponent(publicGroupCardsMatch[2]);
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const [{ data: groupRow }, { data: cardRows, error }] = await Promise.all([
      client.from("vocabulary_groups").select("id, name").eq("id", groupId).maybeSingle(),
      client
        .from("vocabulary_cards")
        .select("*")
        .eq("deck_id", deckId)
        .eq("group_id", groupId)
        .order("display_order", { ascending: true })
    ]);
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    const groupName = groupRow?.name || "";
    const cards = (cardRows || []).map((c) => formatCard(c, groupName));
    sendJson(
      req,
      res,
      200,
      { status: "success", message: "OK", data: { cards, total: cards.length } },
      cookieHeaders(resolved)
    );
    return true;
  }

  const publicDeckMatch = /^\/api\/vocabulary\/(?:enc\/)?public\/([^/]+)$/.exec(pathname);
  if (publicDeckMatch && method === "GET") {
    const deckId = decodeURIComponent(publicDeckMatch[1]);
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const row = await lookupDeckRow(client, deckId);
    if (!row) {
      sendJson(req, res, 404, { status: "error", message: "Deck not found", data: null }, cookieHeaders(resolved));
      return true;
    }
    if (url.searchParams.get("incrementView") === "true") {
      const { data: nextCount } = await client.rpc("increment_vocab_deck_study", { p_deck_id: row.id });
      if (typeof nextCount === "number") row.study_count = nextCount;
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: formatDeck(row) }, cookieHeaders(resolved));
    return true;
  }

  const studyMatch = /^\/api\/vocabulary\/([^/]+)\/study$/.exec(pathname);
  if (studyMatch && method === "POST") {
    const rawId = decodeURIComponent(studyMatch[1]);
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const deckRow = await lookupDeckRow(client, rawId);
    const targetId = deckRow ? deckRow.id : rawId;
    const { data: studyCount } = await client.rpc("increment_vocab_deck_study", { p_deck_id: targetId });
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: { studied: true, deck_id: targetId, study_count: Number(studyCount || 0) }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if ((pathname === "/api/learning-vocabulary/enc/new" || pathname === "/api/learning-vocabulary/cards/new") && method === "GET") {
    const deckId = normalizeText(url.searchParams.get("deckId") || url.searchParams.get("deck_id"));
    const groupId = normalizeText(url.searchParams.get("groupId") || url.searchParams.get("group_id"));
    const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get("limit") || 100)));
    const mode = normalizeText(url.searchParams.get("mode"));
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();

    if (!deckId) {
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: { cards: [], words: [], items: [], total: 0 }
      }, cookieHeaders(resolved));
      return true;
    }

    let query = client
      .from("vocabulary_cards")
      .select("*")
      .eq("deck_id", deckId)
      .order("display_order", { ascending: true })
      .limit(limit);
    if (groupId) query = query.eq("group_id", groupId);

    const [{ data: cardRows, error }, { data: groupRows }] = await Promise.all([
      query,
      client.from("vocabulary_groups").select("id, name").eq("deck_id", deckId)
    ]);
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const studiedIds = new Set();
    if (resolved) {
      let progQuery = resolved.userClient
        .from("vocab_learning_progress")
        .select("card_id")
        .eq("user_id", resolved.profile.id)
        .eq("deck_id", deckId);
      if (groupId) progQuery = progQuery.eq("group_id", groupId);
      const { data: progRows } = await progQuery;
      for (const p of progRows || []) studiedIds.add(String(p.card_id));
    }

    const groupNames = new Map((groupRows || []).map((g) => [g.id, g.name]));
    const allFormatted = (cardRows || []).map((c) => formatCard(c, groupNames.get(c.group_id) || ""));
    const filtered = allFormatted.filter((c) => !studiedIds.has(String(c.card_id)));

    let resultCards = filtered;
    if (mode === "quiz" && filtered.length > 0) {
      const pool = await fetchQuizDistractorPool(client, deckId, allFormatted);
      resultCards = filtered.map((card) => ({
        ...card,
        quiz_options: buildQuizOptionsForCard(card, pool)
      }));
    }

    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        cards: resultCards,
        words: resultCards,
        items: resultCards,
        total: resultCards.length
      }
    }, cookieHeaders(resolved));
    return true;
  }

  if ((pathname === "/api/learning-vocabulary/enc/due" || pathname === "/api/learning-vocabulary/cards/due") && method === "GET") {
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 100)));
    const mode = normalizeText(url.searchParams.get("mode"));
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: { count: 0, cards: [], total: 0, items: [], pagination: { page: 1, limit, total: 0, pages: 1, totalPages: 1 } }
      });
      return true;
    }

    const nowIso = new Date().toISOString();
    const [{ data: dueRows }, { data: savedRows }, { data: deckRows }] = await Promise.all([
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
        .limit(limit),
      resolved.userClient
        .from("vocabulary_decks")
        .select("id, name")
    ]);

    const deckNames = new Map((deckRows || []).map((d) => [d.id, d.name]));
    const catalogIds = (dueRows || []).map((r) => r.card_id).filter(Boolean);
    const catalogMap = new Map();
    if (catalogIds.length) {
      const { data: catCards } = await resolved.userClient
        .from("vocabulary_cards")
        .select("*")
        .in("id", catalogIds);
      for (const c of catCards || []) catalogMap.set(c.id, c);
    }

    const cards = (dueRows || []).map((r) => formatProgressPayloadAsCard(r, catalogMap.get(r.card_id) || null, deckNames.get(r.deck_id) || ""));
    const seen = new Set(cards.map((c) => c.card_id));
    for (const sr of savedRows || []) {
      if (cards.length >= limit) break;
      if (seen.has(sr.id)) continue;
      seen.add(sr.id);
      const base = formatSavedReviewAsCard(sr);
      cards.push({
        ...base,
        status: "new",
        state: "new",
        review_count: 0,
        correct_count: 0,
        next_review_at: sr.created_at,
        progress: { status: "new", state: "new", review_count: 0, correct_count: 0, next_review_at: sr.created_at }
      });
    }

    let finalCards = cards;
    if (mode === "quiz" && cards.length > 0) {
      const pool = await fetchQuizDistractorPool(resolved.userClient, cards[0]?.deck_id || null, cards);
      finalCards = cards.map((card) => ({
        ...card,
        quiz_options: buildQuizOptionsForCard(card, pool)
      }));
    }

    const total = finalCards.length;
    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        count: total,
        cards: finalCards,
        total,
        items: finalCards,
        pagination: { page: 1, limit, total, pages: Math.max(1, Math.ceil(total / limit)), totalPages: Math.max(1, Math.ceil(total / limit)) }
      }
    }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/learning-vocabulary/cards" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const statusFilter = normalizeText(url.searchParams.get("status") || "all").toLowerCase();
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") || 20)));
    const searchLower = normalizeText(url.searchParams.get("search")).toLowerCase();
    const nowIso = new Date().toISOString();

    const [{ data: progRows }, { data: savedRows }, { data: deckRows }] = await Promise.all([
      resolved.userClient
        .from("vocab_learning_progress")
        .select("*")
        .eq("user_id", resolved.profile.id)
        .order("updated_at", { ascending: false }),
      resolved.userClient
        .from("vocabulary_reviews")
        .select("*")
        .eq("user_id", resolved.profile.id)
        .order("created_at", { ascending: false }),
      resolved.userClient
        .from("vocabulary_decks")
        .select("id, name")
    ]);

    const deckNames = new Map((deckRows || []).map((d) => [d.id, d.name]));
    const catalogIds = (progRows || []).map((r) => r.card_id).filter(Boolean);
    const catalogMap = new Map();
    if (catalogIds.length) {
      const { data: catCards } = await resolved.userClient
        .from("vocabulary_cards")
        .select("*")
        .in("id", catalogIds);
      for (const c of catCards || []) catalogMap.set(c.id, c);
    }

    const allItems = [];
    const seen = new Set();
    for (const r of progRows || []) {
      seen.add(r.card_id);
      allItems.push(formatProgressPayloadAsCard(r, catalogMap.get(r.card_id) || null, deckNames.get(r.deck_id) || ""));
    }
    for (const sr of savedRows || []) {
      if (seen.has(sr.id)) continue;
      seen.add(sr.id);
      const base = formatSavedReviewAsCard(sr);
      allItems.push({
        ...base,
        deck_name: deckNames.get(base.deck_id) || "",
        status: "new",
        state: "new",
        review_count: 0,
        correct_count: 0,
        next_review_at: sr.created_at
      });
    }

    const filtered = allItems.filter((item) => {
      if (statusFilter && statusFilter !== "all") {
        if (statusFilter === "due") {
          if (item.next_review_at && item.next_review_at > nowIso) return false;
        } else if (item.status !== statusFilter) {
          return false;
        }
      }
      if (searchLower) {
        const hay = [
          item.word,
          ...Object.values(item.translation || {}),
          ...Object.values(item.explanation || {})
        ].join(" ").toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    });

    const total = filtered.length;
    const pages = Math.max(1, Math.ceil(total / limit));
    const items = filtered.slice((page - 1) * limit, page * limit);

    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        items,
        cards: items,
        total,
        pagination: { page, limit, total, pages, totalPages: pages }
      }
    }, cookieHeaders(resolved));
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
    const todayStr = rewardHelpers.isoDateInTimezone(tz, 0);
    const nowIso = new Date().toISOString();

    const [{ data: progressRows }, { data: savedRows }] = await Promise.all([
      resolved.userClient
        .from("vocab_learning_progress")
        .select("card_id, state, next_review_at, last_reviewed_at, created_at, total_reviews, correct_reviews")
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

    sendJson(req, res, 200, {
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
        streak_days: Number(resolved.profile.current_streak || 0)
      }
    }, cookieHeaders(resolved));
    return true;
  }

  const groupsProgressMatch = /^\/api\/learning-vocabulary\/groups-progress\/([^/]+)$/.exec(pathname);
  if (groupsProgressMatch && method === "GET") {
    const deckId = decodeURIComponent(groupsProgressMatch[1]);
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: { groups: [] } });
      return true;
    }
    const nowIso = new Date().toISOString();
    const [{ data: groupRows }, { data: progRows }] = await Promise.all([
      resolved.userClient
        .from("vocabulary_groups")
        .select("id, total_cards")
        .eq("deck_id", deckId)
        .order("display_order", { ascending: true }),
      resolved.userClient
        .from("vocab_learning_progress")
        .select("group_id, state, next_review_at")
        .eq("user_id", resolved.profile.id)
        .eq("deck_id", deckId)
    ]);

    const statsByGroup = new Map();
    for (const p of progRows || []) {
      const gid = p.group_id || "";
      if (!gid) continue;
      if (!statsByGroup.has(gid)) {
        statsByGroup.set(gid, { studied: 0, learning: 0, reviewing: 0, mastered: 0, due: 0 });
      }
      const st = statsByGroup.get(gid);
      st.studied += 1;
      if (p.state === "mastered") st.mastered += 1;
      else if (p.state === "reviewing") st.reviewing += 1;
      else st.learning += 1;
      if (!p.next_review_at || p.next_review_at <= nowIso) st.due += 1;
    }

    const groups = (groupRows || []).map((g) => {
      const totalCards = Number(g.total_cards || 0);
      const st = statsByGroup.get(g.id) || { studied: 0, learning: 0, reviewing: 0, mastered: 0, due: 0 };
      const newCards = Math.max(0, totalCards - st.studied);
      const progressPct = totalCards > 0 ? Math.min(100, Math.round((st.studied / totalCards) * 100)) : 0;
      const status = totalCards > 0 && st.studied >= totalCards
        ? "completed"
        : st.studied > 0
          ? "in_progress"
          : "not_started";
      return {
        group_id: g.id,
        total_cards: totalCards,
        studied_cards: st.studied,
        new_cards: newCards,
        learning_cards: st.learning,
        reviewing_cards: st.reviewing,
        mastered_cards: st.mastered,
        due_cards: st.due,
        progress_percentage: progressPct,
        status
      };
    });

    sendJson(req, res, 200, { status: "success", message: "OK", data: { groups } }, cookieHeaders(resolved));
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
    const cardId = normalizeText(body.cardId || body.card_id);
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

    let deckId = body.deckId || body.deck_id || existing?.deck_id || null;
    let groupId = body.groupId || body.group_id || existing?.group_id || null;
    let word = body.word || existing?.word || "";
    let cardPayload = existing?.card_payload || (body.card && typeof body.card === "object" ? body.card : {});

    if (!existing || !deckId || !groupId || !word) {
      const lookedUp = await lookupCardForTracking(resolved.userClient, resolved.profile.id, cardId);
      if (lookedUp) {
        deckId = deckId || lookedUp.deck_id;
        groupId = groupId || lookedUp.group_id;
        word = word || lookedUp.word;
        cardPayload = Object.keys(cardPayload || {}).length ? cardPayload : lookedUp.card_payload;
      }
    }

    const sm2 = computeSm2Schedule(existing, body.rating);
    const nowIso = new Date().toISOString();
    const totalReviews = Number(existing?.total_reviews || 0) + 1;
    const correctReviews = Number(existing?.correct_reviews || 0) + (sm2.isCorrect ? 1 : 0);

    const { error: upsertErr } = await resolved.userClient
      .from("vocab_learning_progress")
      .upsert(
        {
          user_id: resolved.profile.id,
          card_id: cardId,
          deck_id: deckId,
          group_id: groupId,
          word,
          card_payload: cardPayload || {},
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
    if (upsertErr) {
      sendJson(req, res, 500, { status: "error", message: upsertErr.message, data: null }, cookieHeaders(resolved));
      return true;
    }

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
      rewardHelpers
    );

    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        success: true,
        diamonds_earned: reward.diamondsEarned,
        xp_earned: reward.xpEarned,
        streak_updated: Boolean(reward.streakUpdated),
        new_streak: reward.newStreak ?? resolved.profile.current_streak ?? 0,
        last_streak_date: reward.lastStreakDate ?? resolved.profile.last_streak_date ?? null,
        level_state: reward.levelState,
        next_review_at: sm2.next_review_at,
        state: sm2.state
      }
    }, cookieHeaders(resolved));
    return true;
  }

  const masterMatch = /^\/api\/learning-vocabulary\/card\/([^/]+)\/master$/.exec(pathname);
  if (masterMatch && method === "PUT") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const cardId = decodeURIComponent(masterMatch[1]);
    const tz = getTimezone(req, null);
    const { data: existing } = await resolved.userClient
      .from("vocab_learning_progress")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .eq("card_id", cardId)
      .maybeSingle();

    let deckId = existing?.deck_id || null;
    let groupId = existing?.group_id || null;
    let word = existing?.word || "";
    let cardPayload = existing?.card_payload || {};
    if (!existing) {
      const lookedUp = await lookupCardForTracking(resolved.userClient, resolved.profile.id, cardId);
      if (lookedUp) {
        deckId = lookedUp.deck_id;
        groupId = lookedUp.group_id;
        word = lookedUp.word;
        cardPayload = lookedUp.card_payload;
      }
    }

    const nowIso = new Date().toISOString();
    const nextReviewAt = new Date(Date.now() + 30 * 86400000).toISOString();
    const { error } = await resolved.userClient
      .from("vocab_learning_progress")
      .upsert(
        {
          user_id: resolved.profile.id,
          card_id: cardId,
          deck_id: deckId,
          group_id: groupId,
          word,
          card_payload: cardPayload,
          state: "mastered",
          ease_factor: Math.max(2.5, Number(existing?.ease_factor || 2.5)),
          interval_days: 30,
          repetitions: Math.max(1, Number(existing?.repetitions || 0) + 1),
          next_review_at: nextReviewAt,
          last_reviewed_at: nowIso,
          total_reviews: Number(existing?.total_reviews || 0) + 1,
          correct_reviews: Number(existing?.correct_reviews || 0) + 1,
          updated_at: nowIso
        },
        { onConflict: "user_id,card_id" }
      );
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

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
      rewardHelpers
    );

    sendJson(req, res, 200, {
      status: "success",
      message: "Mastered",
      data: {
        mastered: true,
        state: "mastered",
        next_review_at: nextReviewAt,
        diamonds_earned: reward.diamondsEarned,
        xp_earned: reward.xpEarned
      }
    }, cookieHeaders(resolved));
    return true;
  }

  const resetCardMatch = /^\/api\/learning-vocabulary\/card\/([^/]+)$/.exec(pathname);
  if (resetCardMatch && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const cardId = decodeURIComponent(resetCardMatch[1]);
    await resolved.userClient
      .from("vocab_learning_progress")
      .delete()
      .eq("user_id", resolved.profile.id)
      .eq("card_id", cardId);
    sendJson(req, res, 200, { status: "success", message: "Deleted", data: { deleted: true } }, cookieHeaders(resolved));
    return true;
  }

  const resetGroupMatch = /^\/api\/learning-vocabulary\/group\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (resetGroupMatch && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const deckId = decodeURIComponent(resetGroupMatch[1]);
    const groupId = decodeURIComponent(resetGroupMatch[2]);
    await resolved.userClient
      .from("vocab_learning_progress")
      .delete()
      .eq("user_id", resolved.profile.id)
      .eq("deck_id", deckId)
      .eq("group_id", groupId);
    sendJson(req, res, 200, { status: "success", message: "Deleted", data: { deleted: true } }, cookieHeaders(resolved));
    return true;
  }

  const resetDeckMatch = /^\/api\/learning-vocabulary\/deck\/([^/]+)$/.exec(pathname);
  if (resetDeckMatch && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const deckId = decodeURIComponent(resetDeckMatch[1]);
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
    const cardIds = Array.isArray(body?.cardIds) ? body.cardIds.map(String).filter(Boolean) : [];
    if (cardIds.length) {
      await resolved.userClient
        .from("vocab_learning_progress")
        .delete()
        .eq("user_id", resolved.profile.id)
        .in("card_id", cardIds);
      await resolved.userClient
        .from("vocabulary_reviews")
        .delete()
        .eq("user_id", resolved.profile.id)
        .in("id", cardIds);
    }
    sendJson(req, res, 200, { status: "success", message: "Removed", data: { removed: cardIds.length } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/learning-vocabulary/cards/reset" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const cardIds = Array.isArray(body?.cardIds) ? body.cardIds.map(String).filter(Boolean) : [];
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

  if (pathname === "/api/learning-vocabulary/session/current" && method === "GET") {
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: null });
      return true;
    }

    const { data: latest } = await resolved.userClient
      .from("vocab_learning_progress")
      .select("deck_id, group_id, updated_at")
      .eq("user_id", resolved.profile.id)
      .not("deck_id", "is", null)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!latest?.deck_id) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: null }, cookieHeaders(resolved));
      return true;
    }

    const nowIso = new Date().toISOString();
    const [{ data: deckRow }, { data: groupRow }, { data: progRows }] = await Promise.all([
      resolved.userClient.from("vocabulary_decks").select("*").eq("id", latest.deck_id).maybeSingle(),
      latest.group_id
        ? resolved.userClient.from("vocabulary_groups").select("id, name, total_cards").eq("id", latest.group_id).maybeSingle()
        : Promise.resolve({ data: null }),
      resolved.userClient
        .from("vocab_learning_progress")
        .select("group_id, next_review_at")
        .eq("user_id", resolved.profile.id)
        .eq("deck_id", latest.deck_id)
    ]);

    if (!deckRow) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: null }, cookieHeaders(resolved));
      return true;
    }

    const dueCount = (progRows || []).filter((p) => !p.next_review_at || p.next_review_at <= nowIso).length;
    const studiedInScope = groupRow
      ? (progRows || []).filter((p) => p.group_id === groupRow.id).length
      : (progRows || []).length;
    const totalInScope = groupRow ? Number(groupRow.total_cards || 0) : Number(deckRow.total_cards || 0);

    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        deck: formatDeck(deckRow),
        group: groupRow ? { _id: groupRow.id, name: groupRow.name } : null,
        progress: {
          studied_cards: studiedInScope,
          total_cards: totalInScope,
          due_cards: dueCount
        },
        updated_at: latest.updated_at
      }
    }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/learning-vocabulary/session/history" && method === "GET") {
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: { sessions: [] } });
      return true;
    }

    const { data: progRows } = await resolved.userClient
      .from("vocab_learning_progress")
      .select("deck_id, total_reviews, updated_at")
      .eq("user_id", resolved.profile.id)
      .not("deck_id", "is", null);

    const byDeck = new Map();
    for (const r of progRows || []) {
      const did = r.deck_id;
      if (!did) continue;
      const cur = byDeck.get(did) || { studied: 0, reviews: 0, lastAt: r.updated_at };
      cur.studied += 1;
      cur.reviews += Number(r.total_reviews || 0);
      if (r.updated_at && (!cur.lastAt || r.updated_at > cur.lastAt)) cur.lastAt = r.updated_at;
      byDeck.set(did, cur);
    }

    const deckIds = Array.from(byDeck.keys());
    const sessions = [];
    if (deckIds.length) {
      const { data: deckRows } = await resolved.userClient
        .from("vocabulary_decks")
        .select("*")
        .in("id", deckIds);
      for (const d of deckRows || []) {
        const agg = byDeck.get(d.id);
        if (!agg) continue;
        const totalCards = Number(d.total_cards || 0);
        const sessionType = totalCards > 0 && agg.studied >= totalCards ? "completed" : "review";
        sessions.push({
          deck: formatDeck(d),
          session: {
            session_type: sessionType,
            total_cards_studied: agg.studied,
            total_reviews: agg.reviews,
            last_studied_at: agg.lastAt
          }
        });
      }
    }

    sendJson(req, res, 200, { status: "success", message: "OK", data: { sessions } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/learning-vocabulary/session/start" && method === "POST") {
    const resolved = await resolveSession(req);
    const body = await parseJsonBody(req);
    const deckId = normalizeText(body?.deckId || body?.deck_id);
    const groupId = normalizeText(body?.groupId || body?.group_id);
    let deck = null;
    if (deckId) {
      const client = resolved ? resolved.userClient : createAnonClient();
      const deckRow = await lookupDeckRow(client, deckId);
      if (deckRow) deck = formatDeck(deckRow);
    }
    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        session: {
          _id: makeId("vs"),
          deckId: deck?._id || deckId || null,
          groupId: groupId || null,
          deck,
          startedAt: new Date().toISOString()
        }
      }
    }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/user/vocabulary/decks" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit") || 20)));
    const searchLower = normalizeText(url.searchParams.get("search")).toLowerCase();

    const { data, error } = await resolved.userClient
      .from("vocabulary_decks")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .eq("is_official", false)
      .order("updated_at", { ascending: false });
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const filtered = (data || []).filter((r) => !searchLower || String(r.name || "").toLowerCase().includes(searchLower));
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const paged = filtered.slice((page - 1) * limit, page * limit).map((r) => formatDeck(r));

    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        decks: paged,
        items: paged,
        total,
        page,
        limit,
        totalPages
      }
    }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/user/vocabulary/decks" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    if (!body) {
      sendJson(req, res, 400, { status: "error", message: "Invalid JSON body", data: null });
      return true;
    }
    const name = normalizeText(body.name);
    if (!name) {
      sendJson(req, res, 400, { status: "error", message: "Deck name is required", data: null });
      return true;
    }

    const { count } = await resolved.userClient
      .from("vocabulary_decks")
      .select("id", { count: "exact", head: true })
      .eq("user_id", resolved.profile.id)
      .eq("is_official", false);
    if ((count || 0) >= MAX_USER_DECKS) {
      sendJson(req, res, 400, {
        status: "error",
        code: "LIMIT_EXCEEDED_DECKS",
        message: `Maximum ${MAX_USER_DECKS} decks allowed`,
        data: { max: MAX_USER_DECKS }
      }, cookieHeaders(resolved));
      return true;
    }

    const id = makeId("deck");
    const slug = slugifyName(name, id);
    const { data, error } = await resolved.userClient
      .from("vocabulary_decks")
      .insert({
        id,
        user_id: resolved.profile.id,
        slug,
        name,
        description: normalizeText(body.description),
        locale: normalizeText(body.locale) || "vi",
        thumbnail: typeof body.thumbnail === "string" && body.thumbnail.trim() ? body.thumbnail.trim() : null,
        is_public: false,
        is_official: false,
        status: "draft",
        total_groups: 0,
        total_cards: 0,
        study_count: 0,
        groups: [],
        meta: {}
      })
      .select("*")
      .single();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    sendJson(req, res, 200, { status: "success", message: "Created", data: formatDeck(data) }, cookieHeaders(resolved));
    return true;
  }

  const userDeckGroupsMatch = /^\/api\/user\/vocabulary\/decks\/([^/]+)\/groups$/.exec(pathname);
  if (userDeckGroupsMatch && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const deckId = decodeURIComponent(userDeckGroupsMatch[1]);
    const { data, error } = await resolved.userClient
      .from("vocabulary_groups")
      .select("*")
      .eq("deck_id", deckId)
      .eq("user_id", resolved.profile.id)
      .order("display_order", { ascending: true });
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: (data || []).map(formatGroup) }, cookieHeaders(resolved));
    return true;
  }

  const userDeckPublishMatch = /^\/api\/user\/vocabulary\/decks\/([^/]+)\/(publish|unpublish)$/.exec(pathname);
  if (userDeckPublishMatch && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const deckId = decodeURIComponent(userDeckPublishMatch[1]);
    const action = userDeckPublishMatch[2];

    const { data: deckRow } = await resolved.userClient
      .from("vocabulary_decks")
      .select("*")
      .eq("id", deckId)
      .eq("user_id", resolved.profile.id)
      .eq("is_official", false)
      .maybeSingle();
    if (!deckRow) {
      sendJson(req, res, 404, { status: "error", message: "Deck not found", data: null }, cookieHeaders(resolved));
      return true;
    }

    if (action === "publish" && Number(deckRow.total_cards || 0) < 1) {
      sendJson(req, res, 400, { status: "error", message: "Deck must contain at least 1 card before publishing", data: null }, cookieHeaders(resolved));
      return true;
    }

    const isPub = action === "publish";
    const { data: updated, error } = await resolved.userClient
      .from("vocabulary_decks")
      .update({
        is_public: isPub,
        status: isPub ? "published" : "draft",
        updated_at: new Date().toISOString()
      })
      .eq("id", deckId)
      .eq("user_id", resolved.profile.id)
      .select("*")
      .single();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: isPub ? "Published" : "Unpublished", data: formatDeck(updated) }, cookieHeaders(resolved));
    return true;
  }

  const userDeckByIdMatch = /^\/api\/user\/vocabulary\/decks\/([^/]+)$/.exec(pathname);
  if (userDeckByIdMatch) {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const deckId = decodeURIComponent(userDeckByIdMatch[1]);

    if (method === "GET") {
      const { data: deckRow, error } = await resolved.userClient
        .from("vocabulary_decks")
        .select("*")
        .eq("id", deckId)
        .eq("user_id", resolved.profile.id)
        .eq("is_official", false)
        .maybeSingle();
      if (error || !deckRow) {
        sendJson(req, res, 404, { status: "error", message: "Deck not found", data: null }, cookieHeaders(resolved));
        return true;
      }
      const deck = formatDeck(deckRow);
      if (url.searchParams.get("includeGroups") === "true") {
        const { data: groupRows } = await resolved.userClient
          .from("vocabulary_groups")
          .select("*")
          .eq("deck_id", deckId)
          .order("display_order", { ascending: true });
        deck.groups = (groupRows || []).map(formatGroup);
      }
      sendJson(req, res, 200, { status: "success", message: "OK", data: deck }, cookieHeaders(resolved));
      return true;
    }

    if (method === "PUT") {
      const body = await parseJsonBody(req);
      const patch = { updated_at: new Date().toISOString() };
      if (typeof body?.name === "string" && body.name.trim()) patch.name = body.name.trim();
      if (typeof body?.description === "string") patch.description = body.description.trim();
      if (typeof body?.locale === "string" && body.locale.trim()) patch.locale = body.locale.trim();
      if (typeof body?.thumbnail === "string") patch.thumbnail = body.thumbnail.trim() || null;
      const { data: updated, error } = await resolved.userClient
        .from("vocabulary_decks")
        .update(patch)
        .eq("id", deckId)
        .eq("user_id", resolved.profile.id)
        .eq("is_official", false)
        .select("*")
        .maybeSingle();
      if (error || !updated) {
        sendJson(req, res, error ? 400 : 404, { status: "error", message: error?.message || "Deck not found", data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "Updated", data: formatDeck(updated) }, cookieHeaders(resolved));
      return true;
    }

    if (method === "DELETE") {
      const { error } = await resolved.userClient
        .from("vocabulary_decks")
        .delete()
        .eq("id", deckId)
        .eq("user_id", resolved.profile.id)
        .eq("is_official", false);
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "Deleted", data: { deleted: true } }, cookieHeaders(resolved));
      return true;
    }
  }

  if (pathname === "/api/user/vocabulary/groups" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const deckId = normalizeText(body?.deck_id || body?.deckId);
    const name = normalizeText(body?.name);
    if (!deckId || !name) {
      sendJson(req, res, 400, { status: "error", message: "deck_id and name are required", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: deckRow } = await resolved.userClient
      .from("vocabulary_decks")
      .select("id")
      .eq("id", deckId)
      .eq("user_id", resolved.profile.id)
      .eq("is_official", false)
      .maybeSingle();
    if (!deckRow) {
      sendJson(req, res, 404, { status: "error", message: "Deck not found", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { count } = await resolved.userClient
      .from("vocabulary_groups")
      .select("id", { count: "exact", head: true })
      .eq("deck_id", deckId);
    if ((count || 0) >= MAX_USER_GROUPS) {
      sendJson(req, res, 400, {
        status: "error",
        code: "LIMIT_EXCEEDED_GROUPS",
        message: `Maximum ${MAX_USER_GROUPS} groups per deck`,
        data: { max: MAX_USER_GROUPS }
      }, cookieHeaders(resolved));
      return true;
    }

    const id = makeId("grp");
    const { data, error } = await resolved.userClient
      .from("vocabulary_groups")
      .insert({
        id,
        deck_id: deckId,
        user_id: resolved.profile.id,
        name,
        display_order: Number(count || 0) + 1,
        total_cards: 0,
        meta: {}
      })
      .select("*")
      .single();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "Created", data: formatGroup(data) }, cookieHeaders(resolved));
    return true;
  }

  const userGroupCardsMatch = /^\/api\/user\/vocabulary\/groups\/([^/]+)\/cards$/.exec(pathname);
  if (userGroupCardsMatch && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const groupId = decodeURIComponent(userGroupCardsMatch[1]);
    const [{ data: groupRow }, { data: cardRows, error }] = await Promise.all([
      resolved.userClient
        .from("vocabulary_groups")
        .select("id, name")
        .eq("id", groupId)
        .eq("user_id", resolved.profile.id)
        .maybeSingle(),
      resolved.userClient
        .from("vocabulary_cards")
        .select("*")
        .eq("group_id", groupId)
        .eq("user_id", resolved.profile.id)
        .order("display_order", { ascending: true })
    ]);
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    const gname = groupRow?.name || "";
    const cards = (cardRows || []).map((c) => formatCard(c, gname));
    sendJson(req, res, 200, { status: "success", message: "OK", data: cards }, cookieHeaders(resolved));
    return true;
  }

  const userGroupByIdMatch = /^\/api\/user\/vocabulary\/groups\/([^/]+)$/.exec(pathname);
  if (userGroupByIdMatch) {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const groupId = decodeURIComponent(userGroupByIdMatch[1]);

    if (method === "GET") {
      const { data } = await resolved.userClient
        .from("vocabulary_groups")
        .select("*")
        .eq("id", groupId)
        .eq("user_id", resolved.profile.id)
        .maybeSingle();
      if (!data) {
        sendJson(req, res, 404, { status: "error", message: "Group not found", data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "OK", data: formatGroup(data) }, cookieHeaders(resolved));
      return true;
    }
    if (method === "PUT") {
      const body = await parseJsonBody(req);
      const patch = { updated_at: new Date().toISOString() };
      if (typeof body?.name === "string" && body.name.trim()) patch.name = body.name.trim();
      if (typeof body?.order === "number") patch.display_order = body.order;
      const { data, error } = await resolved.userClient
        .from("vocabulary_groups")
        .update(patch)
        .eq("id", groupId)
        .eq("user_id", resolved.profile.id)
        .select("*")
        .maybeSingle();
      if (error || !data) {
        sendJson(req, res, error ? 400 : 404, { status: "error", message: error?.message || "Group not found", data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "Updated", data: formatGroup(data) }, cookieHeaders(resolved));
      return true;
    }
    if (method === "DELETE") {
      const { error } = await resolved.userClient
        .from("vocabulary_groups")
        .delete()
        .eq("id", groupId)
        .eq("user_id", resolved.profile.id);
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "Deleted", data: { deleted: true } }, cookieHeaders(resolved));
      return true;
    }
  }

  if (pathname === "/api/user/vocabulary/cards" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const deckId = normalizeText(body?.deck_id || body?.deckId);
    const groupId = normalizeText(body?.group_id || body?.groupId);
    const word = normalizeText(body?.word);
    if (!deckId || !groupId || !word) {
      sendJson(req, res, 400, { status: "error", message: "deck_id, group_id, and word are required", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: deckRow } = await resolved.userClient
      .from("vocabulary_decks")
      .select("id, locale")
      .eq("id", deckId)
      .eq("user_id", resolved.profile.id)
      .eq("is_official", false)
      .maybeSingle();
    if (!deckRow) {
      sendJson(req, res, 404, { status: "error", message: "Deck not found", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { count } = await resolved.userClient
      .from("vocabulary_cards")
      .select("id", { count: "exact", head: true })
      .eq("deck_id", deckId);
    if ((count || 0) >= MAX_USER_CARDS) {
      sendJson(req, res, 400, {
        status: "error",
        code: "LIMIT_EXCEEDED_CARDS",
        message: `Maximum ${MAX_USER_CARDS} cards per deck`,
        data: { max: MAX_USER_CARDS }
      }, cookieHeaders(resolved));
      return true;
    }

    const loc = deckRow.locale || "vi";
    const id = makeId("card");
    const { data, error } = await resolved.userClient
      .from("vocabulary_cards")
      .insert({
        id,
        deck_id: deckId,
        group_id: groupId,
        user_id: resolved.profile.id,
        word,
        type: normalizeText(body?.type),
        phonetics: normalizePhonetics(body?.phonetics),
        translation: normalizeDictField(body?.translation, loc),
        explanation: normalizeDictField(body?.explanation, "en"),
        example: normalizeDictField(body?.example, "en"),
        image_url: typeof body?.image_url === "string" && body.image_url.trim() ? body.image_url.trim() : null,
        notes: normalizeText(body?.notes),
        difficulty: normalizeText(body?.difficulty),
        display_order: Number(count || 0) + 1
      })
      .select("*")
      .single();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "Created", data: formatCard(data) }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/user/vocabulary/cards/import" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const deckId = normalizeText(body?.deck_id || body?.deckId);
    const rawCards = Array.isArray(body?.cards) ? body.cards : [];
    const options = body?.options && typeof body.options === "object" ? body.options : {};
    const skipDuplicates = options.skipDuplicates !== false;
    const defaultGroupName = normalizeText(options.defaultGroupName) || "Import";

    if (!deckId || !rawCards.length) {
      sendJson(req, res, 400, { status: "error", message: "deck_id and cards are required", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: deckRow } = await resolved.userClient
      .from("vocabulary_decks")
      .select("id, locale")
      .eq("id", deckId)
      .eq("user_id", resolved.profile.id)
      .eq("is_official", false)
      .maybeSingle();
    if (!deckRow) {
      sendJson(req, res, 404, { status: "error", message: "Deck not found", data: null }, cookieHeaders(resolved));
      return true;
    }

    const [{ data: existingGroups }, { data: existingCards }] = await Promise.all([
      resolved.userClient
        .from("vocabulary_groups")
        .select("id, name, display_order")
        .eq("deck_id", deckId),
      resolved.userClient
        .from("vocabulary_cards")
        .select("word_lower")
        .eq("deck_id", deckId)
    ]);

    const groupsByName = new Map((existingGroups || []).map((g) => [String(g.name).trim().toLowerCase(), g.id]));
    const existingWords = new Set((existingCards || []).map((c) => c.word_lower));
    let nextGroupOrder = (existingGroups || []).length + 1;
    let nextCardOrder = (existingCards || []).length + 1;
    let groupsCreated = 0;

    const ensureGroup = async (explicitGroupId, groupName) => {
      if (explicitGroupId) return explicitGroupId;
      const gname = normalizeText(groupName) || defaultGroupName;
      const key = gname.toLowerCase();
      if (groupsByName.has(key)) return groupsByName.get(key);
      const gid = makeId("grp");
      const { data: created } = await resolved.userClient
        .from("vocabulary_groups")
        .insert({
          id: gid,
          deck_id: deckId,
          user_id: resolved.profile.id,
          name: gname,
          display_order: nextGroupOrder,
          total_cards: 0,
          meta: {}
        })
        .select("id")
        .single();
      if (!created) return null;
      nextGroupOrder += 1;
      groupsCreated += 1;
      groupsByName.set(key, created.id);
      return created.id;
    };

    const loc = deckRow.locale || "vi";
    const toInsert = [];
    let skipped = 0;

    for (const raw of rawCards) {
      const word = normalizeText(raw?.word);
      if (!word) {
        skipped += 1;
        continue;
      }
      const lower = word.toLowerCase();
      if (skipDuplicates && existingWords.has(lower)) {
        skipped += 1;
        continue;
      }
      const gid = await ensureGroup(normalizeText(body?.group_id), raw?.group_name);
      if (!gid) {
        skipped += 1;
        continue;
      }
      existingWords.add(lower);
      const phonetics = raw?.phonetic?.text
        ? [{ text: String(raw.phonetic.text).trim(), audio: "", locale: "en-US" }]
        : normalizePhonetics(raw?.phonetics);
      toInsert.push({
        id: makeId("card"),
        deck_id: deckId,
        group_id: gid,
        user_id: resolved.profile.id,
        word,
        type: normalizeText(raw?.type),
        phonetics,
        translation: normalizeDictField(raw?.translation, loc),
        explanation: normalizeDictField(raw?.explanation, "en"),
        example: normalizeDictField(raw?.example, "en"),
        notes: normalizeText(raw?.notes),
        difficulty: normalizeText(raw?.difficulty),
        display_order: nextCardOrder
      });
      nextCardOrder += 1;
    }

    if (toInsert.length > 0) {
      const { error: insErr } = await resolved.userClient.from("vocabulary_cards").insert(toInsert);
      if (insErr) {
        sendJson(req, res, 400, { status: "error", message: insErr.message, data: null }, cookieHeaders(resolved));
        return true;
      }
    }

    sendJson(req, res, 200, {
      status: "success",
      message: `Imported ${toInsert.length} cards`,
      data: {
        imported: toInsert.length,
        skipped,
        total: rawCards.length,
        groups_created: groupsCreated
      }
    }, cookieHeaders(resolved));
    return true;
  }

  const userCardByIdMatch = /^\/api\/user\/vocabulary\/cards\/([^/]+)$/.exec(pathname);
  if (userCardByIdMatch) {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const cardId = decodeURIComponent(userCardByIdMatch[1]);

    if (method === "GET") {
      const { data } = await resolved.userClient
        .from("vocabulary_cards")
        .select("*")
        .eq("id", cardId)
        .eq("user_id", resolved.profile.id)
        .maybeSingle();
      if (!data) {
        sendJson(req, res, 404, { status: "error", message: "Card not found", data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "OK", data: formatCard(data) }, cookieHeaders(resolved));
      return true;
    }

    if (method === "PUT") {
      const body = await parseJsonBody(req);
      const { data: existing } = await resolved.userClient
        .from("vocabulary_cards")
        .select("id, deck_id")
        .eq("id", cardId)
        .eq("user_id", resolved.profile.id)
        .maybeSingle();
      if (!existing) {
        sendJson(req, res, 404, { status: "error", message: "Card not found", data: null }, cookieHeaders(resolved));
        return true;
      }
      const { data: deckRow } = await resolved.userClient
        .from("vocabulary_decks")
        .select("locale")
        .eq("id", existing.deck_id)
        .maybeSingle();
      const loc = deckRow?.locale || "vi";

      const patch = { updated_at: new Date().toISOString() };
      if (typeof body?.word === "string" && body.word.trim()) patch.word = body.word.trim();
      if (typeof body?.type === "string") patch.type = body.type.trim();
      if (body?.phonetics !== undefined) patch.phonetics = normalizePhonetics(body.phonetics);
      if (body?.translation !== undefined) patch.translation = normalizeDictField(body.translation, loc);
      if (body?.explanation !== undefined) patch.explanation = normalizeDictField(body.explanation, "en");
      if (body?.example !== undefined) patch.example = normalizeDictField(body.example, "en");
      if (typeof body?.notes === "string") patch.notes = body.notes.trim();
      if (typeof body?.difficulty === "string") patch.difficulty = body.difficulty.trim();
      if (typeof body?.group_id === "string" && body.group_id.trim()) patch.group_id = body.group_id.trim();

      const { data, error } = await resolved.userClient
        .from("vocabulary_cards")
        .update(patch)
        .eq("id", cardId)
        .eq("user_id", resolved.profile.id)
        .select("*")
        .single();
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "Updated", data: formatCard(data) }, cookieHeaders(resolved));
      return true;
    }

    if (method === "DELETE") {
      const { error } = await resolved.userClient
        .from("vocabulary_cards")
        .delete()
        .eq("id", cardId)
        .eq("user_id", resolved.profile.id);
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "Deleted", data: { deleted: true } }, cookieHeaders(resolved));
      return true;
    }
  }

  if (pathname === "/api/user/vocabulary/search" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const word = normalizeText(url.searchParams.get("word"));
    const locale = normalizeText(url.searchParams.get("locale")) || "vi";
    if (!word) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: [] }, cookieHeaders(resolved));
      return true;
    }

    const { data: localRows } = await resolved.userClient
      .from("vocabulary_cards")
      .select("word, type, phonetics, translation, explanation, example")
      .ilike("word_lower", `%${word.toLowerCase()}%`)
      .limit(10);

    const results = [];
    const seen = new Set();
    for (const r of localRows || []) {
      const key = `${String(r.word).toLowerCase()}|${String(r.type || "").toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        word: r.word,
        type: r.type || "",
        phonetics: Array.isArray(r.phonetics) ? r.phonetics : [],
        translation: r.translation || {},
        explanation: r.explanation || {},
        example: r.example || {}
      });
    }

    if (results.length < 3) {
      const ext = await fetchExternalDictionaryEntries(word, locale);
      for (const item of ext) {
        const key = `${String(item.word).toLowerCase()}|${String(item.type || "").toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(item);
      }
    }

    sendJson(req, res, 200, { status: "success", message: "OK", data: results.slice(0, 10) }, cookieHeaders(resolved));
    return true;
  }

  return false;
}
