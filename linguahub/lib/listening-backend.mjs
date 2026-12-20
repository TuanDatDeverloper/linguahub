import fsp from "node:fs/promises";
import path from "node:path";
import { createAnonClient } from "./supabase.mjs";
import { fetchStatsAndComments as fetchStoriesStatsAndComments } from "./stories-backend.mjs";
import lessonMediaMap from "./lesson-media-map.json" with { type: "json" };
import lessonTranscripts from "./lesson-transcripts.json" with { type: "json" };

const BUILD_ID = "5yvq-OgoPecVqxR6LR8-B";
const LESSON_PAYLOAD_KEY = "1sDbzv+sd1Lr+rhGYGf5Iyc+lFPFDTb6jgm58Zjfri4=";
const TRANSCRIPT_PAYLOAD_KEY = "ECJe1m62IPoNYovN/BiSXd5Xu6r1nrV86MZ0zCoX8To=";
const DAILY_QUOTA_LIMIT = 999;
const CACHE_TTL_MS = 10 * 60 * 1000;

const DICTATION_INDEX_REL = `_next/data/${BUILD_ID}/vi/dictation.json`;
const COMMUNITY_LIST_REL = "api/community-lessons.9af3409c48.json";
const COMMUNITY_SHORTS_REL = "api/community-lessons/shorts.6e77243a98.json";
const LESSON_TEMPLATE_DATA_REL = `_next/data/${BUILD_ID}/vi/lessons/dictation/kikis-delivery-service-official-english-trailer.json`;
const TOPIC_TEMPLATE_DATA_REL = `_next/data/${BUILD_ID}/vi/topics/movie-short-clip.json`;

let catalogCache = null;
const youtubeCache = new Map();
const youtubeSearchCache = new Map();
const dictionaryCache = new Map();

function base64ToBytes(b64) {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

async function encryptAesGcmPayload(obj, keyBase64) {
  const rawKey = base64ToBytes(keyBase64);
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(obj));
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, tagLength: 128 },
    key,
    plain
  );
  const encBytes = new Uint8Array(encrypted);
  const combined = new Uint8Array(iv.length + encBytes.length);
  combined.set(iv, 0);
  combined.set(encBytes, iv.length);
  return bytesToBase64(combined);
}

export function encryptLessonPayload(lessonObj) {
  return encryptAesGcmPayload(lessonObj, LESSON_PAYLOAD_KEY);
}

export function encryptTranscriptPayload(transcriptObj) {
  return encryptAesGcmPayload(transcriptObj, TRANSCRIPT_PAYLOAD_KEY);
}

function makeHexId(seed = "") {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  if (!seed) return hex;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return `${Math.abs(hash).toString(16).padStart(8, "0")}${hex.slice(8)}`;
}

function slugifyText(input) {
  return String(input || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

async function readPublicText(relPath, ctx = {}) {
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

async function readPublicJson(relPath, ctx = {}) {
  const text = await readPublicText(relPath, ctx);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function loadCatalog(ctx = {}) {
  if (catalogCache) return catalogCache;
  const [dictJson, commJson, shortsJson, lessonTplJson, topicTplJson] = await Promise.all([
    readPublicJson(DICTATION_INDEX_REL, ctx),
    readPublicJson(COMMUNITY_LIST_REL, ctx),
    readPublicJson(COMMUNITY_SHORTS_REL, ctx),
    readPublicJson(LESSON_TEMPLATE_DATA_REL, ctx),
    readPublicJson(TOPIC_TEMPLATE_DATA_REL, ctx)
  ]);

  const categories = dictJson?.pageProps?.categories || [];
  const beginner = dictJson?.pageProps?.beginner || [];
  const topicMap = new Map();
  const lessonMap = new Map();
  const lessonsByTopicSlug = new Map();
  const lessonsByTopicId = new Map();

  for (const rawTopic of [...categories, ...beginner]) {
    if (!rawTopic?.slug) continue;
    const topicMeta = {
      _id: rawTopic._id,
      name: rawTopic.name,
      slug: rawTopic.slug,
      order: rawTopic.order ?? 0,
      description: rawTopic.description || "",
      type: rawTopic.type || "youtube",
      status: rawTopic.status || "active",
      thumbnail: rawTopic.thumbnail || "",
      meta: rawTopic.meta || null,
      tag: rawTopic.tag || null,
      total_lessons: rawTopic.total_lessons ?? (rawTopic.lessons?.length || 0)
    };
    if (!topicMap.has(rawTopic.slug)) {
      topicMap.set(rawTopic.slug, topicMeta);
    }

    const list = [];
    for (const rawLesson of rawTopic.lessons || []) {
      if (!rawLesson?.slug) continue;
      const normalized = {
        ...rawLesson,
        topic_id: {
          _id: rawTopic._id,
          name: rawTopic.name,
          slug: rawTopic.slug,
          type: rawTopic.type || "youtube",
          meta: rawTopic.meta || undefined
        },
        view_count: 0,
        fake_count: 0,
        total_view_count: 0,
        is_pro: false,
        is_free: true
      };
      list.push(normalized);
      if (!lessonMap.has(rawLesson.slug)) {
        lessonMap.set(rawLesson.slug, normalized);
      }
    }
    if (!lessonsByTopicSlug.has(rawTopic.slug)) {
      lessonsByTopicSlug.set(rawTopic.slug, list);
    }
    if (rawTopic._id && !lessonsByTopicId.has(String(rawTopic._id))) {
      lessonsByTopicId.set(String(rawTopic._id), list);
    }
  }

  const staticCommunity = (Array.isArray(commJson?.data?.data) ? commJson.data.data : []).map((item) => ({
    ...item,
    view_count: 0,
    fake_count: 0,
    total_view_count: 0,
    like_count: 0,
    comment_count: 0
  }));
  const staticShorts = (Array.isArray(shortsJson?.data?.data) ? shortsJson.data.data : []).map((item) => ({
    ...item,
    view_count: 0,
    fake_count: 0,
    total_view_count: 0,
    like_count: 0,
    comment_count: 0
  }));

  catalogCache = {
    topicMap,
    lessonMap,
    lessonsByTopicSlug,
    lessonsByTopicId,
    allTopics: Array.from(topicMap.values()),
    allLessons: Array.from(lessonMap.values()),
    staticCommunity,
    staticShorts,
    lessonTemplateI18n: lessonTplJson?.pageProps?._nextI18Next || dictJson?.pageProps?._nextI18Next || null,
    topicTemplateI18n: topicTplJson?.pageProps?._nextI18Next || dictJson?.pageProps?._nextI18Next || null
  };
  return catalogCache;
}

export function extractYoutubeVideoId(rawUrl) {
  const input = String(rawUrl || "").trim();
  if (!input) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(input)) return input;
  try {
    const parsed = new URL(input);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0] || "";
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
      const v = parsed.searchParams.get("v");
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) {
        const id = parts[1];
        return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function formatDurationSeconds(totalSec) {
  const sec = Math.max(10, Math.round(Number(totalSec) || 60));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function parseDurationToSeconds(durationStr) {
  const parts = String(durationStr || "01:00").split(":").map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n))) return 60;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 60;
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/\s+/g, " ")
    .trim();
}

function buildWordsFromSentence(text, startMs, endMs) {
  const tokens = String(text || "").split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const span = Math.max(300, endMs - startMs);
  const step = span / tokens.length;
  return tokens.map((word, idx) => ({
    text: word,
    start_ms: Math.round(startMs + idx * step),
    end_ms: Math.round(startMs + (idx + 1) * step)
  }));
}

function cleanCaptionText(text) {
  return decodeHtmlEntities(String(text || ""))
    .replace(/\[(?:music|applause|laughter|cheering|screaming|sighs|gasps|inaudible|sound|audio|singing)[^\]]*\]/gi, " ")
    .replace(/>>+/g, " ")
    .replace(/♪+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function finalizeSentenceText(text) {
  const cleaned = cleanCaptionText(text).replace(/^[-–—:,\s]+/, "").trim();
  if (!cleaned) return "";
  if (cleaned === cleaned.toLowerCase() && /^[a-z]/.test(cleaned)) {
    return cleaned[0].toUpperCase() + cleaned.slice(1);
  }
  return cleaned;
}

function trimOverlappingEvents(rawEvents) {
  const filtered = rawEvents
    .map((ev) => ({
      text: cleanCaptionText(ev.text),
      startMs: Math.max(0, Math.round(Number(ev.startMs || 0))),
      endMs: Math.max(0, Math.round(Number(ev.endMs || 0)))
    }))
    .filter((ev) => ev.text && /[a-zA-Z0-9]/.test(ev.text))
    .sort((a, b) => a.startMs - b.startMs);

  for (let i = 0; i < filtered.length; i += 1) {
    const cur = filtered[i];
    const next = filtered[i + 1];
    if (next && next.startMs > cur.startMs && next.startMs < cur.endMs) {
      cur.endMs = next.startMs;
    }
    if (cur.endMs <= cur.startMs) {
      cur.endMs = cur.startMs + 800;
    }
  }
  return filtered;
}

function mergeCaptionSegments(rawEvents) {
  const normalized = trimOverlappingEvents(rawEvents);
  const merged = [];
  let bufferText = "";
  let bufferStart = 0;
  let bufferEnd = 0;

  const flush = () => {
    const clean = finalizeSentenceText(bufferText);
    if (clean && /[a-zA-Z0-9]/.test(clean)) {
      const startMs = Math.max(0, Math.round(bufferStart));
      const endMs = Math.max(startMs + 800, Math.round(bufferEnd));
      merged.push({
        order_index: merged.length + 1,
        text: clean,
        start_ms: startMs,
        end_ms: endMs,
        ipa: "",
        translations: {},
        words: buildWordsFromSentence(clean, startMs, endMs)
      });
    }
    bufferText = "";
    bufferStart = 0;
    bufferEnd = 0;
  };

  for (let i = 0; i < normalized.length; i += 1) {
    const ev = normalized[i];
    if (bufferText && ev.startMs - bufferEnd >= 1200 && bufferText.length >= 20) {
      flush();
    }
    if (!bufferText) {
      bufferStart = ev.startMs;
      bufferEnd = ev.endMs;
      bufferText = ev.text;
    } else {
      bufferText = `${bufferText} ${ev.text}`;
      bufferEnd = Math.max(bufferEnd, ev.endMs);
    }
    const endsSentence = /[.!?]["']?$/.test(ev.text);
    const tooLong = bufferText.length >= 85 || (bufferEnd - bufferStart) >= 5500;
    if (endsSentence || tooLong) {
      flush();
    }
  }
  flush();
  return merged.slice(0, 200);
}

function parseJson3Captions(json3Data) {
  const events = Array.isArray(json3Data?.events) ? json3Data.events : [];
  const raw = [];
  for (const ev of events) {
    if (!Array.isArray(ev.segs)) continue;
    const text = ev.segs.map((s) => s.utf8 || "").join("").replace(/\n+/g, " ").trim();
    if (!text) continue;
    const startMs = Number(ev.tStartMs || 0);
    const durMs = Number(ev.dDurationMs || 2500);
    raw.push({ text, startMs, endMs: startMs + durMs });
  }
  return mergeCaptionSegments(raw);
}

function parseXmlCaptions(xmlText) {
  const raw = [];
  const textTagRe = /<text[^>]*start="([^"]+)"(?:[^>]*dur="([^"]+)")?[^>]*>([\s\S]*?)<\/text>/g;
  let m;
  while ((m = textTagRe.exec(xmlText)) !== null) {
    const startMs = Math.round(Number(m[1] || 0) * 1000);
    const durMs = Math.round(Number(m[2] || 2.5) * 1000);
    const text = m[3].replace(/<[^>]+>/g, " ").replace(/\n+/g, " ").trim();
    if (text) raw.push({ text, startMs, endMs: startMs + durMs });
  }
  if (!raw.length) {
    const pTagRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
    while ((m = pTagRe.exec(xmlText)) !== null) {
      const attrs = m[1];
      const tMatch = /\bt="([^"]+)"/.exec(attrs);
      if (!tMatch) continue;
      const dMatch = /\bd="([^"]+)"/.exec(attrs);
      const startMs = Number(tMatch[1] || 0);
      const durMs = Number(dMatch ? dMatch[1] : 2500);
      const text = m[2].replace(/<[^>]+>/g, " ").replace(/\n+/g, " ").trim();
      if (text) raw.push({ text, startMs, endMs: startMs + durMs });
    }
  }
  return mergeCaptionSegments(raw);
}

