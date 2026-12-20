import { DurableObject } from "cloudflare:workers";
import apiFixturesData from "./public/api/_fixtures.json" with { type: "json" };
import { contentTypeFor, isTextContentType } from "./lib/mime.mjs";
import { rewriteBody } from "./lib/rewrite.mjs";
import { resolveApiFixture } from "./lib/api-fixtures.mjs";
import { handleAuthAndUserApi } from "./lib/auth-backend.mjs";
import {
  buildDynamicDictationLessonData,
  buildDynamicTopicData,
  hydrateCatalogPageProps,
  recordLessonView,
  resolveCommunityLessonRedirectSlug
} from "./lib/listening-backend.mjs";
import { buildDynamicVocabularyDeckData } from "./lib/vocabulary-backend.mjs";
import { buildDynamicCommunityPostData } from "./lib/community-backend.mjs";
import { createVocabBattleEngine, getVocabBattleEngine } from "./lib/vocab-battle-engine.mjs";

const MUTABLE_CACHE = "no-cache";
const BUILD_ID = "5yvq-OgoPecVqxR6LR8-B";

const BLOCKED_BILLING_PAGE_RE = /^\/(?:[a-z]{2}\/)?(?:pricing|checkout|activation|affiliate)(?:\/|$)/i;
const BLOCKED_BILLING_DATA_RE = /^\/_next\/data\/[^/]+\/(?:[a-z]{2}\/)?(?:pricing|checkout|activation|affiliate)\.json$/i;
const BLOCKED_FEATURE_PAGE_RE = /^\/(?:(?:[a-z]{2}|zh-CN|zh-TW)\/)?(?:practice-english-speaking|exams|podcast)(?:\/|$)/i;
const BLOCKED_FEATURE_DATA_RE = /^\/_next\/data\/[^/]+\/(?:(?:[a-z]{2}|zh-CN|zh-TW)\/)?(?:practice-english-speaking|exams|podcast)(?:\.json|\/|$)/i;
const SHADOWING_DATA_RE = /^\/_next\/data\/[^/]+\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?lessons\/shadowing\/([^/]+)\.json$/i;
const SHADOWING_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?lessons\/shadowing\/([^/]+)\/?$/i;
const DICTATION_DATA_RE = /^\/_next\/data\/([^/]+)\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?lessons\/dictation\/([^/]+)\.json$/i;
const DICTATION_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?lessons\/dictation\/([^/]+)\/?$/i;
const TOPIC_DATA_RE = /^\/_next\/data\/([^/]+)\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?topics\/([^/]+)\.json$/i;
const TOPIC_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?topics\/([^/]+)\/?$/i;
const VOCAB_DATA_RE = /^\/_next\/data\/([^/]+)\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?vocabulary\/([^/]+)\.json$/i;
const VOCAB_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?vocabulary\/([^/]+)\/?$/i;
const MY_VOCAB_DATA_RE = /^\/_next\/data\/([^/]+)\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?my-vocabulary\/([^/]+)\.json$/i;
const MY_VOCAB_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?my-vocabulary\/([^/]+)\/?$/i;
const RESERVED_VOCAB_SLUGS = new Set([
  "cards",
  "review",
  "published",
  "bridge-builder",
  "bubble-pop",
  "fruit-toss",
  "quiz-meteor",
  "sky-runner",
  "spelling-bee",
  "typing-game",
  "word-guess",
  "word-match",
  "word-rain"
]);
const COMMUNITY_LESSON_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?community-lessons\/([^/]+)(?:\/(edit))?\/?$/i;
const COMMUNITY_LESSON_EDIT_DATA_RE = /^\/_next\/data\/[^/]+\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?community-lessons\/([^/]+)\/edit\.json$/i;
const COMMUNITY_POST_DATA_RE = /^\/_next\/data\/[^/]+\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?community\/([^/]+)\.json$/i;
const COMMUNITY_POST_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?community\/([^/]+)\/?$/i;
const PROFILE_SUB_DATA_RE = /^\/_next\/data\/[^/]+\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?profile\/([^/]+)\.json$/i;
const PROFILE_SUB_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?profile\/([^/]+)\/?$/i;
const DICTIONARY_DATA_RE = /^\/_next\/data\/[^/]+\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?dictionary\/([^/]+)\.json$/i;
const DICTIONARY_PAGE_RE = /^\/(?:([a-z]{2}|zh-CN|zh-TW)\/)?dictionary\/([^/]+)\/?$/i;
const HYDRATE_LISTING_DATA_RE = /^\/_next\/data\/[^/]+\/(?:(?:[a-z]{2}|zh-CN|zh-TW)\/)?(?:topics|dictation|shadowing|stories|community-lessons\/tags(?:\/[^/]+)?|community-lessons\/channels\/[^/]+)\.json$/i;
const HYDRATE_LISTING_PAGE_RE = /^\/(?:(?:[a-z]{2}|zh-CN|zh-TW)\/)?(?:topics|dictation|shadowing|stories|community-lessons\/tags(?:\/[^/]+)?|community-lessons\/channels\/[^/]+)\/?$/i;
const FALLBACK_LOCALE_DATA_RE = /^\/_next\/data\/([^/]+)\/(?:ar|de|el|es|id|ja|ko|ms|pt|ru|th|tr|uk|zh-CN|zh-TW)\/(.+)$/i;
const FALLBACK_LOCALE_PAGE_RE = /^\/(?:ar|de|el|es|id|ja|ko|ms|pt|ru|th|tr|uk|zh-CN|zh-TW)(?:\/(.*))?$/i;
const BLOCKED_BILLING_API_PREFIXES = [
  "/api/prices",
  "/api/promo/active",
  "/api/affiliate",
  "/api/orders",
  "/api/payment",
  "/api/activation"
];

