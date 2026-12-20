import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { contentTypeFor, isTextContentType } from "./lib/mime.mjs";
import { rewriteBody } from "./lib/rewrite.mjs";
import { loadApiManifest, resolveApiFallbackPath, resolveApiFixture } from "./lib/api-fixtures.mjs";
import { handleAuthAndUserApi } from "./lib/auth-backend.mjs";
import { loadEnv } from "./lib/supabase.mjs";
import {
  buildDynamicDictationLessonData,
  buildDynamicTopicData,
  hydrateCatalogPageProps,
  recordLessonView,
  resolveCommunityLessonRedirectSlug
} from "./lib/listening-backend.mjs";
import { buildDynamicVocabularyDeckData } from "./lib/vocabulary-backend.mjs";
import { buildDynamicCommunityPostData } from "./lib/community-backend.mjs";
import { upgradeNodeWebSocket } from "./lib/node-ws.mjs";
import { getVocabBattleEngine } from "./lib/vocab-battle-engine.mjs";

const ROOT = process.cwd();
loadEnv(ROOT);
const PUBLIC = path.join(ROOT, "public");
const API_DIR = path.join(PUBLIC, "api");
const DATA_DIR = path.join(ROOT, "data");
const portArg = process.argv.find((arg) => arg.startsWith("--port="));
const PORT = Number(portArg ? portArg.split("=")[1] : process.env.PORT ?? 4173);

const apiManifest = loadApiManifest(API_DIR);
const MUTABLE_CACHE = "no-cache";

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function safeJoin(base, relative) {
  const target = path.resolve(base, relative);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

function resolveStatic(pathname) {
  const decoded = decodeURIComponent(pathname);
  const clean = decoded.replace(/^\/+/, "");
  const candidates = [];
  if (clean === "") {
    candidates.push(safeJoin(PUBLIC, "index.html"));
  } else if (decoded.endsWith("/")) {
    candidates.push(safeJoin(PUBLIC, path.join(clean, "index.html")));
  } else {
    candidates.push(safeJoin(PUBLIC, clean));
    candidates.push(safeJoin(PUBLIC, path.join(clean, "index.html")));
    if (!path.posix.extname(clean)) candidates.push(safeJoin(PUBLIC, clean + ".html"));
  }
  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return candidate;
  }
  return null;
}

function cachePolicy() {
  return MUTABLE_CACHE;
}

function isPrefetchRequest(req) {
  const purpose = String(req.headers?.purpose || "").toLowerCase();
  const secPurpose = String(req.headers?.["sec-purpose"] || "").toLowerCase();
  const mwPrefetch = String(req.headers?.["x-middleware-prefetch"] || "");
  return purpose.includes("prefetch") || secPurpose.includes("prefetch") || mwPrefetch === "1";
}

function scheduleLessonView(req, slug) {
  if ((req.method ?? "GET") !== "GET" || isPrefetchRequest(req) || !slug) return;
  recordLessonView(slug).catch(() => {});
}

async function sendHydratedStaticFile(req, res, filePath, pathname) {
  const contentType = contentTypeFor(filePath);
  const raw = await fsp.readFile(filePath, "utf8");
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
  const payload = Buffer.from(rewriteBody(output), "utf8");
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": payload.length,
    "cache-control": cachePolicy(filePath),
    "access-control-allow-origin": "*",
    "access-control-allow-private-network": "true"
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(payload);
}