function pickCaptionTrack(tracks) {
  if (!Array.isArray(tracks) || !tracks.length) return null;
  return (
    tracks.find((t) => t.languageCode === "en" && t.kind !== "asr") ||
    tracks.find((t) => /^en/i.test(t.languageCode) && t.kind !== "asr") ||
    tracks.find((t) => /^en/i.test(t.languageCode)) ||
    null
  );
}

async function downloadCaptionTrack(picked) {
  if (!picked?.baseUrl) return [];
  const baseNoFmt = picked.baseUrl.replace(/&fmt=[^&]+/g, "");
  const jsonUrl = `${baseNoFmt}&fmt=json3`;
  try {
    const jr = await fetch(jsonUrl, { signal: AbortSignal.timeout(8000) });
    if (jr.ok) {
      const text = await jr.text();
      if (text.trim().startsWith("{")) {
        const parsed = parseJson3Captions(JSON.parse(text));
        if (parsed.length) return parsed;
      } else if (text.trim().startsWith("<")) {
        const parsed = parseXmlCaptions(text);
        if (parsed.length) return parsed;
      }
    }
  } catch {}
  try {
    const xr = await fetch(picked.baseUrl, { signal: AbortSignal.timeout(8000) });
    if (xr.ok) {
      const text = await xr.text();
      if (text.trim().startsWith("{")) {
        return parseJson3Captions(JSON.parse(text));
      }
      return parseXmlCaptions(text);
    }
  } catch {}
  return [];
}

async function fetchYoutubeCaptionsInnertube(videoId) {
  const clients = [
    {
      clientName: "ANDROID",
      clientVersion: "20.10.38",
      androidSdkVersion: 34,
      hl: "en",
      gl: "US",
      ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 14)"
    },
    {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.2.0.22C152",
      hl: "en",
      gl: "US",
      ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_2 like Mac OS X;)"
    }
  ];

  let details = null;
  for (const cfg of clients) {
    try {
      const { ua, ...clientBody } = cfg;
      const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        signal: AbortSignal.timeout(10000),
        headers: {
          "Content-Type": "application/json",
          "User-Agent": ua
        },
        body: JSON.stringify({
          videoId,
          context: { client: clientBody }
        })
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (!details && data?.videoDetails) details = data.videoDetails;
      const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      const picked = pickCaptionTrack(tracks);
      if (picked) {
        const sentences = await downloadCaptionTrack(picked);
        if (sentences.length) {
          return { details: data?.videoDetails || details, sentences };
        }
      }
    } catch {}
  }
  return { details, sentences: [] };
}

function buildFallbackSentences(title, durationSec = 60) {
  const cleanTitle = String(title || "English Listening Practice").replace(/\s+/g, " ").trim();
  const templates = [
    `Welcome to today's English listening lesson: ${cleanTitle}.`,
    "Listen carefully to each sentence and focus on natural pronunciation and rhythm.",
    "Try typing what you hear first, then replay any tricky words as many times as you need.",
    "Shadowing along with the speaker helps build fluency, stress patterns, and confidence.",
    "Great job practicing consistently every single day."
  ];
  const stepMs = Math.max(3000, Math.floor((Math.min(durationSec, 45) * 1000) / templates.length));
  return templates.map((text, idx) => {
    const startMs = idx * stepMs;
    const endMs = startMs + stepMs - 200;
    return {
      order_index: idx + 1,
      text,
      start_ms: startMs,
      end_ms: endMs,
      ipa: "",
      translations: {},
      words: buildWordsFromSentence(text, startMs, endMs)
    };
  });
}

function extractBalancedJson(source, marker) {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf("{", idx);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length && i < start + 600000; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function findVideoRenderers(obj, out = []) {
  if (!obj || typeof obj !== "object") return out;
  if (obj.videoRenderer && obj.videoRenderer.videoId) {
    const v = obj.videoRenderer;
    out.push({
      videoId: v.videoId,
      title: v.title?.runs?.map((r) => r.text).join("") || "",
      duration: v.lengthText?.simpleText || ""
    });
    if (out.length >= 10) return out;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      findVideoRenderers(item, out);
      if (out.length >= 10) break;
    }
  } else {
    for (const k of Object.keys(obj)) {
      findVideoRenderers(obj[k], out);
      if (out.length >= 10) break;
    }
  }
  return out;
}

function scoreSearchCandidate(cand, targetTokens, targetSec) {
  const candTokens = new Set(
    String(cand.title || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1)
  );
  let overlap = 0;
  for (const t of targetTokens) {
    if (candTokens.has(t)) overlap += 1;
  }
  const titleScore = targetTokens.length ? overlap / targetTokens.length : 0;
  const candSec = cand.duration ? parseDurationToSeconds(cand.duration) : 0;
  let durScore = 0;
  if (targetSec > 0 && candSec > 0) {
    const diff = Math.abs(candSec - targetSec);
    if (diff <= 5) durScore = 1;
    else if (diff <= 20) durScore = 0.7;
    else if (diff <= 60) durScore = 0.4;
    else if (diff <= 180) durScore = 0.15;
  }
  return titleScore * 2 + durScore;
}

