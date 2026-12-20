import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { createAnonClient } from "./supabase.mjs";

const BUILD_ID = "5yvq-OgoPecVqxR6LR8-B";
const DEFAULT_AVATAR = "/assets/images/favicon/logo.png";

function slugifyTitle(title) {
  const base = String(title || "post")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 6);
  return base ? `${base}-${suffix}` : `post-${suffix}`;
}

function buildAuthorPayload(profileRow, fallbackId) {
  if (!profileRow) {
    return {
      uid: String(fallbackId || ""),
      username: "learner",
      displayName: "LinguaHub Learner",
      photoURL: DEFAULT_AVATAR,
      selected_avatar_frame: null,
      selected_background: null,
      selected_badge: null,
      level: 1,
      premium: {
        status: "inactive",
        is_lifetime: false,
        expires_at: null,
        activated_at: null,
        price_id: null,
        total_months: 0
      },
      role: null
    };
  }
  return {
    uid: String(profileRow.id),
    username: profileRow.username || null,
    displayName: profileRow.display_name || profileRow.username || "LinguaHub Learner",
    photoURL: profileRow.photo_url || DEFAULT_AVATAR,
    selected_avatar_frame: profileRow.selected_avatar_frame || null,
    selected_background: profileRow.selected_background || null,
    selected_badge: profileRow.selected_badge || null,
    level: Number(profileRow.level || 1),
    premium: profileRow.premium || {
      status: "inactive",
      is_lifetime: false,
      expires_at: null,
      activated_at: null,
      price_id: null,
      total_months: 0
    },
    role: profileRow.role === "admin" ? "admin" : null
  };
}

function buildSenderPayload(profile) {
  return {
    uid: String(profile.id),
    displayName: profile.display_name || profile.username || "LinguaHub Learner",
    photoURL: profile.photo_url || DEFAULT_AVATAR,
    selected_avatar_frame: profile.selected_avatar_frame || null,
    level: Number(profile.level || 1),
    premium: profile.premium || {
      status: "inactive",
      is_lifetime: false,
      expires_at: null
    }
  };
}

async function fetchProfilesMap(client, userIds) {
  const uniqueIds = Array.from(new Set((userIds || []).filter(Boolean).map(String)));
  const map = new Map();
  if (!uniqueIds.length) return map;
  const { data } = await client
    .from("public_profiles")
    .select("id,username,display_name,photo_url,selected_avatar_frame,selected_background,selected_badge,level,premium,role")
    .in("id", uniqueIds);
  for (const row of data || []) {
    map.set(String(row.id), row);
  }
  return map;
}

async function fetchCategoriesMap(client) {
  const { data } = await client
    .from("community_post_categories")
    .select("*")
    .order("sort_order", { ascending: true });
  const list = data || [];
  const map = new Map();
  for (const row of list) {
    map.set(String(row.id), row);
  }
  return { list, map };
}

function formatCategory(row) {
  return {
    _id: row.id,
    name: row.name,
    code: row.code,
    created_by: null,
    deleted_at: null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    updated_by: null
  };
}

function formatPost(row, categoryMap, profileMap, votedSet) {
  const cat = categoryMap.get(String(row.category_id));
  const author = buildAuthorPayload(profileMap.get(String(row.author_id)), row.author_id);
  return {
    _id: row.id,
    category_id: cat
      ? { _id: cat.id, name: cat.name, code: cat.code }
      : { _id: String(row.category_id), name: "Community", code: "OTHER" },
    author_id: String(row.author_id),
    title: row.title,
    content: row.content,
    language: row.language || "vi",
    total_comment: Number(row.total_comment || 0),
    votes: Number(row.votes || 0),
    status: row.status || "PUBLISHED",
    pinned: Boolean(row.pinned),
    editors_choice: Boolean(row.editors_choice),
    slug: row.slug || row.id,
    tags: Array.isArray(row.tags) ? row.tags : [],
    view_count: Number(row.view_count || 0),
    deleted_at: row.deleted_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    author,
    voted: votedSet ? votedSet.has(String(row.id)) : false,
    isHidden: false
  };
}