async function sendFile(req, res, filePath, { status = 200, rewrite = true } = {}) {
  const contentType = contentTypeFor(filePath);
  const text = isTextContentType(contentType);
  let payload;
  if (text) {
    const raw = await fsp.readFile(filePath, "utf8");
    payload = Buffer.from(rewrite ? rewriteBody(raw) : raw, "utf8");
  } else {
    payload = await fsp.readFile(filePath);
  }
  res.writeHead(status, {
    "content-type": contentType,
    "content-length": payload.length,
    "cache-control": cachePolicy(filePath),
    "access-control-allow-origin": "*",
    "access-control-allow-private-network": "true"
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(payload);
}

async function handleNextImage(req, res, url) {
  const source = url.searchParams.get("url");
  if (!source) {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "missing url" }));
    return;
  }
  const target = resolveStatic(source.startsWith("/") ? source : `/${source}`);
  if (!target) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not mirrored", source }));
    return;
  }
  await sendFile(req, res, target, { rewrite: false });
}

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
const BLOCKED_BILLING_API_PREFIXES = [
  "/api/prices",
  "/api/promo/active",
  "/api/affiliate",
  "/api/orders",
  "/api/payment",
  "/api/activation"
];

function findLessonDataJson(buildId, locale, slug) {
  const localesToTry = Array.from(new Set([locale, "vi", "en"].filter(Boolean)));
  for (const loc of localesToTry) {
    const candidate = safeJoin(PUBLIC, path.join("_next", "data", buildId, loc, "lessons", "dictation", `${slug}.json`));
    if (candidate && isFile(candidate)) return candidate;
  }
  return null;
}

async function sendDynamicDictationPage(req, res, locale, slug) {
  const buildId = "5yvq-OgoPecVqxR6LR8-B";
  const dataFile = findLessonDataJson(buildId, locale, slug);
  let lessonData = null;
  if (dataFile) {
    lessonData = JSON.parse(await fsp.readFile(dataFile, "utf8"));
  } else {
    lessonData = await buildDynamicDictationLessonData(slug, locale || "vi", { publicDir: PUBLIC });
  }
  if (!lessonData) return false;
  const templateFile = safeJoin(PUBLIC, path.join("vi", "lessons", "dictation", "movie-short-clip.html"));
  if (!templateFile || !isFile(templateFile)) return false;

  const templateHtml = await fsp.readFile(templateFile, "utf8");
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return false;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.props = { ...(nextData.props || {}), pageProps: lessonData.pageProps || {} };
  nextData.query = { lessonSlug: slug };
  nextData.locale = locale || "vi";

  const injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  const payload = Buffer.from(rewriteBody(injected), "utf8");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": payload.length,
    "cache-control": MUTABLE_CACHE
  });
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  res.end(payload);
  return true;
}

async function sendDynamicShadowingPage(req, res, locale, slug) {
  const buildId = "5yvq-OgoPecVqxR6LR8-B";
  const dataFile = findLessonDataJson(buildId, locale, slug);
  let lessonData = null;
  if (dataFile) {
    lessonData = JSON.parse(await fsp.readFile(dataFile, "utf8"));
  } else {
    lessonData = await buildDynamicDictationLessonData(slug, locale || "vi", { publicDir: PUBLIC });
  }
  if (!lessonData) return false;
  const templateFile = safeJoin(PUBLIC, path.join("vi", "lessons", "dictation", "movie-short-clip.html"));
  if (!templateFile || !isFile(templateFile)) return false;

  const templateHtml = await fsp.readFile(templateFile, "utf8");
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return false;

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
  const payload = Buffer.from(rewriteBody(injected), "utf8");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": String(payload.length),
    "cache-control": MUTABLE_CACHE
  });
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  res.end(payload);
  return true;
}

async function sendDynamicTopicPage(req, res, locale, slug) {
  const topicData = await buildDynamicTopicData(slug, locale || "vi", { publicDir: PUBLIC });
  if (!topicData) return false;
  const templateFile = safeJoin(PUBLIC, path.join("vi", "topics", "movie-short-clip.html"));
  if (!templateFile || !isFile(templateFile)) return false;

  const templateHtml = await fsp.readFile(templateFile, "utf8");
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return false;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.props = { ...(nextData.props || {}), pageProps: topicData.pageProps || {} };
  nextData.query = { slug };
  nextData.locale = locale || "vi";

  const injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  const payload = Buffer.from(rewriteBody(injected), "utf8");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": payload.length,
    "cache-control": MUTABLE_CACHE
  });
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  res.end(payload);
  return true;
}