const apiManifest = new Map();
for (const [key, value] of Object.entries(apiFixturesData)) {
  if (typeof value === "string") {
    apiManifest.set(key, { relFile: value, status: 200 });
  } else if (value && typeof value === "object" && typeof value.file === "string") {
    apiManifest.set(key, { relFile: value.file, status: Number(value.status ?? 200) });
  }
}

function syncEnv(env) {
  if (!env) return;
  if (typeof env.SUPABASE_URL === "string" && env.SUPABASE_URL.trim()) {
    process.env.SUPABASE_URL = env.SUPABASE_URL.trim();
  }
  if (typeof env.SUPABASE_PUBLISHABLE_KEY === "string" && env.SUPABASE_PUBLISHABLE_KEY.trim()) {
    process.env.SUPABASE_PUBLISHABLE_KEY = env.SUPABASE_PUBLISHABLE_KEY.trim();
  }
  if (typeof env.SITE_URL === "string" && env.SITE_URL.trim()) {
    process.env.SITE_URL = env.SITE_URL.trim();
  }
}

function safeCleanPath(rawPath) {
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("..")) return null;
  return normalized;
}

function createAssetReader(env, origin) {
  async function fetchAsset(relPath, method = "GET") {
    const clean = safeCleanPath(relPath);
    if (!clean) return new Response(null, { status: 404 });
    const targetUrl = new URL(`/${clean}`, origin);
    return env.ASSETS.fetch(new Request(targetUrl.toString(), { method }));
  }

  return {
    buildId: BUILD_ID,
    fetchAsset,
    async readPublicText(relPath) {
      const res = await fetchAsset(relPath, "GET");
      if (!res.ok) return null;
      return res.text();
    },
    async existsPublic(relPath) {
      let res = await fetchAsset(relPath, "HEAD");
      if (res.status === 405) {
        res = await fetchAsset(relPath, "GET");
      }
      return res.ok;
    }
  };
}

async function resolveStaticAsset(env, origin, pathname, method = "GET") {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }
  const clean = decoded.replace(/^\/+/, "");
  const candidates = [];
  if (clean === "") {
    candidates.push("index.html");
  } else if (decoded.endsWith("/")) {
    candidates.push(`${clean}index.html`);
  } else {
    candidates.push(clean);
    candidates.push(`${clean}/index.html`);
    const lastSeg = clean.split("/").pop() || "";
    if (!lastSeg.includes(".")) {
      candidates.push(`${clean}.html`);
    }
  }

  for (const candidate of candidates) {
    const safe = safeCleanPath(candidate);
    if (!safe) continue;
    const targetUrl = new URL(`/${safe}`, origin);
    const res = await env.ASSETS.fetch(new Request(targetUrl.toString(), { method: method === "HEAD" ? "HEAD" : "GET" }));
    if (res.ok) {
      return { response: res, assetPath: safe };
    }
  }
  return null;
}

function isPrefetchRequest(request) {
  const purpose = String(request.headers.get("purpose") || "").toLowerCase();
  const secPurpose = String(request.headers.get("sec-purpose") || "").toLowerCase();
  const mwPrefetch = String(request.headers.get("x-middleware-prefetch") || "");
  return purpose.includes("prefetch") || secPurpose.includes("prefetch") || mwPrefetch === "1";
}

function scheduleLessonView(request, execCtx, slug) {
  if (request.method !== "GET" || isPrefetchRequest(request) || !slug) return;
  const task = recordLessonView(slug).catch(() => {});
  if (execCtx && typeof execCtx.waitUntil === "function") {
    execCtx.waitUntil(task);
  }
}

async function sendHydratedStaticResponse(request, assetResponse, assetPath, pathname) {
  const contentType = contentTypeFor(assetPath) || assetResponse.headers.get("content-type") || "application/octet-stream";
  const raw = await assetResponse.text();
  let output = raw;
  if (HYDRATE_LISTING_DATA_RE.test(pathname)) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.pageProps) {
        await hydrateCatalogPageProps(pathname, parsed.pageProps);
        output = JSON.stringify(parsed);
      }
    } catch {}
  } else if (HYDRATE_LISTING_PAGE_RE.test(pathname)) {
    const match = /(<script id="__NEXT_DATA__" type="application\/json"[^>]*>)([\s\S]*?)(<\/script>)/.exec(raw);
    if (match) {
      try {
        const nextData = JSON.parse(match[2]);
        if (nextData?.props?.pageProps) {
          await hydrateCatalogPageProps(pathname, nextData.props.pageProps);
          output = raw.replace(match[0], `${match[1]}${JSON.stringify(nextData)}${match[3]}`);
        }
      } catch {}
    }
  }
  const rewritten = rewriteBody(output);
  const bodyBytes = new TextEncoder().encode(rewritten);
  const headers = new Headers();
  headers.set("content-type", contentType);
  headers.set("cache-control", MUTABLE_CACHE);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-private-network", "true");
  headers.set("content-length", String(bodyBytes.byteLength));
  return new Response(request.method === "HEAD" ? null : bodyBytes, { status: 200, headers });
}