async function isYoutubeEmbeddable(videoId) {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`,
      { signal: AbortSignal.timeout(5000) }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function searchYoutubeVideoId(title, topicName = "", targetSec = 0) {
  const cleanTitle = String(title || "").replace(/[|?:!"'()[\]]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleanTitle) return null;
  const cacheKey = `${cleanTitle}__${topicName}`;
  const cached = youtubeSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.videoId;
  }

  const targetTokens = cleanTitle
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
  const queries = [
    topicName ? `${cleanTitle} ${topicName}` : cleanTitle,
    `${cleanTitle} English`
  ];

  for (const q of queries) {
    try {
      const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, {
        signal: AbortSignal.timeout(7000),
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9"
        }
      });
      if (!res.ok) continue;
      const html = await res.text();
      const data = extractBalancedJson(html, "var ytInitialData =");
      const candidates = findVideoRenderers(data)
        .map((c) => ({ ...c, score: scoreSearchCandidate(c, targetTokens, targetSec) }))
        .sort((a, b) => b.score - a.score);
      for (const cand of candidates.slice(0, 6)) {
        if (/^[a-zA-Z0-9_-]{11}$/.test(cand.videoId) && (await isYoutubeEmbeddable(cand.videoId))) {
          youtubeSearchCache.set(cacheKey, { ts: Date.now(), videoId: cand.videoId });
          return cand.videoId;
        }
      }
    } catch {}
  }

  youtubeSearchCache.set(cacheKey, { ts: Date.now(), videoId: null });
  return null;
}

export async function fetchYoutubeLessonData(rawUrl, hints = {}) {
  const videoId = extractYoutubeVideoId(rawUrl);
  if (!videoId) return null;

  const cached = youtubeCache.get(videoId);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const isShortsUrl = /\/shorts\//i.test(String(rawUrl || ""));
  let title = hints.title || `YouTube Lesson (${videoId})`;
  let authorName = hints.channelName || "YouTube Creator";
  let thumbnail = hints.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  let durationSec = parseDurationToSeconds(hints.duration || "01:30");
  let channelId = hints.channelId || null;
  let description = "";
  let sentences = [];

  try {
    const oembedRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`);
    if (oembedRes.ok) {
      const oembed = await oembedRes.json();
      if (oembed?.title) title = oembed.title;
      if (oembed?.author_name) authorName = oembed.author_name;
      if (oembed?.thumbnail_url) thumbnail = oembed.thumbnail_url;
    }
  } catch {}

  const innertube = await fetchYoutubeCaptionsInnertube(videoId);
  if (innertube.details) {
    if (innertube.details.title) title = innertube.details.title;
    if (innertube.details.author) authorName = innertube.details.author;
    if (innertube.details.channelId) channelId = innertube.details.channelId;
    if (innertube.details.shortDescription) description = innertube.details.shortDescription.slice(0, 600);
    if (Number(innertube.details.lengthSeconds) > 0) durationSec = Number(innertube.details.lengthSeconds);
  }
  if (innertube.sentences.length) {
    sentences = innertube.sentences;
  }

  if (!sentences.length) {
    try {
      const pageRes = await fetch(`${canonicalUrl}&hl=en`, {
        signal: AbortSignal.timeout(10000),
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9"
        }
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const playerResp = extractBalancedJson(html, "ytInitialPlayerResponse");
        const details = playerResp?.videoDetails;
        if (details) {
          if (details.title) title = details.title;
          if (details.author) authorName = details.author;
          if (details.channelId) channelId = details.channelId;
          if (details.shortDescription) description = details.shortDescription.slice(0, 600);
          if (Number(details.lengthSeconds) > 0) durationSec = Number(details.lengthSeconds);
        }

        const tracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        const picked = pickCaptionTrack(tracks);
        if (picked) {
          sentences = await downloadCaptionTrack(picked);
        }
      }
    } catch {}
  }

  const hasRealCaptions = sentences.length > 0;
  if (!hasRealCaptions) {
    sentences = buildFallbackSentences(title, durationSec);
  }

  const duration = hints.duration || formatDurationSeconds(durationSec);
  const difficulty = hints.difficulty || (sentences.length > 40 ? "B2" : sentences.length > 18 ? "B1" : "A2");
  const isShort = Boolean(isShortsUrl || durationSec <= 90);

  const result = {
    videoId,
    youtubeUrl: canonicalUrl,
    title,
    description: description || title,
    channelId,
    channelName: authorName,
    thumbnail,
    duration,
    durationSec,
    difficulty,
    isShort,
    sentences
  };
  if (hasRealCaptions) {
    youtubeCache.set(videoId, { ts: Date.now(), data: result });
  }
  return result;
}

function formatAuthorObject(profileRow, fallbackEmail = "") {
  const username = profileRow?.username || (fallbackEmail ? fallbackEmail.split("@")[0] : "learner");
  return {
    uid: profileRow?.id || makeHexId(username),
    username,
    displayName: profileRow?.display_name || username,
    photoURL: profileRow?.avatar_url || "/assets/images/favicon/logo.png",
    selected_avatar_frame: profileRow?.selected_avatar_frame || null,
    selected_background: profileRow?.selected_background || null,
    selected_badge: profileRow?.selected_badge || null,
    level: Number(profileRow?.level || 1),
    premium: true
  };
}

function formatCommunityLessonRow(row, profileMap, currentUserId = null) {
  const prof = profileMap?.get(row.user_id) || null;
  const tags = Array.isArray(row.tags) && row.tags.length ? row.tags : ["English"];
  return {
    _id: row.id,
    title: row.title,
    description: row.description || "",
    duration: row.duration || "01:00",
    slug: row.slug,
    difficulty: row.difficulty || "B1",
    tags,
    tag_translations: { en: tags, vi: tags },
    thumbnail: row.thumbnail || `https://i.ytimg.com/vi/${row.youtube_video_id}/hqdefault.jpg`,
    type: "youtube",
    url: row.youtube_url,
    channel_id: row.channel_id || null,
    channel_name: row.channel_name || null,
    status: row.status || "APPROVED",
    is_short: Boolean(row.is_short),
    like_count: Number(row.like_count || 0),
    comment_count: Number(row.comment_count || 0),
    sentence_count: Number(row.sentence_count || 0),
    total_view_count: Number(row.view_count || 0),
    view_count: Number(row.view_count || 0),
    created_by: row.author_email || "",
    created_at: row.created_at,
    updated_at: row.updated_at,
    is_mine: Boolean(currentUserId && row.user_id === currentUserId),
    source: "community",
    author: formatAuthorObject(prof, row.author_email)
  };
}

async function fetchProfilesMap(client, userIds) {
  const ids = Array.from(new Set((userIds || []).filter(Boolean)));
  const map = new Map();
  if (!ids.length) return map;
  try {
    const { data } = await client
      .from("public_profiles")
      .select("id, username, display_name, avatar_url, level, selected_avatar_frame, selected_background, selected_badge")
      .in("id", ids);
    for (const row of data || []) {
      map.set(row.id, row);
    }
  } catch {}
  return map;
}

async function fetchApprovedCommunityLessons(limit = 100, currentUserId = null) {
  try {
    const anon = createAnonClient();
    const { data: rows } = await anon
      .from("community_lessons")
      .select("*")
      .eq("status", "APPROVED")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (!rows?.length) return [];
    const profileMap = await fetchProfilesMap(anon, rows.map((r) => r.user_id));
    return rows.map((row) => formatCommunityLessonRow(row, profileMap, currentUserId));
  } catch {
    return [];
  }
}

async function findSupabaseLessonByIdOrSlug(identifier, client = null) {
  const db = client || createAnonClient();
  try {
    const { data: byId } = await db
      .from("community_lessons")
      .select("*")
      .eq("id", identifier)
      .maybeSingle();
    if (byId) return byId;
    const { data: bySlug } = await db
      .from("community_lessons")
      .select("*")
      .eq("slug", identifier)
      .maybeSingle();
    return bySlug || null;
  } catch {
    return null;
  }
}

async function getSupabaseSentences(lessonId, client = null) {
  const db = client || createAnonClient();
  try {
    const { data } = await db
      .from("community_lesson_sentences")
      .select("*")
      .eq("lesson_id", lessonId)
      .order("order_index", { ascending: true });
    return data || [];
  } catch {
    return [];
  }
}

export async function fetchLessonStatsMap() {
  const map = new Map();
  try {
    const anon = createAnonClient();
    const { data } = await anon
      .from("lesson_stats")
      .select("lesson_key,view_count")
      .limit(5000);
    for (const row of data || []) {
      if (!row?.lesson_key) continue;
      map.set(String(row.lesson_key), Math.max(0, Number(row.view_count || 0)));
    }
  } catch {}
  return map;
}