function formatComment(row, profileMap, votedSet) {
  return {
    _id: row.id,
    post_id: row.post_id,
    parent_comment_id: row.parent_comment_id || null,
    author_id: String(row.author_id),
    content: row.content,
    votes: Number(row.votes || 0),
    child_count: Number(row.child_count || 0),
    has_more_replies: Number(row.child_count || 0) > 0,
    replies: [],
    status: row.status || "PUBLISHED",
    deleted_at: row.deleted_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    author: buildAuthorPayload(profileMap.get(String(row.author_id)), row.author_id),
    voted: votedSet ? votedSet.has(String(row.id)) : false
  };
}

function formatFeedback(row, profileRow) {
  const user = profileRow
    ? {
        uid: String(profileRow.id),
        displayName: profileRow.display_name || profileRow.username || "LinguaHub Learner",
        username: profileRow.username || null,
        photoURL: profileRow.photo_url || DEFAULT_AVATAR
      }
    : {
        uid: String(row.user_id),
        displayName: "LinguaHub Learner",
        username: null,
        photoURL: DEFAULT_AVATAR
      };
  return {
    id: row.id,
    _id: row.id,
    rate: Number(row.rate || 5),
    text: row.text || "",
    locale: row.locale || "vi",
    answer: row.answer || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    user
  };
}