async function sendAssetResponse(request, assetResponse, assetPath, { status = 200, rewrite = true } = {}) {
  const contentType = contentTypeFor(assetPath) || assetResponse.headers.get("content-type") || "application/octet-stream";
  const text = isTextContentType(contentType);
  const headers = new Headers();
  headers.set("content-type", contentType);
  headers.set("cache-control", MUTABLE_CACHE);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-private-network", "true");

  if (text && rewrite) {
    const raw = await assetResponse.text();
    const rewritten = rewriteBody(raw);
    const bodyBytes = new TextEncoder().encode(rewritten);
    headers.set("content-length", String(bodyBytes.byteLength));
    return new Response(request.method === "HEAD" ? null : bodyBytes, { status, headers });
  }

  const len = assetResponse.headers.get("content-length");
  if (len) headers.set("content-length", len);
  return new Response(request.method === "HEAD" ? null : assetResponse.body, { status, headers });
}

async function invokeNodeHandler(request, url, assetReader) {
  const reqHeaders = {};
  for (const [k, v] of request.headers.entries()) {
    reqHeaders[k.toLowerCase()] = v;
  }

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const rawBody = hasBody ? Buffer.from(await request.arrayBuffer()) : Buffer.alloc(0);

  const req = {
    method: request.method,
    headers: reqHeaders,
    async *[Symbol.asyncIterator]() {
      if (rawBody.length > 0) {
        yield rawBody;
      }
    }
  };

  let resStatus = 200;
  const resHeaders = new Headers();
  let resBody = null;

  const res = {
    writeHead(status, headersObj = {}) {
      resStatus = status;
      for (const [k, v] of Object.entries(headersObj)) {
        if (Array.isArray(v)) {
          for (const item of v) {
            resHeaders.append(k, String(item));
          }
        } else if (v !== undefined && v !== null) {
          resHeaders.set(k, String(v));
        }
      }
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        resBody = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      }
    }
  };

  const handled = await handleAuthAndUserApi(req, res, url, "", "", assetReader);
  if (!handled) return null;

  return new Response(request.method === "HEAD" ? null : resBody, {
    status: resStatus,
    headers: resHeaders
  });
}

async function findLessonDataJsonAsset(assetReader, buildId, locale, slug) {
  const localesToTry = Array.from(new Set([locale, "vi", "en"].filter(Boolean)));
  for (const loc of localesToTry) {
    const rel = `_next/data/${buildId}/${loc}/lessons/dictation/${slug}.json`;
    const res = await assetReader.fetchAsset(rel, "GET");
    if (res.ok) {
      return { response: res, assetPath: rel };
    }
  }
  return null;
}

async function sendDynamicDictationPage(request, assetReader, locale, slug) {
  const dataAsset = await findLessonDataJsonAsset(assetReader, BUILD_ID, locale, slug);
  let lessonData = null;
  if (dataAsset) {
    lessonData = JSON.parse(await dataAsset.response.text());
  } else {
    lessonData = await buildDynamicDictationLessonData(slug, locale || "vi", { assetReader });
  }
  if (!lessonData) return null;
  const templateRes = await assetReader.fetchAsset("vi/lessons/dictation/movie-short-clip.html", "GET");
  if (!templateRes.ok) return null;

  const templateHtml = await templateRes.text();
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return null;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.props = { ...(nextData.props || {}), pageProps: lessonData.pageProps || {} };
  nextData.query = { lessonSlug: slug };
  nextData.locale = locale || "vi";

  const injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  const rewritten = rewriteBody(injected);
  const bodyBytes = new TextEncoder().encode(rewritten);
  return new Response(request.method === "HEAD" ? null : bodyBytes, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(bodyBytes.byteLength),
      "cache-control": MUTABLE_CACHE
    }
  });
}

async function sendDynamicShadowingPage(request, assetReader, locale, slug) {
  const dataAsset = await findLessonDataJsonAsset(assetReader, BUILD_ID, locale, slug);
  let lessonData = null;
  if (dataAsset) {
    lessonData = JSON.parse(await dataAsset.response.text());
  } else {
    lessonData = await buildDynamicDictationLessonData(slug, locale || "vi", { assetReader });
  }
  if (!lessonData) return null;
  const templateRes = await assetReader.fetchAsset("vi/lessons/dictation/movie-short-clip.html", "GET");
  if (!templateRes.ok) return null;

  const templateHtml = await templateRes.text();
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return null;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.page = "/lessons/shadowing/[lessonSlug]";
  nextData.props = { ...(nextData.props || {}), pageProps: lessonData.pageProps || {} };
  nextData.query = { lessonSlug: slug };
  nextData.locale = locale || "vi";

  let injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  const shadowScripts =
    '<script src="/_next/static/chunks/2260-8606587551610c04.js" defer=""></script>' +
    '<script src="/_next/static/chunks/pages/lessons/shadowing/%5BlessonSlug%5D-6145dffb9c1279a2.js" defer=""></script>';
  injected = injected.replace(
    /<script src="\/_next\/static\/chunks\/pages\/lessons\/dictation\/(?:%5B|\[)lessonSlug(?:%5D|\])-95806c9eee963a67\.js(?:\?v=[^"]*)?" defer=""><\/script>/,
    shadowScripts
  );
  const rewritten = rewriteBody(injected);
  const bodyBytes = new TextEncoder().encode(rewritten);
  return new Response(request.method === "HEAD" ? null : bodyBytes, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(bodyBytes.byteLength),
      "cache-control": MUTABLE_CACHE
    }
  });
}