export async function fetchLessonCommentCountsMap() {
  const map = new Map();
  try {
    const anon = createAnonClient();
    const { data } = await anon
      .from("lesson_comments")
      .select("resource_id")
      .eq("resource_type", "lesson")
      .is("parent_id", null)
      .limit(5000);
    for (const row of data || []) {
      if (!row?.resource_id) continue;
      const key = String(row.resource_id);
      map.set(key, (map.get(key) || 0) + 1);
    }
  } catch {}
  return map;
}

function resolveRealLessonViews(item, statsMap) {
  if (!item || !statsMap) return 0;
  const slugKey = item.slug ? String(item.slug) : "";
  if (slugKey && statsMap.has(slugKey)) return statsMap.get(slugKey);
  const idKey = item._id ? String(item._id) : "";
  if (idKey && statsMap.has(idKey)) return statsMap.get(idKey);
  return 0;
}

function applyStatsToStaticLesson(item, statsMap, commentCounts) {
  const views = resolveRealLessonViews(item, statsMap);
  const comments =
    (item?._id && commentCounts?.get(String(item._id))) ||
    (item?.slug && commentCounts?.get(String(item.slug))) ||
    0;
  return {
    ...item,
    view_count: views,
    fake_count: 0,
    total_view_count: views,
    like_count: 0,
    comment_count: comments
  };
}

export async function recordLessonView(slugOrId) {
  const key = String(slugOrId || "").trim();
  if (!key || key.length > 160) return 0;
  try {
    const anon = createAnonClient();
    const supa = await findSupabaseLessonByIdOrSlug(key, anon);
    if (supa) {
      const { data } = await anon.rpc("increment_community_lesson_view", { p_lesson_id: supa.id });
      return Math.max(0, Number(data || 0));
    }
    const { data } = await anon.rpc("increment_lesson_view", { p_lesson_key: key });
    return Math.max(0, Number(data || 0));
  } catch {
    return 0;
  }
}

export async function hydrateCatalogPageProps(pathname, pageProps) {
  if (!pageProps || typeof pageProps !== "object") return pageProps;
  const hasCategories = Array.isArray(pageProps.categories);
  const hasBeginner = Array.isArray(pageProps.beginner);
  const hasSections = Array.isArray(pageProps.sections);
  const hasInitialLessons = Array.isArray(pageProps.initialLessons);
  const hasStories = Array.isArray(pageProps.initial?.items);

  if (hasCategories || hasBeginner || hasSections || hasInitialLessons) {
    const statsMap = await fetchLessonStatsMap();
    const patchLesson = (lesson) => {
      if (!lesson || typeof lesson !== "object") return lesson;
      const views = resolveRealLessonViews(lesson, statsMap);
      return {
        ...lesson,
        view_count: views,
        fake_count: 0,
        total_view_count: views
      };
    };
    if (hasCategories) {
      pageProps.categories = pageProps.categories.map((cat) =>
        cat && Array.isArray(cat.lessons)
          ? { ...cat, lessons: cat.lessons.map(patchLesson) }
          : cat
      );
    }
    if (hasBeginner) {
      pageProps.beginner = pageProps.beginner.map((cat) =>
        cat && Array.isArray(cat.lessons)
          ? { ...cat, lessons: cat.lessons.map(patchLesson) }
          : cat
      );
    }
    if (hasSections) {
      pageProps.sections = pageProps.sections.map((sec) =>
        sec && Array.isArray(sec.lessons)
          ? { ...sec, lessons: sec.lessons.map(patchLesson) }
          : sec
      );
    }
    if (hasInitialLessons) {
      pageProps.initialLessons = pageProps.initialLessons.map(patchLesson);
    }
  }

  if (hasStories) {
    const storyIds = pageProps.initial.items
      .map((s) => (s?._id ? String(s._id) : ""))
      .filter(Boolean);
    const { statsMap, commentCounts } = await fetchStoriesStatsAndComments(storyIds);
    pageProps.initial.items = pageProps.initial.items.map((story) => {
      if (!story || typeof story !== "object") return story;
      const id = String(story._id || "");
      const st = statsMap.get(id);
      return {
        ...story,
        total_view_count: st ? st.view_count : 0,
        favorite_count: st ? st.favorite_count : 0,
        comment_count: commentCounts.get(id) || 0
      };
    });
  }

  return pageProps;
}

export async function buildDynamicTopicData(slug, locale = "vi", ctx = {}) {
  const catalog = await loadCatalog(ctx);
  const topic = catalog.topicMap.get(slug);
  if (!topic) return null;
  return {
    pageProps: {
      topic,
      meta: topic.meta || null,
      error: null,
      _nextI18Next: catalog.topicTemplateI18n
    },
    __N_SSG: true
  };
}

export async function buildDynamicDictationLessonData(slug, locale = "vi", ctx = {}) {
  const catalog = await loadCatalog(ctx);
  const supaLesson = await findSupabaseLessonByIdOrSlug(slug);
  let lessonObj = null;

  if (supaLesson) {
    const rows = await getSupabaseSentences(supaLesson.id);
    const sentences = rows.length
      ? rows.map((r) => ({
          _id: r.id,
          text: r.text,
          translations: r.translations || {},
          ipa: r.ipa || "",
          start_ms: Number(r.start_ms || 0),
          end_ms: Number(r.end_ms || 3000)
        }))
      : buildFallbackSentences(supaLesson.title, parseDurationToSeconds(supaLesson.duration)).map((s) => ({
          _id: makeHexId(`${supaLesson.id}_${s.order_index}`),
          text: s.text,
          translations: s.translations,
          ipa: s.ipa,
          start_ms: s.start_ms,
          end_ms: s.end_ms
        }));

    lessonObj = {
      _id: supaLesson.id,
      title: supaLesson.title,
      description: supaLesson.description || supaLesson.title,
      duration: supaLesson.duration || "01:00",
      topic_id: {
        _id: "682b5c1c49c0db70e9225d90",
        name: "Community Lessons",
        slug: "community-lessons"
      },
      slug: supaLesson.slug,
      difficulty: supaLesson.difficulty || "B1",
      type: "youtube",
      url: supaLesson.youtube_url,
      is_pro: false,
      sentence_ids: sentences,
      view_count: Number(supaLesson.view_count || 0),
      fake_count: 0,
      total_view_count: Number(supaLesson.view_count || 0),
      lessonProgress: null
    };
  } else {
    const normalizedSlug = slugifyText(slug);
    const catLesson =
      catalog.lessonMap.get(slug) ||
      catalog.lessonMap.get(normalizedSlug) ||
      catalog.staticCommunity.find((l) => l.slug === slug || l.slug === normalizedSlug || l._id === slug) ||
      catalog.staticShorts.find((l) => l.slug === slug || l.slug === normalizedSlug || l._id === slug);

    if (!catLesson) return null;

    let resolvedUrl = catLesson.url || "";
    let resolvedType = catLesson.type || "youtube";
    if (!resolvedUrl) {
      let mappedId = lessonMediaMap[catLesson.slug] || lessonMediaMap[normalizedSlug] || "";
      if (!mappedId) {
        mappedId =
          (await searchYoutubeVideoId(
            catLesson.title,
            catLesson.topic_id?.name || "",
            parseDurationToSeconds(catLesson.duration)
          )) || "";
      }
      if (/^[a-zA-Z0-9_-]{11}$/.test(mappedId)) {
        resolvedUrl = `https://www.youtube.com/watch?v=${mappedId}`;
        resolvedType = "youtube";
      }
    }

    let sentences = [];
    const baked = lessonTranscripts[catLesson.slug] || lessonTranscripts[normalizedSlug];
    if (baked && Array.isArray(baked.sentences) && baked.sentences.length > 0) {
      if (baked.videoId && /^[a-zA-Z0-9_-]{11}$/.test(baked.videoId)) {
        resolvedUrl = `https://www.youtube.com/watch?v=${baked.videoId}`;
        resolvedType = "youtube";
      }
      sentences = baked.sentences.map((s, idx) => ({
        _id: makeHexId(`${catLesson._id || catLesson.slug}_${idx + 1}`),
        text: s.text,
        translations: {},
        ipa: "",
        start_ms: Number(s.start_ms || 0),
        end_ms: Number(s.end_ms || 3000)
      }));
    } else if (resolvedUrl && extractYoutubeVideoId(resolvedUrl)) {
      const yt = await fetchYoutubeLessonData(resolvedUrl, {
        title: catLesson.title,
        duration: catLesson.duration,
        difficulty: catLesson.difficulty,
        thumbnail: catLesson.thumbnail
      });
      sentences = (yt?.sentences || []).map((s) => ({
        _id: makeHexId(`${catLesson._id || catLesson.slug}_${s.order_index}`),
        text: s.text,
        translations: s.translations || {},
        ipa: s.ipa || "",
        start_ms: s.start_ms,
        end_ms: s.end_ms
      }));
    }
    if (!sentences.length) {
      sentences = buildFallbackSentences(catLesson.title, parseDurationToSeconds(catLesson.duration)).map((s) => ({
        _id: makeHexId(`${catLesson._id || catLesson.slug}_${s.order_index}`),
        text: s.text,
        translations: s.translations,
        ipa: s.ipa,
        start_ms: s.start_ms,
        end_ms: s.end_ms
      }));
    }

    const topicInfo = catLesson.topic_id
      ? { _id: catLesson.topic_id._id, name: catLesson.topic_id.name, slug: catLesson.topic_id.slug }
      : { _id: "682b5c1c49c0db70e9225d90", name: "Community Lessons", slug: "community-lessons" };

    const statsMap = await fetchLessonStatsMap();
    const realViews = resolveRealLessonViews(catLesson, statsMap);
    lessonObj = {
      _id: catLesson._id || makeHexId(catLesson.slug),
      title: catLesson.title,
      description: catLesson.description || catLesson.title,
      duration: catLesson.duration || "01:00",
      topic_id: topicInfo,
      slug: catLesson.slug,
      difficulty: catLesson.difficulty || "B1",
      type: resolvedType,
      url: resolvedUrl,
      audio_url: catLesson.audio_url || undefined,
      is_pro: false,
      sentence_ids: sentences,
      view_count: realViews,
      fake_count: 0,
      total_view_count: realViews,
      lessonProgress: null
    };
  }

  const payload = await encryptLessonPayload(lessonObj);
  return {
    pageProps: {
      payload,
      lessonTitle: lessonObj.title,
      _nextI18Next: catalog.lessonTemplateI18n
    },
    __N_SSG: true
  };
}

