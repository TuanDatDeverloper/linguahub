import storiesCatalogData from "./stories-catalog.json" with { type: "json" };
import { createAnonClient } from "./supabase.mjs";
import { applyProfileRewards } from "./dashboard-backend.mjs";

const storiesById = new Map();
const storiesBySlug = new Map();
for (const item of storiesCatalogData) {
  if (item?._id) storiesById.set(String(item._id), item);
  if (item?.slug) storiesBySlug.set(String(item.slug).toLowerCase(), item);
}

function findStory(idOrSlug) {
  const key = String(idOrSlug || "").trim();
  if (!key) return null;
  return storiesById.get(key) || storiesBySlug.get(key.toLowerCase()) || null;
}

function canonicalStoryId(idOrSlug) {
  const story = findStory(idOrSlug);
  return story ? String(story._id) : String(idOrSlug || "").trim();
}

async function fetchStatsAndComments(storyIds) {
  const statsMap = new Map();
  const commentCounts = new Map();
  if (!storyIds.length) return { statsMap, commentCounts };
  const anon = createAnonClient();
  const [statsRes, commentsRes] = await Promise.all([
    anon
      .from("story_stats")
      .select("story_id,view_count,favorite_count")
      .in("story_id", storyIds),
    anon
      .from("lesson_comments")
      .select("resource_id")
      .eq("resource_type", "story")
      .is("parent_id", null)
      .in("resource_id", storyIds)
  ]);

  for (const row of statsRes.data || []) {
    statsMap.set(String(row.story_id), {
      view_count: Math.max(0, Number(row.view_count || 0)),
      favorite_count: Math.max(0, Number(row.favorite_count || 0))
    });
  }
  for (const row of commentsRes.data || []) {
    const k = String(row.resource_id);
    commentCounts.set(k, (commentCounts.get(k) || 0) + 1);
  }
  return { statsMap, commentCounts };
}

async function fetchUserFavoritesSet(resolved, storyIds) {
  const favSet = new Set();
  if (!resolved || !storyIds.length) return favSet;
  const { data } = await resolved.userClient
    .from("story_favorites")
    .select("story_id")
    .eq("user_id", resolved.profile.id)
    .in("story_id", storyIds);
  for (const row of data || []) {
    favSet.add(String(row.story_id));
  }
  return favSet;
}

function mergeStory(story, statsMap, commentCounts, favSet) {
  const id = String(story._id);
  const st = statsMap.get(id);
  const extraViews = st ? st.view_count : 0;
  const extraFavs = st ? st.favorite_count : 0;
  const extraComments = commentCounts.get(id) || 0;
  return {
    ...story,
    is_pro: false,
    total_view_count: Number(story.total_view_count || 0) + extraViews,
    favorite_count: Number(story.favorite_count || 0) + extraFavs,
    comment_count: Number(story.comment_count || 0) + extraComments,
    favorited_by_me: favSet ? favSet.has(id) : false
  };
}

function matchesQuery(story, rawQ) {
  const q = String(rawQ || "").trim().toLowerCase();
  if (!q) return true;
  if (String(story.title || "").toLowerCase().includes(q)) return true;
  if (String(story.slug || "").toLowerCase().includes(q)) return true;
  if (String(story.description || "").toLowerCase().includes(q)) return true;
  if (Array.isArray(story.tags) && story.tags.some((t) => String(t).toLowerCase().includes(q))) return true;
  const loc = story.localized;
  if (loc && typeof loc === "object") {
    for (const val of Object.values(loc)) {
      if (val && typeof val === "object") {
        if (String(val.title || "").toLowerCase().includes(q)) return true;
        if (String(val.description || "").toLowerCase().includes(q)) return true;
      }
    }
  }
  return false;
}

function scoreRelated(target, candidate) {
  let score = 0;
  if (target.collection && candidate.collection === target.collection) score += 3;
  if (target.level && candidate.level === target.level) score += 2;
  if (Array.isArray(target.tags) && Array.isArray(candidate.tags)) {
    const tSet = new Set(target.tags.map((t) => String(t).toLowerCase()));
    for (const tag of candidate.tags) {
      if (tSet.has(String(tag).toLowerCase())) score += 1;
    }
  }
  return score;
}

function formatProgressRow(row) {
  if (!row) return null;
  return {
    story_id: row.story_id,
    last_position_ms: Math.max(0, Number(row.last_position_ms || 0)),
    last_sentence_index: Math.max(0, Number(row.last_sentence_index || 0)),
    completed_at: row.completed_at || null,
    updated_at: row.updated_at || null
  };
}