async function sendDynamicTopicPage(request, assetReader, locale, slug) {
  const topicData = await buildDynamicTopicData(slug, locale || "vi", { assetReader });
  if (!topicData) return null;
  const templateRes = await assetReader.fetchAsset("vi/topics/movie-short-clip.html", "GET");
  if (!templateRes.ok) return null;

  const templateHtml = await templateRes.text();
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return null;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.props = { ...(nextData.props || {}), pageProps: topicData.pageProps || {} };
  nextData.query = { slug };
  nextData.locale = locale || "vi";

  const injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  const rewritten = rewriteBody(injected);
  const bodyBytes = new TextEncoder().encode(rewritten);
  return new Response(request.method === "HEAD" ? null : bodyBytes, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(bodyBytes.byteLength),
      "cache-control": MUTABLE_CACHE
    }
  });
}

async function buildMyVocabDataPayload(assetReader, locale) {
  const localesToTry = Array.from(new Set([locale, "vi", "en"].filter(Boolean)));
  for (const loc of localesToTry) {
    const raw = await assetReader.readPublicText(`_next/data/${BUILD_ID}/${loc}/my-vocabulary.json`);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        return { pageProps: { ...(parsed?.pageProps || {}) }, __N_SSP: true };
      } catch {
      }
    }
  }
  return { pageProps: {}, __N_SSP: true };
}

async function sendDynamicVocabularyPage(request, assetReader, locale, slug) {
  const vocabData = await buildDynamicVocabularyDeckData(slug, locale || "vi", request, { assetReader });
  if (!vocabData) return null;
  const templateRes = await assetReader.fetchAsset("vi/vocabulary/common-1000.html", "GET");
  if (!templateRes.ok) return null;

  const templateHtml = await templateRes.text();
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return null;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.props = { ...(nextData.props || {}), pageProps: vocabData.pageProps || {} };
  nextData.query = { slug };
  nextData.locale = locale || "vi";

  const injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  const rewritten = rewriteBody(injected);
  const bodyBytes = new TextEncoder().encode(rewritten);
  return new Response(request.method === "HEAD" ? null : bodyBytes, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(bodyBytes.byteLength),
      "cache-control": MUTABLE_CACHE
    }
  });
}

async function sendDynamicMyVocabularyDetailPage(request, assetReader, locale, id) {
  const loc = locale === "en" ? "en" : "vi";
  let templateRes = await assetReader.fetchAsset(`${loc}/my-vocabulary.html`, "GET");
  if (!templateRes.ok && loc !== "vi") {
    templateRes = await assetReader.fetchAsset("vi/my-vocabulary.html", "GET");
  }
  if (!templateRes.ok) return null;

  const templateHtml = await templateRes.text();
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json"[^>]*>)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return null;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.page = "/my-vocabulary/[id]";
  nextData.query = { id };
  nextData.locale = locale || "vi";

  let injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  const detailScripts =
    '<script src="/_next/static/chunks/470-d5d834a042ca0541.js" defer=""></script>' +
    '<script src="/_next/static/chunks/8433-a492ea69acf4e208.js" defer=""></script>' +
    '<script src="/_next/static/chunks/2189-4fe1fa23085f5ad2.js" defer=""></script>' +
    '<script src="/_next/static/chunks/6974-0a132f4da287f64b.js" defer=""></script>' +
    '<script src="/_next/static/chunks/pages/my-vocabulary/%5Bid%5D-bc73a0cad0f9790a.js" defer=""></script>';
  injected = injected.replace(
    /<script src="\/_next\/static\/chunks\/pages\/my-vocabulary-8b194174d7f50f96\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
    detailScripts
  );

  const rewritten = rewriteBody(injected);
  const bodyBytes = new TextEncoder().encode(rewritten);
  return new Response(request.method === "HEAD" ? null : bodyBytes, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(bodyBytes.byteLength),
      "cache-control": MUTABLE_CACHE
    }
  });
}

async function loadLocalePageDataPayload(assetReader, locale, routeKey) {
  const localesToTry = Array.from(new Set([locale, "vi", "en"].filter(Boolean)));
  for (const loc of localesToTry) {
    const raw = await assetReader.readPublicText(`_next/data/${BUILD_ID}/${loc}/${routeKey}.json`);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        return { pageProps: { ...(parsed?.pageProps || {}) }, __N_SSP: true };
      } catch {
      }
    }
  }
  return { pageProps: {}, __N_SSP: true };
}

async function sendInjectedTemplatePage(request, assetReader, { templateRel, pageName, query, locale, pageProps, scriptRegex, replacementScript }) {
  let templateRes = await assetReader.fetchAsset(templateRel, "GET");
  if (!templateRes.ok && templateRel.startsWith("en/")) {
    templateRes = await assetReader.fetchAsset(templateRel.replace(/^en\//, "vi/"), "GET");
  }
  if (!templateRes.ok) return null;

  const templateHtml = await templateRes.text();
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json"[^>]*>)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return null;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.page = pageName;
  nextData.query = query;
  nextData.locale = locale || "vi";
  if (pageProps) {
    nextData.props = { ...(nextData.props || {}), pageProps };
  }

  let injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  injected = injected.replace(scriptRegex, replacementScript);

  const rewritten = rewriteBody(injected);
  const bodyBytes = new TextEncoder().encode(rewritten);
  return new Response(request.method === "HEAD" ? null : bodyBytes, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(bodyBytes.byteLength),
      "cache-control": MUTABLE_CACHE
    }
  });
}