function stripHtmlTags(text, maxLen = 160) {
  const plain = String(text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (plain.length <= maxLen) return plain;
  return plain.slice(0, maxLen - 3).trim() + "...";
}

export async function buildDynamicCommunityPostData(postId, locale, { publicDir = "", assetReader = null } = {}) {
  const loc = locale === "en" ? "en" : "vi";
  let basePageProps = {};
  for (const tryLoc of Array.from(new Set([loc, "vi", "en"]))) {
    try {
      const rel = `_next/data/${BUILD_ID}/${tryLoc}/community.json`;
      const raw = assetReader?.readPublicText
        ? await assetReader.readPublicText(rel)
        : await fsp.readFile(path.join(publicDir, rel), "utf8");
      if (raw) {
        const parsed = JSON.parse(raw);
        basePageProps = { ...(parsed?.pageProps || {}) };
        break;
      }
    } catch {
    }
  }

  let initialPost = null;
  try {
    const anon = createAnonClient();
    let { data: post } = await anon
      .from("community_posts")
      .select("*")
      .eq("id", postId)
      .is("deleted_at", null)
      .maybeSingle();
    if (!post) {
      const bySlug = await anon
        .from("community_posts")
        .select("*")
        .eq("slug", postId)
        .is("deleted_at", null)
        .maybeSingle();
      post = bySlug.data;
    }
    if (post) {
      const [{ map: catMap }, profileMap] = await Promise.all([
        fetchCategoriesMap(anon),
        fetchProfilesMap(anon, [post.author_id])
      ]);
      initialPost = formatPost(post, catMap, profileMap, new Set());
    }
  } catch {
  }

  return {
    pageProps: {
      ...basePageProps,
      postId: initialPost ? initialPost._id : String(postId || ""),
      initialPost,
      initialSEO: initialPost
        ? {
            title: `${initialPost.title} | LinguaHub`,
            description: stripHtmlTags(initialPost.content, 160)
          }
        : {
            title: "Community | LinguaHub",
            description: "Community discussions on LinguaHub"
          }
    },
    __N_SSP: true
  };
}

export async function handleCommunityApi(req, res, url, ctx) {
  const { method, pathname, helpers } = ctx;
  const {
    sendJson,
    requireAuth,
    resolveSession,
    parseJsonBody,
    cookieHeaders,
    pushNotification
  } = helpers;

  if (pathname === "/api/posts/categories" && method === "GET") {
    const client = createAnonClient();
    const { list } = await fetchCategoriesMap(client);
    const data = list.map(formatCategory);
    sendJson(req, res, 200, {
      status: "success",
      data,
      pagination: {
        current_page: 1,
        per_page: Math.max(10, data.length),
        total: data.length,
        total_pages: 1
      }
    });
    return true;
  }

  if (pathname === "/api/posts" && method === "GET") {
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 10)));
    const categoryId = String(url.searchParams.get("category_id") || "").trim();
    const language = String(url.searchParams.get("language") || "").trim();
    const search = String(url.searchParams.get("search") || "").trim();
    const authorId = String(url.searchParams.get("author_id") || "").trim();
    const editorsChoice = url.searchParams.get("editors_choice");
    const rawSortBy = String(url.searchParams.get("sort_by") || "created_at").trim();
    const sortBy = ["created_at", "votes", "total_comment", "view_count"].includes(rawSortBy) ? rawSortBy : "created_at";
    const ascending = String(url.searchParams.get("sort_order") || "desc").toLowerCase() === "asc";

    const buildQuery = (withLanguage) => {
      let q = client
        .from("community_posts")
        .select("*", { count: "exact" })
        .is("deleted_at", null);
      if (categoryId && categoryId !== "all") q = q.eq("category_id", categoryId);
      if (withLanguage && language && language !== "all") q = q.eq("language", language);
      if (authorId) q = q.eq("author_id", authorId);
      if (editorsChoice === "true") q = q.eq("editors_choice", true);
      if (search) q = q.or(`title.ilike.%${search}%,content.ilike.%${search}%`);
      return q
        .order("pinned", { ascending: false })
        .order(sortBy, { ascending })
        .range((page - 1) * limit, page * limit - 1);
    };

    let { data: rows, count } = await buildQuery(Boolean(language));
    if (language && (!rows || rows.length === 0) && page === 1 && !search && !categoryId && !authorId && editorsChoice !== "true") {
      const fallback = await buildQuery(false);
      rows = fallback.data;
      count = fallback.count;
    }

    const postsList = rows || [];
    const total = Number(count || 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    const [{ map: catMap }, profileMap] = await Promise.all([
      fetchCategoriesMap(client),
      fetchProfilesMap(client, postsList.map((p) => p.author_id))
    ]);

    const votedSet = new Set();
    if (resolved && postsList.length) {
      const { data: votes } = await resolved.userClient
        .from("community_post_votes")
        .select("post_id")
        .eq("user_id", resolved.profile.id)
        .in("post_id", postsList.map((p) => p.id));
      for (const v of votes || []) {
        votedSet.add(String(v.post_id));
      }
    }

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        data: postsList.map((row) => formatPost(row, catMap, profileMap, votedSet)),
        pagination: {
          current_page: page,
          per_page: limit,
          total,
          total_pages: totalPages
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/posts" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const title = String(body?.title || "").trim();
    const content = String(body?.content || "").trim();
    const categoryId = String(body?.category_id || "").trim();
    const language = String(body?.language || "vi").trim() || "vi";
    const tags = Array.isArray(body?.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10) : [];

    if (!title || title.length > 200) {
      sendJson(req, res, 400, { status: "error", message: "Title must be 1 to 200 characters", data: null });
      return true;
    }
    if (!content || content.length > 10000) {
      sendJson(req, res, 400, { status: "error", message: "Content must be 1 to 10000 characters", data: null });
      return true;
    }
    if (!categoryId) {
      sendJson(req, res, 400, { status: "error", message: "category_id is required", data: null });
      return true;
    }

    const id = "post_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const slug = slugifyTitle(title);
    const { data: inserted, error } = await resolved.userClient
      .from("community_posts")
      .insert({
        id,
        category_id: categoryId,
        author_id: resolved.profile.id,
        title,
        content,
        language,
        slug,
        tags,
        status: "PUBLISHED"
      })
      .select("*")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null });
      return true;
    }

    const [{ map: catMap }, profileMap] = await Promise.all([
      fetchCategoriesMap(resolved.userClient),
      fetchProfilesMap(resolved.userClient, [resolved.profile.id])
    ]);

    sendJson(
      req,
      res,
      200,
      { status: "success", message: "Created", data: formatPost(inserted, catMap, profileMap, new Set()) },
      cookieHeaders(resolved)
    );
    return true;
  }

  const postCommentsMatch = /^\/api\/posts\/comments\/post\/([^/]+)$/.exec(pathname);
  if (postCommentsMatch && method === "GET") {
    const postId = decodeURIComponent(postCommentsMatch[1]);
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 10)));
    const ascending = String(url.searchParams.get("sort_order") || "desc").toLowerCase() === "asc";

    const { data: rows, count } = await client
      .from("community_post_comments")
      .select("*", { count: "exact" })
      .eq("post_id", postId)
      .is("parent_comment_id", null)
      .is("deleted_at", null)
      .order("created_at", { ascending })
      .range((page - 1) * limit, page * limit - 1);

    const list = rows || [];
    const total = Number(count || 0);
    const profileMap = await fetchProfilesMap(client, list.map((c) => c.author_id));
    const votedSet = new Set();
    if (resolved && list.length) {
      const { data: votes } = await resolved.userClient
        .from("community_post_comment_votes")
        .select("comment_id")
        .eq("user_id", resolved.profile.id)
        .in("comment_id", list.map((c) => c.id));
      for (const v of votes || []) {
        votedSet.add(String(v.comment_id));
      }
    }

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        data: list.map((row) => formatComment(row, profileMap, votedSet)),
        pagination: {
          current_page: page,
          per_page: limit,
          total,
          total_pages: Math.max(1, Math.ceil(total / limit))
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  const commentRepliesMatch = /^\/api\/posts\/comments\/([^/]+)\/replies$/.exec(pathname);
  if (commentRepliesMatch && method === "GET") {
    const commentId = decodeURIComponent(commentRepliesMatch[1]);
    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 10)));

    const { data: rows, count } = await client
      .from("community_post_comments")
      .select("*", { count: "exact" })
      .eq("parent_comment_id", commentId)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .range((page - 1) * limit, page * limit - 1);

    const list = rows || [];
    const total = Number(count || 0);
    const profileMap = await fetchProfilesMap(client, list.map((c) => c.author_id));
    const votedSet = new Set();
    if (resolved && list.length) {
      const { data: votes } = await resolved.userClient
        .from("community_post_comment_votes")
        .select("comment_id")
        .eq("user_id", resolved.profile.id)
        .in("comment_id", list.map((c) => c.id));
      for (const v of votes || []) {
        votedSet.add(String(v.comment_id));
      }
    }

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        data: list.map((row) => formatComment(row, profileMap, votedSet)),
        pagination: {
          current_page: page,
          per_page: limit,
          total,
          total_pages: Math.max(1, Math.ceil(total / limit))
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  const commentVoteMatch = /^\/api\/posts\/comments\/([^/]+)\/vote$/.exec(pathname);
  if (commentVoteMatch && method === "POST") {
    const commentId = decodeURIComponent(commentVoteMatch[1]);
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;

    const { data: comment } = await resolved.userClient
      .from("community_post_comments")
      .select("id,post_id,author_id,votes")
      .eq("id", commentId)
      .is("deleted_at", null)
      .maybeSingle();

    if (!comment) {
      sendJson(req, res, 404, { status: "error", message: "Comment not found", data: null });
      return true;
    }

    const { data: existingVote } = await resolved.userClient
      .from("community_post_comment_votes")
      .select("comment_id")
      .eq("comment_id", commentId)
      .eq("user_id", resolved.profile.id)
      .maybeSingle();

    let voted = false;
    if (existingVote) {
      await resolved.userClient
        .from("community_post_comment_votes")
        .delete()
        .eq("comment_id", commentId)
        .eq("user_id", resolved.profile.id);
      voted = false;
    } else {
      await resolved.userClient
        .from("community_post_comment_votes")
        .insert({ comment_id: commentId, user_id: resolved.profile.id });
      voted = true;
      if (comment.author_id && String(comment.author_id) !== String(resolved.profile.id)) {
        const sender = buildSenderPayload(resolved.profile);
        await pushNotification(resolved.userClient, comment.author_id, "COMMENT_VOTE", {
          latest_sender: sender,
          senders: [sender],
          post_id: comment.post_id,
          comment_id: comment.id,
          data: { total_count: 1, post_id: comment.post_id, comment_id: comment.id }
        });
      }
    }

    const { data: updated } = await resolved.userClient
      .from("community_post_comments")
      .select("votes")
      .eq("id", commentId)
      .maybeSingle();

    sendJson(
      req,
      res,
      200,
      { status: "success", data: { votes: Number(updated?.votes ?? 0), voted } },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/posts/comments" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const postId = String(body?.post_id || "").trim();
    const content = String(body?.content || "").trim();
    const parentCommentId = body?.parent_comment_id ? String(body.parent_comment_id).trim() : null;

    if (!postId || !content) {
      sendJson(req, res, 400, { status: "error", message: "post_id and content are required", data: null });
      return true;
    }

    const { data: post } = await resolved.userClient
      .from("community_posts")
      .select("id,author_id")
      .eq("id", postId)
      .is("deleted_at", null)
      .maybeSingle();

    if (!post) {
      sendJson(req, res, 404, { status: "error", message: "Post not found", data: null });
      return true;
    }

    let parentAuthorId = null;
    if (parentCommentId) {
      const { data: parent } = await resolved.userClient
        .from("community_post_comments")
        .select("id,author_id")
        .eq("id", parentCommentId)
        .is("deleted_at", null)
        .maybeSingle();
      if (parent) parentAuthorId = parent.author_id;
    }

    const id = "cmt_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const { data: inserted, error } = await resolved.userClient
      .from("community_post_comments")
      .insert({
        id,
        post_id: postId,
        author_id: resolved.profile.id,
        parent_comment_id: parentCommentId,
        content: content.slice(0, 5000),
        status: "PUBLISHED"
      })
      .select("*")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null });
      return true;
    }

    const sender = buildSenderPayload(resolved.profile);
    if (parentAuthorId && String(parentAuthorId) !== String(resolved.profile.id)) {
      await pushNotification(resolved.userClient, parentAuthorId, "COMMENT_REPLY", {
        latest_sender: sender,
        senders: [sender],
        post_id: postId,
        comment_id: id,
        data: { total_count: 1, post_id: postId, comment_id: id }
      });
    } else if (!parentAuthorId && post.author_id && String(post.author_id) !== String(resolved.profile.id)) {
      await pushNotification(resolved.userClient, post.author_id, "POST_COMMENT", {
        latest_sender: sender,
        senders: [sender],
        post_id: postId,
        comment_id: id,
        data: { total_count: 1, post_id: postId, comment_id: id }
      });
    }

    const profileMap = await fetchProfilesMap(resolved.userClient, [resolved.profile.id]);
    sendJson(
      req,
      res,
      200,
      { status: "success", message: "Created", data: formatComment(inserted, profileMap, new Set()) },
      cookieHeaders(resolved)
    );
    return true;
  }

  const deleteCommentMatch = /^\/api\/posts\/comments\/([^/]+)$/.exec(pathname);
  if (deleteCommentMatch && method === "DELETE") {
    const commentId = decodeURIComponent(deleteCommentMatch[1]);
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    await resolved.userClient
      .from("community_post_comments")
      .delete()
      .eq("id", commentId)
      .eq("author_id", resolved.profile.id);
    sendJson(req, res, 200, { status: "success", message: "Deleted", data: null }, cookieHeaders(resolved));
    return true;
  }

  const postVoteMatch = /^\/api\/posts\/([^/]+)\/vote$/.exec(pathname);
  if (postVoteMatch && method === "POST") {
    const postId = decodeURIComponent(postVoteMatch[1]);
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;

    const { data: post } = await resolved.userClient
      .from("community_posts")
      .select("id,author_id,votes")
      .eq("id", postId)
      .is("deleted_at", null)
      .maybeSingle();

    if (!post) {
      sendJson(req, res, 404, { status: "error", message: "Post not found", data: null });
      return true;
    }

    const { data: existingVote } = await resolved.userClient
      .from("community_post_votes")
      .select("post_id")
      .eq("post_id", postId)
      .eq("user_id", resolved.profile.id)
      .maybeSingle();

    let voted = false;
    if (existingVote) {
      await resolved.userClient
        .from("community_post_votes")
        .delete()
        .eq("post_id", postId)
        .eq("user_id", resolved.profile.id);
      voted = false;
    } else {
      await resolved.userClient
        .from("community_post_votes")
        .insert({ post_id: postId, user_id: resolved.profile.id });
      voted = true;
      if (post.author_id && String(post.author_id) !== String(resolved.profile.id)) {
        const sender = buildSenderPayload(resolved.profile);
        await pushNotification(resolved.userClient, post.author_id, "POST_VOTE", {
          latest_sender: sender,
          senders: [sender],
          post_id: postId,
          data: { total_count: 1, post_id: postId }
        });
      }
    }

    const { data: updated } = await resolved.userClient
      .from("community_posts")
      .select("votes")
      .eq("id", postId)
      .maybeSingle();

    sendJson(
      req,
      res,
      200,
      { status: "success", data: { votes: Number(updated?.votes ?? 0), voted } },
      cookieHeaders(resolved)
    );
    return true;
  }

  const postDetailMatch = /^\/api\/posts\/([^/]+)$/.exec(pathname);
  if (postDetailMatch && !["categories", "comments", "reports"].includes(postDetailMatch[1])) {
    const postKey = decodeURIComponent(postDetailMatch[1]);
    if (method === "GET") {
      const resolved = await resolveSession(req);
      const client = resolved ? resolved.userClient : createAnonClient();
      let { data: post } = await client
        .from("community_posts")
        .select("*")
        .eq("id", postKey)
        .is("deleted_at", null)
        .maybeSingle();
      if (!post) {
        const bySlug = await client
          .from("community_posts")
          .select("*")
          .eq("slug", postKey)
          .is("deleted_at", null)
          .maybeSingle();
        post = bySlug.data;
      }
      if (!post) {
        sendJson(req, res, 404, { status: "error", message: "Post not found", data: null });
        return true;
      }
      try {
        await client.rpc("increment_community_post_view", { p_post_id: post.id });
      } catch {
      }
      const [{ map: catMap }, profileMap] = await Promise.all([
        fetchCategoriesMap(client),
        fetchProfilesMap(client, [post.author_id])
      ]);
      const votedSet = new Set();
      if (resolved) {
        const { data: existingVote } = await resolved.userClient
          .from("community_post_votes")
          .select("post_id")
          .eq("post_id", post.id)
          .eq("user_id", resolved.profile.id)
          .maybeSingle();
        if (existingVote) votedSet.add(String(post.id));
      }
      sendJson(
        req,
        res,
        200,
        { status: "success", data: formatPost({ ...post, view_count: Number(post.view_count || 0) + 1 }, catMap, profileMap, votedSet) },
        cookieHeaders(resolved)
      );
      return true;
    }
    if (method === "DELETE") {
      const resolved = await requireAuth(req, res);
      if (!resolved) return true;
      await resolved.userClient
        .from("community_posts")
        .delete()
        .eq("id", postKey)
        .eq("author_id", resolved.profile.id);
      sendJson(req, res, 200, { status: "success", message: "Deleted", data: null }, cookieHeaders(resolved));
      return true;
    }
  }

  if (pathname === "/api/community-stats/my-stats" && method === "GET") {
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, {
        status: "success",
        message: "OK",
        data: {
          total_posts_created: 0,
          total_comments_created: 0,
          total_votes_received: 0
        }
      });
      return true;
    }
    const [{ data: myPosts }, { data: myComments }] = await Promise.all([
      resolved.userClient
        .from("community_posts")
        .select("id,votes")
        .eq("author_id", resolved.profile.id)
        .is("deleted_at", null),
      resolved.userClient
        .from("community_post_comments")
        .select("id,votes")
        .eq("author_id", resolved.profile.id)
        .is("deleted_at", null)
    ]);
    const postsArr = myPosts || [];
    const commentsArr = myComments || [];
    const totalVotes =
      postsArr.reduce((acc, p) => acc + Number(p.votes || 0), 0) +
      commentsArr.reduce((acc, c) => acc + Number(c.votes || 0), 0);
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          total_posts_created: postsArr.length,
          total_comments_created: commentsArr.length,
          total_votes_received: totalVotes
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/feedback/public" && method === "GET") {
    const client = createAnonClient();
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 10)));
    const locale = String(url.searchParams.get("locale") || "").trim();

    const loadPublic = async (withLocale) => {
      let q = client
        .from("feedbacks")
        .select("*")
        .eq("is_public", true)
        .order("created_at", { ascending: false });
      if (withLocale && locale) q = q.eq("locale", locale);
      const { data } = await q;
      return data || [];
    };

    let allRows = await loadPublic(Boolean(locale));
    if (locale && allRows.length === 0) {
      allRows = await loadPublic(false);
    }

    const total = allRows.length;
    const sumRates = allRows.reduce((acc, row) => acc + Number(row.rate || 0), 0);
    const averageRate = total > 0 ? Math.round((sumRates / total) * 10) / 10 : 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const slice = allRows.slice((page - 1) * limit, page * limit);
    const profileMap = await fetchProfilesMap(client, slice.map((r) => r.user_id));

    sendJson(req, res, 200, {
      status: "success",
      message: "OK",
      data: {
        feedbacks: slice.map((row) => formatFeedback(row, profileMap.get(String(row.user_id)))),
        statistics: { total, averageRate },
        pagination: { page, limit, total, totalPages }
      }
    });
    return true;
  }

  if (pathname === "/api/feedback/my" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const { data: row } = await resolved.userClient
      .from("feedbacks")
      .select("*")
      .eq("user_id", resolved.profile.id)
      .maybeSingle();
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: row ? formatFeedback(row, resolved.profile) : null
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/feedback" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const rate = Math.round(Number(body?.rate || 0));
    const text = String(body?.text || "").trim().slice(0, 2000);
    const locale = String(body?.locale || "vi").trim() || "vi";

    if (!Number.isFinite(rate) || rate < 1 || rate > 5) {
      sendJson(req, res, 400, { status: "error", message: "rate must be between 1 and 5", data: null });
      return true;
    }

    const { data: existing } = await resolved.userClient
      .from("feedbacks")
      .select("id")
      .eq("user_id", resolved.profile.id)
      .maybeSingle();

    const id = existing?.id || "fb_" + crypto.randomUUID().replace(/-/g, "").slice(0, 14);
    const { data: saved, error } = await resolved.userClient
      .from("feedbacks")
      .upsert(
        {
          id,
          user_id: resolved.profile.id,
          rate,
          text,
          locale,
          is_public: true,
          updated_at: new Date().toISOString()
        },
        { onConflict: "user_id" }
      )
      .select("*")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null });
      return true;
    }

    sendJson(
      req,
      res,
      200,
      { status: "success", message: "Saved", data: formatFeedback(saved, resolved.profile) },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/sentence-errors" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const sentenceId = String(body?.sentence_id || "").trim();
    if (!sentenceId) {
      sendJson(req, res, 400, { status: "error", message: "sentence_id is required", data: null });
      return true;
    }
    const { data: inserted, error } = await resolved.userClient
      .from("content_error_reports")
      .insert({
        reporter_id: resolved.profile.id,
        kind: "sentence",
        target_id: sentenceId,
        error_types: Array.isArray(body?.error_types) ? body.error_types : [],
        corrected_subtitle: typeof body?.corrected_subtitle === "string" ? body.corrected_subtitle.slice(0, 2000) : null,
        corrected_ipa: typeof body?.corrected_ipa === "string" ? body.corrected_ipa.slice(0, 2000) : null,
        explanation: typeof body?.explanation === "string" ? body.explanation.slice(0, 2000) : null,
        payload: body || {}
      })
      .select("id,created_at")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null });
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "Reported", data: inserted }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/vocabulary-errors" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const cardId = String(body?.card_id || "").trim();
    if (!cardId) {
      sendJson(req, res, 400, { status: "error", message: "card_id is required", data: null });
      return true;
    }
    const { data: inserted, error } = await resolved.userClient
      .from("content_error_reports")
      .insert({
        reporter_id: resolved.profile.id,
        kind: "vocabulary",
        target_id: cardId,
        reason: typeof body?.reason === "string" ? body.reason.slice(0, 2000) : "",
        payload: body || {}
      })
      .select("id,created_at")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null });
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "Reported", data: inserted }, cookieHeaders(resolved));
    return true;
  }

  return false;
}