async function buildMyVocabDataPayload(locale) {
  const buildId = "5yvq-OgoPecVqxR6LR8-B";
  const localesToTry = Array.from(new Set([locale, "vi", "en"].filter(Boolean)));
  for (const loc of localesToTry) {
    const candidate = safeJoin(PUBLIC, path.join("_next", "data", buildId, loc, "my-vocabulary.json"));
    if (candidate && isFile(candidate)) {
      try {
        const parsed = JSON.parse(await fsp.readFile(candidate, "utf8"));
        return { pageProps: { ...(parsed?.pageProps || {}) }, __N_SSP: true };
      } catch {
      }
    }
  }
  return { pageProps: {}, __N_SSP: true };
}

async function sendDynamicVocabularyPage(req, res, locale, slug) {
  const vocabData = await buildDynamicVocabularyDeckData(slug, locale || "vi", req, { publicDir: PUBLIC });
  if (!vocabData) return false;
  const templateFile = safeJoin(PUBLIC, path.join("vi", "vocabulary", "common-1000.html"));
  if (!templateFile || !isFile(templateFile)) return false;

  const templateHtml = await fsp.readFile(templateFile, "utf8");
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json">)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return false;

  const nextData = JSON.parse(nextDataMatch[2]);
  nextData.props = { ...(nextData.props || {}), pageProps: vocabData.pageProps || {} };
  nextData.query = { slug };
  nextData.locale = locale || "vi";

  const injected = templateHtml.replace(
    nextDataMatch[0],
    `${nextDataMatch[1]}${JSON.stringify(nextData)}${nextDataMatch[3]}`
  );
  const payload = Buffer.from(rewriteBody(injected), "utf8");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": payload.length,
    "cache-control": MUTABLE_CACHE
  });
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  res.end(payload);
  return true;
}

async function sendDynamicMyVocabularyDetailPage(req, res, locale, id) {
  const loc = locale === "en" ? "en" : "vi";
  let templateFile = safeJoin(PUBLIC, path.join(loc, "my-vocabulary.html"));
  if (!templateFile || !isFile(templateFile)) {
    templateFile = safeJoin(PUBLIC, path.join("vi", "my-vocabulary.html"));
  }
  if (!templateFile || !isFile(templateFile)) return false;

  const templateHtml = await fsp.readFile(templateFile, "utf8");
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json"[^>]*>)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return false;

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

  const payload = Buffer.from(rewriteBody(injected), "utf8");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": payload.length,
    "cache-control": MUTABLE_CACHE
  });
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  res.end(payload);
  return true;
}

async function loadLocalePageDataPayload(locale, routeKey) {
  const buildId = "5yvq-OgoPecVqxR6LR8-B";
  const localesToTry = Array.from(new Set([locale, "vi", "en"].filter(Boolean)));
  for (const loc of localesToTry) {
    const candidate = safeJoin(PUBLIC, path.join("_next", "data", buildId, loc, `${routeKey}.json`));
    if (candidate && isFile(candidate)) {
      try {
        const parsed = JSON.parse(await fsp.readFile(candidate, "utf8"));
        return { pageProps: { ...(parsed?.pageProps || {}) }, __N_SSP: true };
      } catch {
      }
    }
  }
  return { pageProps: {}, __N_SSP: true };
}

async function sendInjectedTemplatePage(req, res, { templateRel, pageName, query, locale, pageProps, scriptRegex, replacementScript }) {
  let templateFile = safeJoin(PUBLIC, templateRel);
  if (!templateFile || !isFile(templateFile)) {
    const fallbackRel = templateRel.replace(/^en\//, "vi/");
    templateFile = safeJoin(PUBLIC, fallbackRel);
  }
  if (!templateFile || !isFile(templateFile)) return false;

  const templateHtml = await fsp.readFile(templateFile, "utf8");
  const nextDataMatch = /(<script id="__NEXT_DATA__" type="application\/json"[^>]*>)([\s\S]*?)(<\/script>)/.exec(templateHtml);
  if (!nextDataMatch) return false;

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

  const payload = Buffer.from(rewriteBody(injected), "utf8");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": payload.length,
    "cache-control": MUTABLE_CACHE
  });
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  res.end(payload);
  return true;
}