function attachWebSocketToEngine(request, engine) {
  const pair = new WebSocketPair();
  const clientWs = pair[0];
  const serverWs = pair[1];
  serverWs.accept();
  let closed = false;
  const messageListeners = [];
  const closeListeners = [];
  const notifyClose = (code = 1000, reason = "") => {
    if (closed) return;
    closed = true;
    for (const fn of closeListeners) {
      try {
        fn(code, reason);
      } catch {
      }
    }
  };
  serverWs.addEventListener("message", (event) => {
    const text = typeof event.data === "string"
      ? event.data
      : new TextDecoder().decode(event.data);
    for (const fn of messageListeners) {
      try {
        fn(text);
      } catch {
      }
    }
  });
  serverWs.addEventListener("close", (event) => {
    notifyClose(event.code || 1000, event.reason || "");
  });
  serverWs.addEventListener("error", () => {
    notifyClose(1006, "WebSocket error");
  });
  const wsAdapter = {
    get readyState() {
      return closed ? 3 : 1;
    },
    send(text) {
      if (closed) return;
      try {
        serverWs.send(String(text));
      } catch {
      }
    },
    close(code = 1000, reason = "") {
      if (closed) return;
      try {
        serverWs.close(code, reason);
      } catch {
      }
      notifyClose(code, reason);
    },
    onMessage(fn) {
      if (typeof fn === "function") messageListeners.push(fn);
    },
    onClose(fn) {
      if (typeof fn === "function") closeListeners.push(fn);
    }
  };
  engine.attachSocket(wsAdapter, {
    cookieHeader: request.headers.get("cookie") || ""
  });
  return new Response(null, { status: 101, webSocket: clientWs });
}

export class VocabBattleRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.engine = createVocabBattleEngine();
  }

  async fetch(request) {
    syncEnv(this.env);
    if (String(request.headers.get("upgrade") || "").toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    return attachWebSocketToEngine(request, this.engine);
  }
}

async function handleApi(request, url, assetReader) {
  const method = request.method ?? "GET";
  if (BLOCKED_BILLING_API_PREFIXES.some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix + "/"))) {
    const body = JSON.stringify({ data: [] });
    return new Response(method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": MUTABLE_CACHE,
        "access-control-allow-origin": "*"
      }
    });
  }

  const nodeRes = await invokeNodeHandler(request, url, assetReader);
  if (nodeRes) return nodeRes;

  const manifestEntry = resolveApiFixture(apiManifest, method, url.pathname, url.search);
  let targetRel = null;
  let targetStatus = 200;

  if (manifestEntry) {
    targetRel = `api/${manifestEntry.relFile}`;
    targetStatus = manifestEntry.status;
  } else {
    const relative = decodeURIComponent(url.pathname.replace(/^\/api\/?/, "")).replace(/\/+$/, "");
    if (relative) {
      for (const candidate of [`api/${relative}.json`, `api/${relative}/index.json`]) {
        if (await assetReader.existsPublic(candidate)) {
          targetRel = candidate;
          break;
        }
      }
    }
  }

  if (!targetRel) {
    return new Response(JSON.stringify({ error: "endpoint not captured" }), {
      status: 404,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*"
      }
    });
  }

  const raw = await assetReader.readPublicText(targetRel);
  if (raw === null) {
    return new Response(JSON.stringify({ error: "endpoint not captured" }), {
      status: 404,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*"
      }
    });
  }

  const rewritten = rewriteBody(raw);
  const bytes = new TextEncoder().encode(rewritten);
  return new Response(method === "HEAD" ? null : bytes, {
    status: targetStatus,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(bytes.byteLength),
      "cache-control": MUTABLE_CACHE,
      "access-control-allow-origin": "*"
    }
  });
}