export async function handleStoriesApi(req, res, url, ctx) {
  const { method, pathname, helpers } = ctx;
  const { sendJson, requireAuth, resolveSession, parseJsonBody, cookieHeaders, getTimezone, rewardHelpers } = helpers;

  if (pathname === "/api/stories" && method === "GET") {
    const level = String(url.searchParams.get("level") || "").trim().toUpperCase();
    const collection = String(url.searchParams.get("collection") || "").trim().toLowerCase();
    const sort = String(url.searchParams.get("sort") || "popular").trim().toLowerCase();
    const q = String(url.searchParams.get("q") || "").trim();
    const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 18) || 18));

    let filtered = storiesCatalogData.slice();
    if (level) {
      filtered = filtered.filter((s) => String(s.level || "").toUpperCase() === level);
    }
    if (collection) {
      filtered = filtered.filter((s) => String(s.collection || "").toLowerCase() === collection);
    }
    if (q) {
      filtered = filtered.filter((s) => matchesQuery(s, q));
    }

    const allIds = filtered.map((s) => String(s._id));
    const resolved = await resolveSession(req);
    const [{ statsMap, commentCounts }, favSet] = await Promise.all([
      fetchStatsAndComments(allIds),
      fetchUserFavoritesSet(resolved, allIds)
    ]);

    const merged = filtered.map((s) => mergeStory(s, statsMap, commentCounts, favSet));
    if (sort === "new") {
      merged.sort((a, b) => {
        const ta = new Date(a.published_at || a.created_at || 0).getTime();
        const tb = new Date(b.published_at || b.created_at || 0).getTime();
        return tb - ta;
      });
    } else {
      merged.sort((a, b) => (b.total_view_count - a.total_view_count) || a.title.localeCompare(b.title));
    }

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
        data: { items, total, page, limit, totalPages }
      },
      resolved ? cookieHeaders(resolved) : {}
    );
    return true;
  }

  if (pathname === "/api/stories/favorites" && method === "GET") {
    const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 100) || 100));
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: { items: [], total: 0, page, limit, totalPages: 0 }
      });
      return true;
    }

    const { data: favRows } = await resolved.userClient
      .from("story_favorites")
      .select("story_id,created_at")
      .eq("user_id", resolved.profile.id)
      .order("created_at", { ascending: false });

    const orderedIds = (favRows || []).map((r) => String(r.story_id)).filter((id) => storiesById.has(id));
    const total = orderedIds.length;
    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
    const start = (page - 1) * limit;
    const pageIds = orderedIds.slice(start, start + limit);
    const { statsMap, commentCounts } = await fetchStatsAndComments(pageIds);
    const favSet = new Set(pageIds);
    const items = pageIds.map((id) => mergeStory(storiesById.get(id), statsMap, commentCounts, favSet));

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: { items, total, page, limit, totalPages }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  const relatedMatch = /^\/api\/stories\/([^/]+)\/related$/.exec(pathname);
  if (relatedMatch && method === "GET") {
    const rawId = decodeURIComponent(relatedMatch[1]);
    const limit = Math.min(24, Math.max(1, Number(url.searchParams.get("limit") || 6) || 6));
    const target = findStory(rawId);
    let candidates = storiesCatalogData.filter((s) => !target || String(s._id) !== String(target._id));
    if (target) {
      candidates = candidates
        .map((s) => ({ story: s, score: scoreRelated(target, s) }))
        .sort((a, b) => (b.score - a.score) || (b.story.total_view_count - a.story.total_view_count))
        .slice(0, limit)
        .map((x) => x.story);
    } else {
      candidates = candidates.slice(0, limit);
    }

    const ids = candidates.map((s) => String(s._id));
    const resolved = await resolveSession(req);
    const [{ statsMap, commentCounts }, favSet] = await Promise.all([
      fetchStatsAndComments(ids),
      fetchUserFavoritesSet(resolved, ids)
    ]);
    const data = candidates.map((s) => mergeStory(s, statsMap, commentCounts, favSet));
    sendJson(req, res, 200, { status: "success", message: "OK", data }, resolved ? cookieHeaders(resolved) : {});
    return true;
  }

  const viewMatch = /^\/api\/stories\/([^/]+)\/view$/.exec(pathname);
  if (viewMatch && (method === "POST" || method === "GET")) {
    const rawId = decodeURIComponent(viewMatch[1]);
    const storyId = canonicalStoryId(rawId);
    if (!storyId || storyId.length > 128) {
      sendJson(req, res, 400, { status: "error", message: "Invalid story id", data: null });
      return true;
    }
    const anon = createAnonClient();
    const { data, error } = await anon.rpc("increment_story_view", { p_story_id: storyId });
    if (error) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: { ok: true, view_count: 0 } });
      return true;
    }
    const baseViews = Number(storiesById.get(storyId)?.total_view_count || 0);
    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: { ok: true, view_count: baseViews + Number(data || 0) }
    });
    return true;
  }

  const favMatch = /^\/api\/stories\/([^/]+)\/favorite$/.exec(pathname);
  if (favMatch && method === "GET") {
    const storyId = canonicalStoryId(decodeURIComponent(favMatch[1]));
    const baseFavs = Number(storiesById.get(storyId)?.favorite_count || 0);
    const anon = createAnonClient();
    const resolved = await resolveSession(req);
    const [statsRes, myFavRes] = await Promise.all([
      anon.from("story_stats").select("favorite_count").eq("story_id", storyId).maybeSingle(),
      resolved
        ? resolved.userClient
            .from("story_favorites")
            .select("id")
            .eq("user_id", resolved.profile.id)
            .eq("story_id", storyId)
            .maybeSingle()
        : Promise.resolve({ data: null })
    ]);
    const extraFavs = Math.max(0, Number(statsRes.data?.favorite_count || 0));
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          favorited: !!myFavRes.data,
          favorite_count: baseFavs + extraFavs
        }
      },
      resolved ? cookieHeaders(resolved) : {}
    );
    return true;
  }

  if (favMatch && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const storyId = canonicalStoryId(decodeURIComponent(favMatch[1]));
    const baseFavs = Number(storiesById.get(storyId)?.favorite_count || 0);

    const { data: existing } = await resolved.userClient
      .from("story_favorites")
      .select("id")
      .eq("user_id", resolved.profile.id)
      .eq("story_id", storyId)
      .maybeSingle();

    let favorited = false;
    if (existing) {
      await resolved.userClient
        .from("story_favorites")
        .delete()
        .eq("id", existing.id)
        .eq("user_id", resolved.profile.id);
      favorited = false;
    } else {
      const { error } = await resolved.userClient
        .from("story_favorites")
        .insert({ user_id: resolved.profile.id, story_id: storyId });
      if (error && error.code !== "23505") {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      favorited = true;
    }

    const { data: statsRow } = await resolved.userClient
      .from("story_stats")
      .select("favorite_count")
      .eq("story_id", storyId)
      .maybeSingle();

    const extraFavs = Math.max(0, Number(statsRow?.favorite_count || 0));
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          favorited,
          favorite_count: baseFavs + extraFavs
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  const progressMatch = /^\/api\/stories\/([^/]+)\/progress$/.exec(pathname);
  if (progressMatch && method === "GET") {
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: null });
      return true;
    }
    const storyId = canonicalStoryId(decodeURIComponent(progressMatch[1]));
    const { data: row } = await resolved.userClient
      .from("story_progress")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .eq("story_id", storyId)
      .maybeSingle();
    sendJson(req, res, 200, { status: "success", message: "OK", data: formatProgressRow(row) }, cookieHeaders(resolved));
    return true;
  }

  if (progressMatch && method === "PUT") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    if (!body) {
      sendJson(req, res, 400, { status: "error", message: "Invalid JSON body", data: null }, cookieHeaders(resolved));
      return true;
    }
    const storyId = canonicalStoryId(decodeURIComponent(progressMatch[1]));
    const lastPositionMs = Math.max(0, Math.round(Number(body.last_position_ms || 0) || 0));
    const lastSentenceIndex = Math.max(0, Math.round(Number(body.last_sentence_index || 0) || 0));
    const markCompleted = body.completed === true;

    const { data: existing } = await resolved.userClient
      .from("story_progress")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .eq("story_id", storyId)
      .maybeSingle();

    const nowIso = new Date().toISOString();
    const isFirstCompletion = markCompleted && !existing?.completed_at;
    const completedAt = existing?.completed_at || (markCompleted ? nowIso : null);

    const { data: saved, error } = await resolved.userClient
      .from("story_progress")
      .upsert(
        {
          user_id: resolved.profile.id,
          story_id: storyId,
          last_position_ms: lastPositionMs,
          last_sentence_index: lastSentenceIndex,
          completed_at: completedAt,
          updated_at: nowIso
        },
        { onConflict: "user_id,story_id" }
      )
      .select("*")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    if (isFirstCompletion && rewardHelpers) {
      const tz = getTimezone ? getTimezone(req, body) : "Asia/Ho_Chi_Minh";
      await applyProfileRewards(
        resolved.userClient,
        resolved.profile,
        {
          xpDelta: 40,
          diamondsDelta: 15,
          activityType: "reading",
          activityCount: 1,
          tz
        },
        rewardHelpers
      );
    }

    sendJson(
      req,
      res,
      200,
      { status: "success", message: "OK", data: formatProgressRow(saved) },
      cookieHeaders(resolved)
    );
    return true;
  }

  return false;
}