export async function resolveCommunityLessonRedirectSlug(idOrSlug, ctx = {}) {
  const supa = await findSupabaseLessonByIdOrSlug(idOrSlug);
  if (supa?.slug) return supa.slug;
  const catalog = await loadCatalog(ctx);
  const found =
    catalog.staticCommunity.find((l) => l._id === idOrSlug || l.slug === idOrSlug) ||
    catalog.staticShorts.find((l) => l._id === idOrSlug || l.slug === idOrSlug);
  return found?.slug || null;
}

function matchesSearch(item, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  const title = String(item.title || "").toLowerCase();
  const tags = Array.isArray(item.tags) ? item.tags.join(" ").toLowerCase() : "";
  const slug = String(item.slug || "").toLowerCase();
  return title.includes(q) || tags.includes(q) || slug.includes(q);
}

function sortLessonsList(items, sortBy) {
  const copy = [...items];
  switch (sortBy) {
    case "popular":
    case "views":
    case "total_view_count":
      return copy.sort((a, b) => Number(b.total_view_count || 0) - Number(a.total_view_count || 0));
    case "newest":
    case "created_at":
      return copy.sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
    default:
      return copy;
  }
}

async function lookupDictionaryWord(word) {
  const clean = String(word || "").toLowerCase().replace(/[^\w\s'-]/gi, "").trim();
  if (!clean) return null;
  const cached = dictionaryCache.get(clean);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  let entry = null;
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean)}`);
    if (res.ok) {
      const arr = await res.json();
      const first = Array.isArray(arr) ? arr[0] : null;
      if (first) {
        const phoneticObj = (first.phonetics || []).find((p) => p.text) || {};
        const audioObj = (first.phonetics || []).find((p) => p.audio) || {};
        const meanings = (first.meanings || []).map((m) => ({
          partOfSpeech: m.partOfSpeech || "",
          definitions: (m.definitions || []).slice(0, 4).map((d) => ({
            definition: d.definition || "",
            example: d.example || ""
          }))
        }));
        entry = {
          word: first.word || clean,
          phonetic: first.phonetic || phoneticObj.text || "",
          audio: audioObj.audio || "",
          phonetics: first.phonetics || [],
          meanings,
          definitions: meanings.flatMap((m) => m.definitions.map((d) => d.definition))
        };
      }
    }
  } catch {}

  if (!entry) {
    entry = {
      word: clean,
      phonetic: "",
      audio: "",
      phonetics: [],
      meanings: [{ partOfSpeech: "noun", definitions: [{ definition: `English vocabulary term: ${clean}`, example: "" }] }],
      definitions: [`English vocabulary term: ${clean}`]
    };
  }

  dictionaryCache.set(clean, { ts: Date.now(), data: entry });
  return entry;
}

export async function handleListeningApi(req, res, url, ctx) {
  const { method, pathname, helpers } = ctx;
  const { sendJson, requireAuth, resolveSession, parseJsonBody, cookieHeaders, pushNotification } = helpers;

  if (pathname === "/api/lessons/suggest" && method === "GET") {
    const catalog = await loadCatalog(ctx);
    const lessonId = String(url.searchParams.get("lesson_id") || "").trim();
    const limit = Math.min(20, Math.max(1, Number(url.searchParams.get("limit") || 6)));
    const resolved = await resolveSession(req);
    const completedIds = new Set(
      (resolved?.profile?.lesson_progress?.completed || []).map((item) =>
        String(item?.lesson_id?._id || item?.lesson_id || item?._id || item)
      )
    );
    const statsMap = await fetchLessonStatsMap();
    const all = (catalog.allLessons || []).map((item) => {
      const views = resolveRealLessonViews(item, statsMap);
      return { ...item, view_count: views, fake_count: 0, total_view_count: views };
    });
    const current = all.find((l) => String(l._id) === lessonId || String(l.slug) === lessonId) || null;
    const picked = [];
    const usedIds = new Set();
    if (current) usedIds.add(String(current._id));

    const pushCandidates = (list) => {
      for (const item of list) {
        if (picked.length >= limit) break;
        const id = String(item._id);
        if (usedIds.has(id) || completedIds.has(id)) continue;
        usedIds.add(id);
        const views = resolveRealLessonViews(item, statsMap);
        picked.push({
          ...item,
          is_pro: false,
          is_free: true,
          view_count: views,
          fake_count: 0,
          total_view_count: views
        });
      }
    };

    if (current?.topic_id) {
      const sameTopic = catalog.lessonsByTopicId.get(String(current.topic_id)) || [];
      const currentOrder = Number(current.order || 0);
      const upcoming = sameTopic
        .filter((l) => Number(l.order || 0) >= currentOrder)
        .sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
      pushCandidates(upcoming);
      pushCandidates(sameTopic);
    }
    pushCandidates(sortLessonsList(all, "view"));
    if (picked.length < limit) {
      for (const item of all) {
        if (picked.length >= limit) break;
        const id = String(item._id);
        if (usedIds.has(id)) continue;
        usedIds.add(id);
        const views = resolveRealLessonViews(item, statsMap);
        picked.push({
          ...item,
          is_pro: false,
          is_free: true,
          view_count: views,
          fake_count: 0,
          total_view_count: views
        });
      }
    }

    sendJson(req, res, 200, { status: "success", message: "OK", data: picked }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/lessons" && method === "GET") {
    const catalog = await loadCatalog(ctx);
    const topicSlug = url.searchParams.get("topic_slug") || "";
    const topicId = url.searchParams.get("topic_id") || "";
    const difficulty = (url.searchParams.get("difficulty") || url.searchParams.get("level") || "").toUpperCase();
    const search = (url.searchParams.get("search") || url.searchParams.get("q") || "").trim();
    const sortBy = url.searchParams.get("sort_by") || "order";
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 24)));

    let topic = null;
    let sourceList = [];
    if (topicSlug) {
      topic = catalog.topicMap.get(topicSlug) || null;
      sourceList = catalog.lessonsByTopicSlug.get(topicSlug) || [];
    } else if (topicId) {
      topic = catalog.allTopics.find((t) => String(t._id) === topicId) || null;
      sourceList = catalog.lessonsByTopicId.get(topicId) || [];
    } else {
      sourceList = catalog.allLessons;
    }

    const statsMap = await fetchLessonStatsMap();
    let filtered = sourceList
      .filter((l) => {
        if (difficulty && difficulty !== "ALL" && String(l.difficulty || "").toUpperCase() !== difficulty) return false;
        if (search && !String(l.title || "").toLowerCase().includes(search.toLowerCase())) return false;
        return true;
      })
      .map((l) => {
        const views = resolveRealLessonViews(l, statsMap);
        return { ...l, view_count: views, fake_count: 0, total_view_count: views };
      });
    filtered = sortLessonsList(filtered, sortBy);

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit;
    const lessons = filtered.slice(start, start + limit);

    sendJson(req, res, 200, {
      status: "success",
      message: "Lessons retrieved successfully",
      data: {
        data: {
          lessons,
          topic,
          total,
          page,
          limit,
          totalPages
        }
      }
    });
    return true;
  }

  if (pathname === "/api/community-lessons/quota" && method === "GET") {
    const resolved = await resolveSession(req);
    let used = 0;
    if (resolved) {
      const since = new Date(Date.now() - 86400000).toISOString();
      const { count } = await resolved.userClient
        .from("community_lessons")
        .select("id", { count: "exact", head: true })
        .eq("user_id", resolved.profile.id)
        .gte("created_at", since);
      used = Number(count || 0);
    }
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          used,
          limit: DAILY_QUOTA_LIMIT,
          remaining: Math.max(0, DAILY_QUOTA_LIMIT - used),
          resets_at: new Date(Date.now() + 86400000).toISOString()
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/community-lessons/mine" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 24)));
    const { data: rows } = await resolved.userClient
      .from("community_lessons")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .order("created_at", { ascending: false });

    const all = rows || [];
    const profileMap = new Map([[resolved.profile.id, resolved.profile]]);
    const mapped = all.map((r) => formatCommunityLessonRow(r, profileMap, resolved.profile.id));
    const total = mapped.length;
    const start = (page - 1) * limit;
    const paged = mapped.slice(start, start + limit);

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          data: paged,
          total,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(total / limit))
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/community-lessons/shorts" && method === "GET") {
    const catalog = await loadCatalog(ctx);
    const resolved = await resolveSession(req);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 10)));
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));

    const [dbLessons, statsMap, commentCounts] = await Promise.all([
      fetchApprovedCommunityLessons(50, resolved?.profile?.id || null),
      fetchLessonStatsMap(),
      fetchLessonCommentCountsMap()
    ]);
    const dbShorts = dbLessons.filter((l) => l.is_short || parseDurationToSeconds(l.duration) <= 180);
    const seen = new Set(dbShorts.map((l) => l._id));
    const staticMerged = catalog.staticShorts
      .filter((l) => !seen.has(l._id))
      .map((l) => applyStatsToStaticLesson(l, statsMap, commentCounts));
    const merged = [...dbShorts, ...staticMerged];

    const start = (page - 1) * limit;
    const items = merged.slice(start, start + limit);
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          data: items,
          total: merged.length,
          page,
          limit,
          has_more: start + items.length < merged.length
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  const tagMatch = /^\/api\/community-lessons\/tags\/([^/]+)\/lessons$/.exec(pathname);
  if (tagMatch && method === "GET") {
    const tagSlug = decodeURIComponent(tagMatch[1]).toLowerCase();
    const catalog = await loadCatalog(ctx);
    const resolved = await resolveSession(req);
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 24)));

    const [dbLessons, statsMap, commentCounts] = await Promise.all([
      fetchApprovedCommunityLessons(100, resolved?.profile?.id || null),
      fetchLessonStatsMap(),
      fetchLessonCommentCountsMap()
    ]);
    const seen = new Set(dbLessons.map((l) => l._id));
    const staticMerged = catalog.staticCommunity
      .filter((l) => !seen.has(l._id))
      .map((l) => applyStatsToStaticLesson(l, statsMap, commentCounts));
    const merged = [...dbLessons, ...staticMerged];
    const filtered = merged.filter((l) => {
      const tags = [...(l.tags || []), ...(l.tag_translations?.en || []), ...(l.tag_translations?.vi || [])];
      return tags.some((t) => slugifyText(t) === tagSlug || String(t).toLowerCase().includes(tagSlug.replace(/-/g, " ")));
    });

    const start = (page - 1) * limit;
    const items = filtered.slice(start, start + limit);
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          data: items,
          total: filtered.length,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(filtered.length / limit))
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/community-lessons/from-youtube" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const rawUrl = String(body?.url || "").trim();
    const videoId = extractYoutubeVideoId(rawUrl);
    if (!videoId) {
      sendJson(req, res, 400, { status: "error", message: "Invalid YouTube URL", code: "INVALID_URL", data: null }, cookieHeaders(resolved));
      return true;
    }

    const anon = createAnonClient();
    const { data: existing } = await anon
      .from("community_lessons")
      .select("*")
      .eq("youtube_video_id", videoId)
      .maybeSingle();

    if (existing) {
      sendJson(
        req,
        res,
        200,
        {
          status: "success",
          message: "OK",
          data: {
            code: "EXISTING_LESSON",
            lesson_id: existing.id,
            slug: existing.slug,
            title: existing.title,
            thumbnail: existing.thumbnail,
            difficulty: existing.difficulty,
            duration: existing.duration,
            sentence_count: existing.sentence_count,
            total_view_count: existing.view_count,
            status: existing.status,
            is_mine: existing.user_id === resolved.profile.id,
            source: "community"
          }
        },
        cookieHeaders(resolved)
      );
      return true;
    }

    const ytData = await fetchYoutubeLessonData(rawUrl);
    if (!ytData) {
      sendJson(req, res, 400, { status: "error", message: "Could not read YouTube video", data: null }, cookieHeaders(resolved));
      return true;
    }

    const lessonId = makeHexId(videoId);
    const slug = `${slugifyText(ytData.title) || "youtube-lesson"}-${videoId.slice(0, 6).toLowerCase()}`;
    const nowIso = new Date().toISOString();
    const tags = Array.isArray(body?.tags) && body.tags.length ? body.tags : ["YouTube", "Listening"];

    const { data: inserted, error: insertErr } = await resolved.userClient
      .from("community_lessons")
      .insert({
        id: lessonId,
        slug,
        user_id: resolved.profile.id,
        author_email: resolved.profile.email || "",
        title: ytData.title,
        description: ytData.description,
        youtube_url: ytData.youtubeUrl,
        youtube_video_id: videoId,
        channel_id: ytData.channelId,
        channel_name: ytData.channelName,
        thumbnail: ytData.thumbnail,
        duration: ytData.duration,
        difficulty: body?.difficulty || ytData.difficulty,
        tags,
        status: "APPROVED",
        is_short: ytData.isShort,
        view_count: 0,
        like_count: 0,
        sentence_count: ytData.sentences.length,
        created_at: nowIso,
        updated_at: nowIso
      })
      .select("*")
      .single();

    if (insertErr) {
      sendJson(req, res, 400, { status: "error", message: insertErr.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const sentenceRows = ytData.sentences.map((s) => ({
      id: makeHexId(`${lessonId}_${s.order_index}`),
      lesson_id: lessonId,
      order_index: s.order_index,
      text: s.text,
      start_ms: s.start_ms,
      end_ms: s.end_ms,
      ipa: s.ipa || "",
      translations: s.translations || {},
      words: s.words || []
    }));

    if (sentenceRows.length) {
      await resolved.userClient.from("community_lesson_sentences").insert(sentenceRows);
    }

    const profileMap = new Map([[resolved.profile.id, resolved.profile]]);
    const formatted = formatCommunityLessonRow(inserted, profileMap, resolved.profile.id);
    sendJson(
      req,
      res,
      201,
      {
        status: "success",
        message: "Lesson created",
        data: {
          ...formatted,
          lesson_id: inserted.id
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/community-lessons" && method === "GET") {
    const catalog = await loadCatalog(ctx);
    const resolved = await resolveSession(req);
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 24)));
    const search = (url.searchParams.get("search") || url.searchParams.get("q") || "").trim();
    const difficulty = (url.searchParams.get("difficulty") || url.searchParams.get("level") || "").toUpperCase();
    const tag = (url.searchParams.get("tag") || "").trim().toLowerCase();
    const channelId = (url.searchParams.get("channel_id") || "").trim();
    const sortBy = url.searchParams.get("sort") || url.searchParams.get("sort_by") || "newest";

    const [dbLessons, statsMap, commentCounts] = await Promise.all([
      fetchApprovedCommunityLessons(100, resolved?.profile?.id || null),
      fetchLessonStatsMap(),
      fetchLessonCommentCountsMap()
    ]);
    const seen = new Set(dbLessons.map((l) => l._id));
    const staticMerged = catalog.staticCommunity
      .filter((l) => !seen.has(l._id))
      .map((l) => applyStatsToStaticLesson(l, statsMap, commentCounts));
    let merged = [...dbLessons, ...staticMerged];

    merged = merged.filter((l) => {
      if (!matchesSearch(l, search)) return false;
      if (difficulty && difficulty !== "ALL" && String(l.difficulty || "").toUpperCase() !== difficulty) return false;
      if (tag && !(l.tags || []).some((t) => slugifyText(t) === slugifyText(tag) || String(t).toLowerCase().includes(tag))) return false;
      if (channelId && l.channel_id !== channelId) return false;
      return true;
    });
    merged = sortLessonsList(merged, sortBy);

    const total = merged.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit;
    const items = merged.slice(start, start + limit);

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          data: items,
          total,
          page,
          limit,
          totalPages
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  const transcriptMatch = /^\/api\/community-lessons\/([^/]+)\/transcript$/.exec(pathname);
  if (transcriptMatch && method === "GET") {
    const lessonId = decodeURIComponent(transcriptMatch[1]);
    const afterOrder = Math.max(0, Number(url.searchParams.get("after_order") || 0));
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 40)));

    const supa = await findSupabaseLessonByIdOrSlug(lessonId);
    if (supa) {
      const allRows = await getSupabaseSentences(supa.id);
      const filtered = allRows.filter((r) => Number(r.order_index) > afterOrder);
      const slice = filtered.slice(0, limit);
      const sentences = slice.map((r) => ({
        _id: r.id,
        order: r.order_index,
        text: r.text,
        start_ms: Number(r.start_ms || 0),
        end_ms: Number(r.end_ms || 3000),
        translations: r.translations || {},
        words: Array.isArray(r.words) && r.words.length ? r.words : buildWordsFromSentence(r.text, r.start_ms, r.end_ms)
      }));
      const encrypted = await encryptTranscriptPayload({
        status: "success",
        message: "OK",
        data: {
          sentences,
          has_more: filtered.length > slice.length
        }
      });
      sendJson(req, res, 200, { encrypted: true, data: encrypted });
      return true;
    }

    const catalog = await loadCatalog(ctx);
    const cat =
      catalog.staticShorts.find((l) => l._id === lessonId || l.slug === lessonId) ||
      catalog.staticCommunity.find((l) => l._id === lessonId || l.slug === lessonId);

    if (cat) {
      const baked = lessonTranscripts[cat.slug] || lessonTranscripts[slugifyText(cat.slug)];
      if (baked && Array.isArray(baked.sentences) && baked.sentences.length > 0) {
        const bakedAll = baked.sentences.map((s, idx) => ({
          order_index: idx + 1,
          text: s.text,
          start_ms: Number(s.start_ms || 0),
          end_ms: Number(s.end_ms || 3000),
          translations: {},
          words: buildWordsFromSentence(s.text, Number(s.start_ms || 0), Number(s.end_ms || 3000))
        }));
        const filtered = bakedAll.filter((s) => s.order_index > afterOrder);
        const slice = filtered.slice(0, limit);
        const encrypted = await encryptTranscriptPayload({
          status: "success",
          message: "OK",
          data: {
            sentences: slice.map((s) => ({
              _id: makeHexId(`${lessonId}_${s.order_index}`),
              order: s.order_index,
              text: s.text,
              start_ms: s.start_ms,
              end_ms: s.end_ms,
              translations: s.translations,
              words: s.words
            })),
            has_more: filtered.length > slice.length
          }
        });
        sendJson(req, res, 200, { encrypted: true, data: encrypted });
        return true;
      }
    }

    if (!cat) {
      sendJson(req, res, 404, { status: "error", message: "Lesson not found", data: null });
      return true;
    }

    const yt = await fetchYoutubeLessonData(cat.url, { title: cat.title, duration: cat.duration });
    const allSentences = yt?.sentences || buildFallbackSentences(cat.title, 60);
    const filtered = allSentences.filter((s) => s.order_index > afterOrder);
    const slice = filtered.slice(0, limit);
    const encrypted = await encryptTranscriptPayload({
      status: "success",
      message: "OK",
      data: {
        sentences: slice.map((s) => ({
          _id: makeHexId(`${lessonId}_${s.order_index}`),
          order: s.order_index,
          text: s.text,
          start_ms: s.start_ms,
          end_ms: s.end_ms,
          translations: s.translations || {},
          words: s.words
        })),
        has_more: filtered.length > slice.length
      }
    });
    sendJson(req, res, 200, { encrypted: true, data: encrypted });
    return true;
  }

  const viewMatch = /^\/api\/community-lessons\/([^/]+)\/view$/.exec(pathname);
  if (viewMatch && (method === "GET" || method === "POST")) {
    const lessonId = decodeURIComponent(viewMatch[1]);
    const supa = await findSupabaseLessonByIdOrSlug(lessonId);
    if (supa) {
      let viewCount = Number(supa.view_count || 0);
      if (method === "POST") {
        try {
          const anon = createAnonClient();
          const { data: rpcVal } = await anon.rpc("increment_community_lesson_view", { p_lesson_id: supa.id });
          if (Number.isFinite(Number(rpcVal))) viewCount = Number(rpcVal);
        } catch {}
      }
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: { view_count: viewCount, total_view_count: viewCount }
      });
      return true;
    }
    const catalog = await loadCatalog(ctx);
    const cat =
      catalog.staticShorts.find((l) => l._id === lessonId || l.slug === lessonId) ||
      catalog.staticCommunity.find((l) => l._id === lessonId || l.slug === lessonId);
    const statKey = String(cat?.slug || cat?._id || lessonId);
    let views = 0;
    if (method === "POST") {
      views = await recordLessonView(statKey);
    } else {
      const statsMap = await fetchLessonStatsMap();
      views = statsMap.get(statKey) || 0;
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: { view_count: views, total_view_count: views } });
    return true;
  }

  const submitOrRetryMatch = /^\/api\/community-lessons\/([^/]+)\/(submit|retry)$/.exec(pathname);
  if (submitOrRetryMatch && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const lessonId = decodeURIComponent(submitOrRetryMatch[1]);
    const { data: updated, error } = await resolved.userClient
      .from("community_lessons")
      .update({ status: "APPROVED", updated_at: new Date().toISOString() })
      .eq("id", lessonId)
      .eq("user_id", resolved.profile.id)
      .select("*")
      .maybeSingle();
    if (error || !updated) {
      sendJson(req, res, 404, { status: "error", message: "Lesson not found", data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: updated }, cookieHeaders(resolved));
    return true;
  }

  const sentenceDeleteMatch = /^\/api\/community-lessons\/([^/]+)\/sentences\/([^/]+)$/.exec(pathname);
  if (sentenceDeleteMatch && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const lessonId = decodeURIComponent(sentenceDeleteMatch[1]);
    const sentenceId = decodeURIComponent(sentenceDeleteMatch[2]);
    await resolved.userClient
      .from("community_lesson_sentences")
      .delete()
      .eq("id", sentenceId)
      .eq("lesson_id", lessonId);
    const { count } = await resolved.userClient
      .from("community_lesson_sentences")
      .select("id", { count: "exact", head: true })
      .eq("lesson_id", lessonId);
    await resolved.userClient
      .from("community_lessons")
      .update({ sentence_count: Number(count || 0), updated_at: new Date().toISOString() })
      .eq("id", lessonId)
      .eq("user_id", resolved.profile.id);
    sendJson(req, res, 200, { status: "success", message: "Deleted", data: null }, cookieHeaders(resolved));
    return true;
  }

  const sentenceAddMatch = /^\/api\/community-lessons\/([^/]+)\/sentences$/.exec(pathname);
  if (sentenceAddMatch && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const lessonId = decodeURIComponent(sentenceAddMatch[1]);
    const body = await parseJsonBody(req);
    const text = String(body?.text || "").trim();
    if (!text) {
      sendJson(req, res, 400, { status: "error", message: "text is required", data: null }, cookieHeaders(resolved));
      return true;
    }
    const existing = await getSupabaseSentences(lessonId, resolved.userClient);
    const nextOrder = existing.length ? Math.max(...existing.map((s) => Number(s.order_index || 0))) + 1 : 1;
    const startMs = Number(body?.start_ms ?? (nextOrder - 1) * 3000);
    const endMs = Number(body?.end_ms ?? startMs + 3000);
    const { data: inserted, error } = await resolved.userClient
      .from("community_lesson_sentences")
      .insert({
        id: makeHexId(`${lessonId}_${Date.now()}`),
        lesson_id: lessonId,
        order_index: nextOrder,
        text,
        start_ms: startMs,
        end_ms: endMs,
        ipa: String(body?.ipa || ""),
        translations: body?.translations || {},
        words: buildWordsFromSentence(text, startMs, endMs)
      })
      .select("*")
      .single();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    await resolved.userClient
      .from("community_lessons")
      .update({ sentence_count: existing.length + 1, updated_at: new Date().toISOString() })
      .eq("id", lessonId)
      .eq("user_id", resolved.profile.id);
    sendJson(req, res, 201, { status: "success", message: "Added", data: inserted }, cookieHeaders(resolved));
    return true;
  }

  const detailMatch = /^\/api\/community-lessons\/([^/]+)$/.exec(pathname);
  if (detailMatch) {
    const lessonId = decodeURIComponent(detailMatch[1]);
    if (method === "GET") {
      const resolved = await resolveSession(req);
      const supa = await findSupabaseLessonByIdOrSlug(lessonId, resolved?.userClient || null);
      if (supa) {
        const client = resolved?.userClient || createAnonClient();
        const [profileMap, sentences] = await Promise.all([
          fetchProfilesMap(client, [supa.user_id]),
          getSupabaseSentences(supa.id, client)
        ]);
        const formatted = formatCommunityLessonRow(supa, profileMap, resolved?.profile?.id || null);
        sendJson(
          req,
          res,
          200,
          {
            status: "success",
            message: "OK",
            data: {
              ...formatted,
              sentences: sentences.map((r) => ({
                _id: r.id,
                order: r.order_index,
                text: r.text,
                start_ms: r.start_ms,
                end_ms: r.end_ms,
                ipa: r.ipa,
                translations: r.translations
              }))
            }
          },
          cookieHeaders(resolved)
        );
        return true;
      }
      const catalog = await loadCatalog(ctx);
      const cat =
        catalog.staticCommunity.find((l) => l._id === lessonId || l.slug === lessonId) ||
        catalog.staticShorts.find((l) => l._id === lessonId || l.slug === lessonId);
      if (!cat) {
        sendJson(req, res, 404, { status: "error", message: "Lesson not found", data: null });
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "OK", data: cat });
      return true;
    }

    if (method === "PUT") {
      const resolved = await requireAuth(req, res);
      if (!resolved) return true;
      const body = await parseJsonBody(req);
      const patch = { updated_at: new Date().toISOString() };
      if (typeof body?.title === "string" && body.title.trim()) patch.title = body.title.trim();
      if (typeof body?.description === "string") patch.description = body.description;
      if (typeof body?.difficulty === "string") patch.difficulty = body.difficulty;
      if (Array.isArray(body?.tags)) patch.tags = body.tags;
      const { data: updated, error } = await resolved.userClient
        .from("community_lessons")
        .update(patch)
        .eq("id", lessonId)
        .eq("user_id", resolved.profile.id)
        .select("*")
        .maybeSingle();
      if (error || !updated) {
        sendJson(req, res, 404, { status: "error", message: "Lesson not found", data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "Updated", data: updated }, cookieHeaders(resolved));
      return true;
    }

    if (method === "DELETE") {
      const resolved = await requireAuth(req, res);
      if (!resolved) return true;
      await resolved.userClient
        .from("community_lessons")
        .delete()
        .eq("id", lessonId)
        .eq("user_id", resolved.profile.id);
      sendJson(req, res, 200, { status: "success", message: "Deleted", data: null }, cookieHeaders(resolved));
      return true;
    }
  }

  const repliesMatch = /^\/api\/(lessons|stories|grammar)\/comments\/replies\/([^/]+)$/.exec(pathname);
  if (repliesMatch && method === "GET") {
    const parentId = decodeURIComponent(repliesMatch[2]);
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 10)));
    const anon = createAnonClient();
    const { data: rows } = await anon
      .from("lesson_comments")
      .select("*")
      .eq("parent_id", parentId)
      .order("created_at", { ascending: true });

    const all = rows || [];
    const profileMap = await fetchProfilesMap(anon, all.map((r) => r.user_id));
    const start = (page - 1) * limit;
    const sliced = all.slice(start, start + limit).map((r) => ({
      _id: r.id,
      content: r.content,
      parent_id: r.parent_id,
      createdAt: r.created_at,
      created_at: r.created_at,
      user: formatAuthorObject(profileMap.get(r.user_id))
    }));
    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        comments: sliced,
        total: all.length,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(all.length / limit))
      }
    });
    return true;
  }

  const deleteCommentMatch = /^\/api\/(lessons|stories|grammar)\/comments\/([^/]+)$/.exec(pathname);
  if (deleteCommentMatch && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const commentId = decodeURIComponent(deleteCommentMatch[2]);
    await resolved.userClient
      .from("lesson_comments")
      .delete()
      .eq("id", commentId)
      .eq("user_id", resolved.profile.id);
    sendJson(req, res, 200, { status: "success", message: "Deleted", data: null }, cookieHeaders(resolved));
    return true;
  }

  const commentsMatch = /^\/api\/(lessons|stories|grammar)\/([^/]+)\/comments$/.exec(pathname);
  if (commentsMatch) {
    const resourceType = commentsMatch[1] === "stories" ? "story" : commentsMatch[1] === "grammar" ? "grammar" : "lesson";
    const resourceId = decodeURIComponent(commentsMatch[2]);

    if (method === "GET") {
      const page = Math.max(1, Number(url.searchParams.get("page") || 1));
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 10)));
      const anon = createAnonClient();
      const { data: rows } = await anon
        .from("lesson_comments")
        .select("*")
        .eq("resource_type", resourceType)
        .eq("resource_id", resourceId)
        .is("parent_id", null)
        .order("created_at", { ascending: false });

      const all = rows || [];
      const profileMap = await fetchProfilesMap(anon, all.map((r) => r.user_id));
      const start = (page - 1) * limit;
      const sliced = all.slice(start, start + limit).map((r) => ({
        _id: r.id,
        content: r.content,
        parent_id: null,
        replyCount: 0,
        createdAt: r.created_at,
        created_at: r.created_at,
        user: formatAuthorObject(profileMap.get(r.user_id))
      }));
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: {
          comments: sliced,
          total: all.length,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(all.length / limit))
        }
      });
      return true;
    }

    if (method === "POST") {
      const resolved = await requireAuth(req, res);
      if (!resolved) return true;
      const body = await parseJsonBody(req);
      const content = String(body?.content || "").trim();
      if (!content) {
        sendJson(req, res, 400, { status: "error", message: "content is required", data: null }, cookieHeaders(resolved));
        return true;
      }
      const parentId = body?.parent_id ? String(body.parent_id) : null;
      const commentId = makeHexId(`${resourceId}_${Date.now()}`);
      const { data: inserted, error } = await resolved.userClient
        .from("lesson_comments")
        .insert({
          id: commentId,
          resource_type: resourceType,
          resource_id: resourceId,
          parent_id: parentId,
          user_id: resolved.profile.id,
          content
        })
        .select("*")
        .single();
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      if (parentId && pushNotification) {
        const { data: parentRow } = await resolved.userClient
          .from("lesson_comments")
          .select("user_id")
          .eq("id", parentId)
          .maybeSingle();
        if (parentRow?.user_id && String(parentRow.user_id) !== String(resolved.profile.id)) {
          const sender = {
            uid: String(resolved.profile.id),
            displayName: resolved.profile.display_name || resolved.profile.username || "LinguaHub Learner",
            photoURL: resolved.profile.photo_url || "/assets/images/favicon/logo.png",
            selected_avatar_frame: resolved.profile.selected_avatar_frame || null,
            level: Number(resolved.profile.level || 1),
            premium: resolved.profile.premium || { status: "inactive", is_lifetime: false, expires_at: null }
          };
          const notifType =
            resourceType === "story"
              ? "STORY_COMMENT_REPLY"
              : resourceType === "grammar"
                ? "GRAMMAR_COMMENT_REPLY"
                : "LESSON_COMMENT_REPLY";
          const notifPayload = {
            latest_sender: sender,
            senders: [sender],
            comment_id: inserted.id,
            data: { total_count: 1, comment_id: inserted.id }
          };
          if (resourceType === "story") {
            notifPayload.story_id = resourceId;
            notifPayload.story_slug = resourceId;
          } else if (resourceType === "grammar") {
            notifPayload.grammar_id = resourceId;
          } else {
            notifPayload.lesson_id = resourceId;
            notifPayload.lesson_slug = resourceId;
          }
          await pushNotification(resolved.userClient, parentRow.user_id, notifType, notifPayload);
        }
      }
      sendJson(
        req,
        res,
        201,
        {
          status: "success",
          message: "Created",
          data: {
            _id: inserted.id,
            content: inserted.content,
            parent_id: inserted.parent_id,
            createdAt: inserted.created_at,
            created_at: inserted.created_at,
            user: formatAuthorObject(resolved.profile, resolved.profile.email)
          }
        },
        cookieHeaders(resolved)
      );
      return true;
    }
  }

  const dictWordMatch = /^\/api\/dictionary\/word\/([^/]+)$/.exec(pathname);
  if (dictWordMatch && method === "GET") {
    const word = decodeURIComponent(dictWordMatch[1]);
    const entry = await lookupDictionaryWord(word);
    if (!entry) {
      sendJson(req, res, 404, { status: "error", message: "Word not found", data: null });
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: { dictionary: entry } });
    return true;
  }

  if (pathname === "/api/dictionary/search" && method === "GET") {
    const word = (url.searchParams.get("word") || url.searchParams.get("q") || "").trim();
    const entry = await lookupDictionaryWord(word);
    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        words: entry ? [entry] : [],
        dictionary: entry
      }
    });
    return true;
  }

  return false;
}