export default {
  async fetch(request, env, execCtx) {
    try {
      syncEnv(env);
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": request.headers.get("origin") || "*",
            "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD",
            "access-control-allow-headers": request.headers.get("access-control-request-headers") || "Content-Type, Authorization, X-User-Timezone",
            "access-control-allow-private-network": "true",
            "access-control-allow-credentials": "true"
          }
        });
      }

      const url = new URL(request.url);
      if (
        url.pathname.startsWith("/socket.io/") &&
        String(request.headers.get("upgrade") || "").toLowerCase() === "websocket"
      ) {
        if (env?.VOCAB_BATTLE) {
          const stub = env.VOCAB_BATTLE.getByName("global-lobby");
          return stub.fetch(request);
        }
        return attachWebSocketToEngine(request, getVocabBattleEngine());
      }
      const assetReader = createAssetReader(env, url.origin);

      if (BLOCKED_BILLING_DATA_RE.test(url.pathname) || BLOCKED_FEATURE_DATA_RE.test(url.pathname)) {
        return new Response(JSON.stringify({ pageProps: { __N_REDIRECT: "/", __N_REDIRECT_STATUS: 307 }, __N_SSP: true }), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": MUTABLE_CACHE
          }
        });
      }
      if (BLOCKED_BILLING_PAGE_RE.test(url.pathname) || BLOCKED_FEATURE_PAGE_RE.test(url.pathname)) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: "/",
            "cache-control": MUTABLE_CACHE
          }
        });
      }

      const shadowingDataMatch = SHADOWING_DATA_RE.exec(url.pathname);
      if (shadowingDataMatch) {
        const loc = shadowingDataMatch[1] || "vi";
        const slug = decodeURIComponent(shadowingDataMatch[2]);
        scheduleLessonView(request, execCtx, slug);
        const fallback = await findLessonDataJsonAsset(assetReader, BUILD_ID, loc, slug);
        if (fallback) {
          return sendAssetResponse(request, fallback.response, fallback.assetPath);
        }
        const dynamicData = await buildDynamicDictationLessonData(slug, loc, { assetReader });
        if (dynamicData) {
          const bodyBytes = new TextEncoder().encode(JSON.stringify(dynamicData));
          return new Response(request.method === "HEAD" ? null : bodyBytes, {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "content-length": String(bodyBytes.byteLength),
              "cache-control": MUTABLE_CACHE
            }
          });
        }
      }

      const shadowingPageMatch = SHADOWING_PAGE_RE.exec(url.pathname);
      if (shadowingPageMatch) {
        const slug = decodeURIComponent(shadowingPageMatch[2]);
        scheduleLessonView(request, execCtx, slug);
        const dynamicShadow = await sendDynamicShadowingPage(request, assetReader, shadowingPageMatch[1] || "vi", slug);
        if (dynamicShadow) return dynamicShadow;
      }

      const dictationDataMatch = DICTATION_DATA_RE.exec(url.pathname);
      if (dictationDataMatch) {
        const slug = decodeURIComponent(dictationDataMatch[3]);
        scheduleLessonView(request, execCtx, slug);
        const exact = await resolveStaticAsset(env, url.origin, url.pathname, request.method);
        if (exact) {
          return sendAssetResponse(request, exact.response, exact.assetPath);
        }
        const fallback = await findLessonDataJsonAsset(assetReader, dictationDataMatch[1], dictationDataMatch[2], slug);
        if (fallback) {
          return sendAssetResponse(request, fallback.response, fallback.assetPath);
        }
        const dynamicData = await buildDynamicDictationLessonData(slug, dictationDataMatch[2] || "vi", { assetReader });
        if (dynamicData) {
          const bodyBytes = new TextEncoder().encode(JSON.stringify(dynamicData));
          return new Response(request.method === "HEAD" ? null : bodyBytes, {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "content-length": String(bodyBytes.byteLength),
              "cache-control": MUTABLE_CACHE
            }
          });
        }
      }

      const topicDataMatch = TOPIC_DATA_RE.exec(url.pathname);
      if (topicDataMatch) {
        const exact = await resolveStaticAsset(env, url.origin, url.pathname, request.method);
        if (exact) {
          return sendAssetResponse(request, exact.response, exact.assetPath);
        }
        const slug = decodeURIComponent(topicDataMatch[3]);
        const dynamicTopic = await buildDynamicTopicData(slug, topicDataMatch[2] || "vi", { assetReader });
        if (dynamicTopic) {
          const bodyBytes = new TextEncoder().encode(JSON.stringify(dynamicTopic));
          return new Response(request.method === "HEAD" ? null : bodyBytes, {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "content-length": String(bodyBytes.byteLength),
              "cache-control": MUTABLE_CACHE
            }
          });
        }
      }

      const vocabDataMatch = VOCAB_DATA_RE.exec(url.pathname);
      if (vocabDataMatch) {
        const slug = decodeURIComponent(vocabDataMatch[3]);
        if (!RESERVED_VOCAB_SLUGS.has(slug.toLowerCase())) {
          const exact = await resolveStaticAsset(env, url.origin, url.pathname, request.method);
          if (exact) {
            return sendAssetResponse(request, exact.response, exact.assetPath);
          }
          const dynamicVocab = await buildDynamicVocabularyDeckData(slug, vocabDataMatch[2] || "vi", request, { assetReader });
          if (dynamicVocab) {
            const bodyBytes = new TextEncoder().encode(JSON.stringify(dynamicVocab));
            return new Response(request.method === "HEAD" ? null : bodyBytes, {
              status: 200,
              headers: {
                "content-type": "application/json; charset=utf-8",
                "content-length": String(bodyBytes.byteLength),
                "cache-control": MUTABLE_CACHE
              }
            });
          }
        }
      }

      const myVocabDataMatch = MY_VOCAB_DATA_RE.exec(url.pathname);
      if (myVocabDataMatch) {
        const data = await buildMyVocabDataPayload(assetReader, myVocabDataMatch[2] || "vi");
        const bodyBytes = new TextEncoder().encode(JSON.stringify(data));
        return new Response(request.method === "HEAD" ? null : bodyBytes, {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-length": String(bodyBytes.byteLength),
            "cache-control": MUTABLE_CACHE
          }
        });
      }

      const communityPostDataMatch = COMMUNITY_POST_DATA_RE.exec(url.pathname);
      if (communityPostDataMatch) {
        const data = await buildDynamicCommunityPostData(decodeURIComponent(communityPostDataMatch[2]), communityPostDataMatch[1] || "vi", { assetReader });
        const bodyBytes = new TextEncoder().encode(JSON.stringify(data));
        return new Response(request.method === "HEAD" ? null : bodyBytes, {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-length": String(bodyBytes.byteLength),
            "cache-control": MUTABLE_CACHE
          }
        });
      }

      const profileSubDataMatch = PROFILE_SUB_DATA_RE.exec(url.pathname);
      if (profileSubDataMatch) {
        const data = await loadLocalePageDataPayload(assetReader, profileSubDataMatch[1] || "vi", "profile");
        const bodyBytes = new TextEncoder().encode(JSON.stringify(data));
        return new Response(request.method === "HEAD" ? null : bodyBytes, {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-length": String(bodyBytes.byteLength),
            "cache-control": MUTABLE_CACHE
          }
        });
      }

      const commEditDataMatch = COMMUNITY_LESSON_EDIT_DATA_RE.exec(url.pathname);
      if (commEditDataMatch) {
        const data = await loadLocalePageDataPayload(assetReader, commEditDataMatch[1] || "vi", "community-lessons");
        const bodyBytes = new TextEncoder().encode(JSON.stringify(data));
        return new Response(request.method === "HEAD" ? null : bodyBytes, {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-length": String(bodyBytes.byteLength),
            "cache-control": MUTABLE_CACHE
          }
        });
      }

      const dictDataMatch = DICTIONARY_DATA_RE.exec(url.pathname);
      if (dictDataMatch) {
        const word = decodeURIComponent(dictDataMatch[2]);
        const base = await loadLocalePageDataPayload(assetReader, dictDataMatch[1] || "vi", "dashboard");
        base.pageProps = { ...(base.pageProps || {}), word };
        const bodyBytes = new TextEncoder().encode(JSON.stringify(base));
        return new Response(request.method === "HEAD" ? null : bodyBytes, {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-length": String(bodyBytes.byteLength),
            "cache-control": MUTABLE_CACHE
          }
        });
      }

      if (url.pathname === "/cdn-cgi/rum") {
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/_next/image") {
        const source = url.searchParams.get("url");
        if (!source) {
          return new Response(JSON.stringify({ error: "missing url" }), {
            status: 400,
            headers: { "content-type": "application/json" }
          });
        }
        const target = await resolveStaticAsset(env, url.origin, source.startsWith("/") ? source : `/${source}`, request.method);
        if (!target) {
          return new Response(JSON.stringify({ error: "not mirrored", source }), {
            status: 404,
            headers: { "content-type": "application/json" }
          });
        }
        return sendAssetResponse(request, target.response, target.assetPath, { rewrite: false });
      }
      if (url.pathname.startsWith("/api/")) {
        return handleApi(request, url, assetReader);
      }

      const staticMatch = await resolveStaticAsset(env, url.origin, url.pathname, request.method);
      if (staticMatch) {
        const staticDictMatch = DICTATION_PAGE_RE.exec(url.pathname);
        if (staticDictMatch) {
          scheduleLessonView(request, execCtx, decodeURIComponent(staticDictMatch[2]));
        }
        if (request.method === "GET" && (HYDRATE_LISTING_DATA_RE.test(url.pathname) || HYDRATE_LISTING_PAGE_RE.test(url.pathname))) {
          return sendHydratedStaticResponse(request, staticMatch.response, staticMatch.assetPath, url.pathname);
        }
        return sendAssetResponse(request, staticMatch.response, staticMatch.assetPath);
      }

      const fallbackLocaleDataMatch = FALLBACK_LOCALE_DATA_RE.exec(url.pathname);
      if (fallbackLocaleDataMatch) {
        const buildId = fallbackLocaleDataMatch[1];
        const rest = fallbackLocaleDataMatch[2];
        const fallbackData =
          (await resolveStaticAsset(env, url.origin, `/_next/data/${buildId}/en/${rest}`, request.method)) ||
          (await resolveStaticAsset(env, url.origin, `/_next/data/${buildId}/vi/${rest}`, request.method));
        if (fallbackData) {
          if (request.method === "GET" && HYDRATE_LISTING_DATA_RE.test(url.pathname)) {
            return sendHydratedStaticResponse(request, fallbackData.response, fallbackData.assetPath, url.pathname);
          }
          return sendAssetResponse(request, fallbackData.response, fallbackData.assetPath);
        }
      }

      const fallbackLocalePageMatch = FALLBACK_LOCALE_PAGE_RE.exec(url.pathname);
      if (fallbackLocalePageMatch) {
        const rest = fallbackLocalePageMatch[1] || "";
        const tail = rest ? `/${rest}` : "/";
        const fallbackPage =
          (await resolveStaticAsset(env, url.origin, tail, request.method)) ||
          (await resolveStaticAsset(env, url.origin, rest ? `/vi/${rest}` : "/vi", request.method));
        if (fallbackPage) {
          if (request.method === "GET" && HYDRATE_LISTING_PAGE_RE.test(url.pathname)) {
            return sendHydratedStaticResponse(request, fallbackPage.response, fallbackPage.assetPath, url.pathname);
          }
          return sendAssetResponse(request, fallbackPage.response, fallbackPage.assetPath);
        }
      }

      const dictationPageMatch = DICTATION_PAGE_RE.exec(url.pathname);
      if (dictationPageMatch) {
        const slug = decodeURIComponent(dictationPageMatch[2]);
        scheduleLessonView(request, execCtx, slug);
        const dynamicPage = await sendDynamicDictationPage(request, assetReader, dictationPageMatch[1] || "vi", slug);
        if (dynamicPage) return dynamicPage;
      }

      const topicPageMatch = TOPIC_PAGE_RE.exec(url.pathname);
      if (topicPageMatch) {
        const dynamicTopicPage = await sendDynamicTopicPage(request, assetReader, topicPageMatch[1] || "vi", decodeURIComponent(topicPageMatch[2]));
        if (dynamicTopicPage) return dynamicTopicPage;
      }

      const vocabPageMatch = VOCAB_PAGE_RE.exec(url.pathname);
      if (vocabPageMatch) {
        const slug = decodeURIComponent(vocabPageMatch[2]);
        if (!RESERVED_VOCAB_SLUGS.has(slug.toLowerCase())) {
          const dynamicVocabPage = await sendDynamicVocabularyPage(request, assetReader, vocabPageMatch[1] || "vi", slug);
          if (dynamicVocabPage) return dynamicVocabPage;
        }
      }

      const myVocabPageMatch = MY_VOCAB_PAGE_RE.exec(url.pathname);
      if (myVocabPageMatch) {
        const dynamicMyVocabPage = await sendDynamicMyVocabularyDetailPage(request, assetReader, myVocabPageMatch[1] || "vi", decodeURIComponent(myVocabPageMatch[2]));
        if (dynamicMyVocabPage) return dynamicMyVocabPage;
      }

      const commLessonMatch = COMMUNITY_LESSON_PAGE_RE.exec(url.pathname);
      if (commLessonMatch && !["channels", "tags"].includes(commLessonMatch[2].toLowerCase())) {
        const loc = commLessonMatch[1] || "vi";
        if (commLessonMatch[3]) {
          const lessonId = decodeURIComponent(commLessonMatch[2]);
          const dynamicEdit = await sendInjectedTemplatePage(request, assetReader, {
            templateRel: `${loc === "en" ? "en" : "vi"}/community-lessons.html`,
            pageName: "/community-lessons/[id]/edit",
            query: { id: lessonId },
            locale: loc,
            scriptRegex: /<script src="\/_next\/static\/chunks\/pages\/community-lessons-b5d3a760e4eaf9f7\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
            replacementScript:
              '<script src="/_next/static/chunks/3425-30308441a00eafc5.js" defer=""></script>' +
              '<script src="/_next/static/chunks/pages/community-lessons/%5Bid%5D/edit-c421edf03967351f.js" defer=""></script>'
          });
          if (dynamicEdit) return dynamicEdit;
        } else {
          const targetSlug = await resolveCommunityLessonRedirectSlug(decodeURIComponent(commLessonMatch[2]), { assetReader });
          if (targetSlug) {
            return new Response(null, {
              status: 302,
              headers: {
                Location: `/${loc}/lessons/dictation/${targetSlug}`,
                "cache-control": MUTABLE_CACHE
              }
            });
          }
        }
      }

      const commPostMatch = COMMUNITY_POST_PAGE_RE.exec(url.pathname);
      if (commPostMatch) {
        const loc = commPostMatch[1] || "vi";
        const postId = decodeURIComponent(commPostMatch[2]);
        const data = await buildDynamicCommunityPostData(postId, loc, { assetReader });
        const dynamicPost = await sendInjectedTemplatePage(request, assetReader, {
          templateRel: `${loc === "en" ? "en" : "vi"}/community.html`,
          pageName: "/community/[postId]",
          query: { postId },
          locale: loc,
          pageProps: data.pageProps,
          scriptRegex: /<script src="\/_next\/static\/chunks\/pages\/community-8dbbfaf0fe11f4d4\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
          replacementScript: '<script src="/_next/static/chunks/pages/community/%5BpostId%5D-c1a74b918b372a1c.js" defer=""></script>'
        });
        if (dynamicPost) return dynamicPost;
      }

      const dictPageMatch = DICTIONARY_PAGE_RE.exec(url.pathname);
      if (dictPageMatch) {
        const loc = dictPageMatch[1] || "vi";
        const word = decodeURIComponent(dictPageMatch[2]);
        const base = await loadLocalePageDataPayload(assetReader, loc, "dashboard");
        const dynamicDict = await sendInjectedTemplatePage(request, assetReader, {
          templateRel: `${loc === "en" ? "en" : "vi"}/dashboard.html`,
          pageName: "/dictionary/[word]",
          query: { word },
          locale: loc,
          pageProps: { ...(base.pageProps || {}), word },
          scriptRegex: /<script src="\/_next\/static\/chunks\/pages\/dashboard-2e4aff35c224b098\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
          replacementScript: '<script src="/_next/static/chunks/pages/dictionary/%5Bword%5D-22d06399bb25b21b.js" defer=""></script>'
        });
        if (dynamicDict) return dynamicDict;
      }

      const profileSubMatch = PROFILE_SUB_PAGE_RE.exec(url.pathname);
      if (profileSubMatch) {
        const loc = profileSubMatch[1] || "vi";
        const id = decodeURIComponent(profileSubMatch[2]);
        const dynamicProfile = await sendInjectedTemplatePage(request, assetReader, {
          templateRel: `${loc === "en" ? "en" : "vi"}/profile.html`,
          pageName: "/profile/[id]",
          query: { id },
          locale: loc,
          scriptRegex: /<script src="\/_next\/static\/chunks\/pages\/profile-2b88f9b3b3fc29df\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
          replacementScript: '<script src="/_next/static/chunks/pages/profile/%5Bid%5D-9a0d6898358096ed.js" defer=""></script>'
        });
        if (dynamicProfile) return dynamicProfile;
      }

      const notFound = await assetReader.fetchAsset("404.html", request.method === "HEAD" ? "HEAD" : "GET");
      if (notFound.ok) {
        return sendAssetResponse(request, notFound, "404.html", { status: 404 });
      }
      return new Response("404", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: String(err?.message ?? err) }), {
        status: 500,
        headers: { "content-type": "application/json; charset=utf-8" }
      });
    }
  }
};