async function handleApi(req, res, url) {
  const method = req.method ?? "GET";
  if (BLOCKED_BILLING_API_PREFIXES.some((prefix) => url.pathname === prefix || url.pathname.startsWith(prefix + "/"))) {
    const payload = Buffer.from(JSON.stringify({ data: [] }));
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-length": payload.length,
      "cache-control": MUTABLE_CACHE,
      "access-control-allow-origin": "*"
    });
    if (method === "HEAD") {
      res.end();
      return;
    }
    res.end(payload);
    return;
  }
  if (await handleAuthAndUserApi(req, res, url, DATA_DIR, PUBLIC)) {
    return;
  }
  const entry = resolveApiFixture(apiManifest, method, url.pathname, url.search) ?? resolveApiFallbackPath(API_DIR, url.pathname);
  if (!entry) {
    const payload = Buffer.from(JSON.stringify({ error: "endpoint not captured" }));
    res.writeHead(404, {
      "content-type": "application/json; charset=utf-8",
      "content-length": payload.length,
      "access-control-allow-origin": "*"
    });
    res.end(payload);
    return;
  }
  const raw = await fsp.readFile(entry.file, "utf8");
  const payload = Buffer.from(rewriteBody(raw), "utf8");
  res.writeHead(entry.status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": payload.length,
    "cache-control": MUTABLE_CACHE,
    "access-control-allow-origin": "*"
  });
  if (method === "HEAD") {
    res.end();
    return;
  }
  res.end(payload);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": req.headers.origin || "*",
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD",
        "access-control-allow-headers": req.headers["access-control-request-headers"] || "Content-Type, Authorization, X-User-Timezone",
        "access-control-allow-private-network": "true",
        "access-control-allow-credentials": "true"
      });
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);

    if (BLOCKED_BILLING_DATA_RE.test(url.pathname) || BLOCKED_FEATURE_DATA_RE.test(url.pathname)) {
      const payload = Buffer.from(JSON.stringify({ pageProps: { __N_REDIRECT: "/", __N_REDIRECT_STATUS: 307 }, __N_SSP: true }));
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": payload.length,
        "cache-control": MUTABLE_CACHE
      });
      res.end(payload);
      return;
    }
    if (BLOCKED_BILLING_PAGE_RE.test(url.pathname) || BLOCKED_FEATURE_PAGE_RE.test(url.pathname)) {
      res.writeHead(302, { Location: "/", "cache-control": MUTABLE_CACHE });
      res.end();
      return;
    }

    const shadowingDataMatch = SHADOWING_DATA_RE.exec(url.pathname);
    if (shadowingDataMatch) {
      const buildId = "5yvq-OgoPecVqxR6LR8-B";
      const loc = shadowingDataMatch[1] || "vi";
      const slug = decodeURIComponent(shadowingDataMatch[2]);
      scheduleLessonView(req, slug);
      const fallbackData = findLessonDataJson(buildId, loc, slug);
      if (fallbackData) {
        await sendFile(req, res, fallbackData);
        return;
      }
      const dynamicData = await buildDynamicDictationLessonData(slug, loc, { publicDir: PUBLIC });
      if (dynamicData) {
        const payload = Buffer.from(JSON.stringify(dynamicData), "utf8");
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "content-length": payload.length,
          "cache-control": MUTABLE_CACHE
        });
        res.end(payload);
        return;
      }
    }

    const shadowingPageMatch = SHADOWING_PAGE_RE.exec(url.pathname);
    if (shadowingPageMatch) {
      const slug = decodeURIComponent(shadowingPageMatch[2]);
      scheduleLessonView(req, slug);
      const served = await sendDynamicShadowingPage(req, res, shadowingPageMatch[1] || "vi", slug);
      if (served) return;
    }

    const dictationDataMatch = DICTATION_DATA_RE.exec(url.pathname);
    if (dictationDataMatch) {
      const slug = decodeURIComponent(dictationDataMatch[3]);
      scheduleLessonView(req, slug);
      const staticDictData = resolveStatic(url.pathname);
      if (!staticDictData) {
        const fallbackData = findLessonDataJson(dictationDataMatch[1], dictationDataMatch[2], slug);
        if (fallbackData) {
          await sendFile(req, res, fallbackData);
          return;
        }
        const dynamicData = await buildDynamicDictationLessonData(slug, dictationDataMatch[2] || "vi", { publicDir: PUBLIC });
        if (dynamicData) {
          const payload = Buffer.from(JSON.stringify(dynamicData), "utf8");
          res.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "content-length": payload.length,
            "cache-control": MUTABLE_CACHE
          });
          res.end(payload);
          return;
        }
      }
    }

    const topicDataMatch = TOPIC_DATA_RE.exec(url.pathname);
    if (topicDataMatch && !resolveStatic(url.pathname)) {
      const slug = decodeURIComponent(topicDataMatch[3]);
      const dynamicTopic = await buildDynamicTopicData(slug, topicDataMatch[2] || "vi", { publicDir: PUBLIC });
      if (dynamicTopic) {
        const payload = Buffer.from(JSON.stringify(dynamicTopic), "utf8");
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "content-length": payload.length,
          "cache-control": MUTABLE_CACHE
        });
        res.end(payload);
        return;
      }
    }

    const vocabDataMatch = VOCAB_DATA_RE.exec(url.pathname);
    if (vocabDataMatch) {
      const slug = decodeURIComponent(vocabDataMatch[3]);
      if (!RESERVED_VOCAB_SLUGS.has(slug.toLowerCase()) && !resolveStatic(url.pathname)) {
        const dynamicVocab = await buildDynamicVocabularyDeckData(slug, vocabDataMatch[2] || "vi", req, { publicDir: PUBLIC });
        if (dynamicVocab) {
          const payload = Buffer.from(JSON.stringify(dynamicVocab), "utf8");
          res.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "content-length": payload.length,
            "cache-control": MUTABLE_CACHE
          });
          res.end(payload);
          return;
        }
      }
    }

    const myVocabDataMatch = MY_VOCAB_DATA_RE.exec(url.pathname);
    if (myVocabDataMatch) {
      const data = await buildMyVocabDataPayload(myVocabDataMatch[2] || "vi");
      const payload = Buffer.from(JSON.stringify(data), "utf8");
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": payload.length,
        "cache-control": MUTABLE_CACHE
      });
      res.end(payload);
      return;
    }

    const communityPostDataMatch = COMMUNITY_POST_DATA_RE.exec(url.pathname);
    if (communityPostDataMatch) {
      const data = await buildDynamicCommunityPostData(decodeURIComponent(communityPostDataMatch[2]), communityPostDataMatch[1] || "vi", { publicDir: PUBLIC });
      const payload = Buffer.from(JSON.stringify(data), "utf8");
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": payload.length,
        "cache-control": MUTABLE_CACHE
      });
      res.end(payload);
      return;
    }

    const profileSubDataMatch = PROFILE_SUB_DATA_RE.exec(url.pathname);
    if (profileSubDataMatch) {
      const data = await loadLocalePageDataPayload(profileSubDataMatch[1] || "vi", "profile");
      const payload = Buffer.from(JSON.stringify(data), "utf8");
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": payload.length,
        "cache-control": MUTABLE_CACHE
      });
      res.end(payload);
      return;
    }

    const commEditDataMatch = COMMUNITY_LESSON_EDIT_DATA_RE.exec(url.pathname);
    if (commEditDataMatch) {
      const data = await loadLocalePageDataPayload(commEditDataMatch[1] || "vi", "community-lessons");
      const payload = Buffer.from(JSON.stringify(data), "utf8");
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": payload.length,
        "cache-control": MUTABLE_CACHE
      });
      res.end(payload);
      return;
    }

    const dictDataMatch = DICTIONARY_DATA_RE.exec(url.pathname);
    if (dictDataMatch) {
      const word = decodeURIComponent(dictDataMatch[2]);
      const base = await loadLocalePageDataPayload(dictDataMatch[1] || "vi", "dashboard");
      base.pageProps = { ...(base.pageProps || {}), word };
      const payload = Buffer.from(JSON.stringify(base), "utf8");
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": payload.length,
        "cache-control": MUTABLE_CACHE
      });
      res.end(payload);
      return;
    }

    if (url.pathname === "/cdn-cgi/rum") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === "/_next/image") {
      await handleNextImage(req, res, url);
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }

    const filePath = resolveStatic(url.pathname);
    if (filePath) {
      const staticDictMatch = DICTATION_PAGE_RE.exec(url.pathname);
      if (staticDictMatch) {
        scheduleLessonView(req, decodeURIComponent(staticDictMatch[2]));
      }
      if ((req.method ?? "GET") === "GET" && (HYDRATE_LISTING_DATA_RE.test(url.pathname) || HYDRATE_LISTING_PAGE_RE.test(url.pathname))) {
        await sendHydratedStaticFile(req, res, filePath, url.pathname);
        return;
      }
      await sendFile(req, res, filePath);
      return;
    }

    const dictationPageMatch = DICTATION_PAGE_RE.exec(url.pathname);
    if (dictationPageMatch) {
      const slug = decodeURIComponent(dictationPageMatch[2]);
      scheduleLessonView(req, slug);
      const served = await sendDynamicDictationPage(req, res, dictationPageMatch[1] || "vi", slug);
      if (served) return;
    }

    const topicPageMatch = TOPIC_PAGE_RE.exec(url.pathname);
    if (topicPageMatch) {
      const served = await sendDynamicTopicPage(req, res, topicPageMatch[1] || "vi", decodeURIComponent(topicPageMatch[2]));
      if (served) return;
    }

    const vocabPageMatch = VOCAB_PAGE_RE.exec(url.pathname);
    if (vocabPageMatch) {
      const slug = decodeURIComponent(vocabPageMatch[2]);
      if (!RESERVED_VOCAB_SLUGS.has(slug.toLowerCase())) {
        const served = await sendDynamicVocabularyPage(req, res, vocabPageMatch[1] || "vi", slug);
        if (served) return;
      }
    }

    const myVocabPageMatch = MY_VOCAB_PAGE_RE.exec(url.pathname);
    if (myVocabPageMatch) {
      const served = await sendDynamicMyVocabularyDetailPage(req, res, myVocabPageMatch[1] || "vi", decodeURIComponent(myVocabPageMatch[2]));
      if (served) return;
    }

    const commLessonMatch = COMMUNITY_LESSON_PAGE_RE.exec(url.pathname);
    if (commLessonMatch && !["channels", "tags"].includes(commLessonMatch[2].toLowerCase())) {
      const loc = commLessonMatch[1] || "vi";
      if (commLessonMatch[3]) {
        const lessonId = decodeURIComponent(commLessonMatch[2]);
        const served = await sendInjectedTemplatePage(req, res, {
          templateRel: path.join(loc === "en" ? "en" : "vi", "community-lessons.html"),
          pageName: "/community-lessons/[id]/edit",
          query: { id: lessonId },
          locale: loc,
          scriptRegex: /<script src="\/_next\/static\/chunks\/pages\/community-lessons-b5d3a760e4eaf9f7\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
          replacementScript:
            '<script src="/_next/static/chunks/3425-30308441a00eafc5.js" defer=""></script>' +
            '<script src="/_next/static/chunks/pages/community-lessons/%5Bid%5D/edit-c421edf03967351f.js" defer=""></script>'
        });
        if (served) return;
      } else {
        const targetSlug = await resolveCommunityLessonRedirectSlug(decodeURIComponent(commLessonMatch[2]), { publicDir: PUBLIC });
        if (targetSlug) {
          res.writeHead(302, { Location: `/${loc}/lessons/dictation/${targetSlug}`, "cache-control": MUTABLE_CACHE });
          res.end();
          return;
        }
      }
    }

    const commPostMatch = COMMUNITY_POST_PAGE_RE.exec(url.pathname);
    if (commPostMatch) {
      const loc = commPostMatch[1] || "vi";
      const postId = decodeURIComponent(commPostMatch[2]);
      const data = await buildDynamicCommunityPostData(postId, loc, { publicDir: PUBLIC });
      const served = await sendInjectedTemplatePage(req, res, {
        templateRel: path.join(loc === "en" ? "en" : "vi", "community.html"),
        pageName: "/community/[postId]",
        query: { postId },
        locale: loc,
        pageProps: data.pageProps,
        scriptRegex: /<script src="\/_next\/static\/chunks\/pages\/community-8dbbfaf0fe11f4d4\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
        replacementScript: '<script src="/_next/static/chunks/pages/community/%5BpostId%5D-c1a74b918b372a1c.js" defer=""></script>'
      });
      if (served) return;
    }

    const dictPageMatch = DICTIONARY_PAGE_RE.exec(url.pathname);
    if (dictPageMatch) {
      const loc = dictPageMatch[1] || "vi";
      const word = decodeURIComponent(dictPageMatch[2]);
      const base = await loadLocalePageDataPayload(loc, "dashboard");
      const served = await sendInjectedTemplatePage(req, res, {
        templateRel: path.join(loc === "en" ? "en" : "vi", "dashboard.html"),
        pageName: "/dictionary/[word]",
        query: { word },
        locale: loc,
        pageProps: { ...(base.pageProps || {}), word },
        scriptRegex: /<script src="\/_next\/static\/chunks\/pages\/dashboard-2e4aff35c224b098\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
        replacementScript: '<script src="/_next/static/chunks/pages/dictionary/%5Bword%5D-22d06399bb25b21b.js" defer=""></script>'
      });
      if (served) return;
    }

    const profileSubMatch = PROFILE_SUB_PAGE_RE.exec(url.pathname);
    if (profileSubMatch) {
      const loc = profileSubMatch[1] || "vi";
      const id = decodeURIComponent(profileSubMatch[2]);
      const served = await sendInjectedTemplatePage(req, res, {
        templateRel: path.join(loc === "en" ? "en" : "vi", "profile.html"),
        pageName: "/profile/[id]",
        query: { id },
        locale: loc,
        scriptRegex: /<script src="\/_next\/static\/chunks\/pages\/profile-2b88f9b3b3fc29df\.js(?:\?v=[^"]*)?"[^>]*><\/script>/,
        replacementScript: '<script src="/_next/static/chunks/pages/profile/%5Bid%5D-9a0d6898358096ed.js" defer=""></script>'
      });
      if (served) return;
    }

    const notFound = safeJoin(PUBLIC, "404.html");
    if (notFound && isFile(notFound)) {
      await sendFile(req, res, notFound, { status: 404 });
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("404");
  } catch (err) {
    res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: String(err?.message ?? err) }));
  }
});

server.on("upgrade", (req, socket, head) => {
  try {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    if (!url.pathname.startsWith("/socket.io/")) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const wsAdapter = upgradeNodeWebSocket(req, socket, head);
    if (!wsAdapter) return;
    getVocabBattleEngine().attachSocket(wsAdapter, {
      cookieHeader: req.headers.cookie || ""
    });
  } catch {
    socket.destroy();
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`LinguaHub running at http://127.0.0.1:${PORT}`);
});
