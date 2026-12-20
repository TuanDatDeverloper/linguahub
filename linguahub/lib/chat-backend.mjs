import { createAnonClient } from "./supabase.mjs";

const DEFAULT_AVATAR = "/assets/images/favicon/logo.png";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return UUID_RE.test(String(value || "").trim());
}

function isModOrAdmin(role) {
  const r = String(role || "").toUpperCase();
  return r === "ADMIN" || r === "MOD" || r === "DEVELOPER";
}

function formatChatUser(profile, fallbackId = "") {
  if (!profile) {
    return {
      uid: fallbackId,
      displayName: "User",
      username: null,
      photoURL: DEFAULT_AVATAR,
      selected_avatar_frame: null,
      selected_background: null,
      selected_badge: null,
      premium: { status: "active", is_lifetime: true, expires_at: null },
      level: 1,
      role: "USER"
    };
  }
  return {
    uid: profile.id,
    displayName: profile.display_name || profile.username || "User",
    username: profile.username || null,
    photoURL: profile.photo_url || DEFAULT_AVATAR,
    selected_avatar_frame: profile.selected_avatar_frame || null,
    selected_background: profile.selected_background || null,
    selected_badge: profile.selected_badge || null,
    premium: profile.premium || { status: "active", is_lifetime: true, expires_at: null },
    level: Number(profile.level || 1),
    role: profile.role ? String(profile.role).toUpperCase() : "USER"
  };
}

function formatCommunityMessage(row, profileMap) {
  return {
    id: row.id,
    text: row.text,
    locale: row.locale || "vi",
    createdAt: row.created_at,
    hidden_at: row.hidden_at || null,
    hidden_by: row.hidden_by || null,
    author: formatChatUser(profileMap.get(row.user_id), row.user_id)
  };
}

function formatPrivateMessage(row) {
  return {
    _id: row.id,
    conversation_id: row.conversation_id,
    sender_id: row.sender_id,
    text: row.is_deleted ? "" : row.text,
    created_at: row.created_at,
    is_deleted: !!row.is_deleted
  };
}

function sortPair(a, b) {
  return String(a) < String(b) ? [String(a), String(b)] : [String(b), String(a)];
}

async function fetchProfilesMap(client, userIds) {
  const unique = Array.from(new Set(userIds.filter(Boolean).map(String)));
  const map = new Map();
  if (!unique.length) return map;
  const { data } = await client
    .from("public_profiles")
    .select("id,username,display_name,photo_url,selected_avatar_frame,selected_background,selected_badge,premium,level,role")
    .in("id", unique);
  for (const row of data || []) {
    map.set(String(row.id), row);
  }
  return map;
}

async function checkBlockPair(userClient, meId, otherId) {
  if (!meId || !otherId || meId === otherId) {
    return { is_blocked: false, blocked_by_me: false, blocked_by_them: false };
  }
  const { data } = await userClient
    .from("user_blocks")
    .select("blocker_id,blocked_id")
    .or(`and(blocker_id.eq.${meId},blocked_id.eq.${otherId}),and(blocker_id.eq.${otherId},blocked_id.eq.${meId})`);
  let blockedByMe = false;
  let blockedByThem = false;
  for (const row of data || []) {
    if (String(row.blocker_id) === String(meId) && String(row.blocked_id) === String(otherId)) {
      blockedByMe = true;
    }
    if (String(row.blocker_id) === String(otherId) && String(row.blocked_id) === String(meId)) {
      blockedByThem = true;
    }
  }
  return {
    is_blocked: blockedByMe || blockedByThem,
    blocked_by_me: blockedByMe,
    blocked_by_them: blockedByThem
  };
}

function sanitizeIlikeTerm(raw) {
  return String(raw || "").trim().replace(/[,()%*\\]/g, " ").trim();
}

export async function handleChatApi(req, res, url, ctx) {
  const { method, pathname, helpers } = ctx;
  const { sendJson, requireAuth, resolveSession, parseJsonBody, cookieHeaders, pushNotification } = helpers;

  const senderFromProfile = (profile) => ({
    uid: String(profile.id),
    displayName: profile.display_name || profile.username || "LinguaHub Learner",
    photoURL: profile.photo_url || "/assets/images/favicon/logo.png",
    selected_avatar_frame: profile.selected_avatar_frame || null,
    level: Number(profile.level || 1),
    premium: profile.premium || { status: "inactive", is_lifetime: false, expires_at: null }
  });

  if (pathname === "/api/community-chat" && method === "GET") {
    const locale = String(url.searchParams.get("locale") || "").trim();
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 30) || 30));
    const before = String(url.searchParams.get("before") || "").trim();

    const resolved = await resolveSession(req);
    const client = resolved ? resolved.userClient : createAnonClient();
    const viewerId = resolved ? String(resolved.profile.id) : null;
    const viewerIsMod = resolved ? isModOrAdmin(resolved.profile.role) : false;

    let query = client
      .from("community_chat_messages")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit + 1);

    if (locale) {
      query = query.eq("locale", locale);
    }

    if (before && isUuid(before)) {
      const { data: cursorRow } = await client
        .from("community_chat_messages")
        .select("created_at")
        .eq("id", before)
        .maybeSingle();
      if (cursorRow?.created_at) {
        query = query.lt("created_at", cursorRow.created_at);
      }
    }

    const { data: rows, error } = await query;
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null });
      return true;
    }

    const rawList = rows || [];
    const hasMore = rawList.length > limit;
    const sliced = rawList.slice(0, limit);
    const visible = viewerIsMod
      ? sliced
      : sliced.filter((r) => !r.hidden_at || (viewerId && String(r.user_id) === viewerId));
    const profileMap = await fetchProfilesMap(client, visible.map((r) => r.user_id));

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          messages: visible.map((r) => formatCommunityMessage(r, profileMap)),
          pagination: { hasMore }
        }
      },
      resolved ? cookieHeaders(resolved) : {}
    );
    return true;
  }

  if (pathname === "/api/community-chat" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const text = String(body?.text || "").trim();
    const locale = String(body?.locale || "vi").trim() || "vi";

    if (!text || text.length > 500) {
      sendJson(req, res, 400, { status: "error", message: "Message must be between 1 and 500 characters", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: banRow } = await resolved.userClient
      .from("community_chat_bans")
      .select("expires_at,reason")
      .eq("user_id", resolved.profile.id)
      .maybeSingle();

    if (banRow && new Date(banRow.expires_at).getTime() > Date.now()) {
      sendJson(req, res, 403, { status: "error", message: banRow.reason || "You are banned from community chat", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: inserted, error } = await resolved.userClient
      .from("community_chat_messages")
      .insert({
        user_id: resolved.profile.id,
        locale,
        text
      })
      .select("*")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const profileMap = new Map([[String(resolved.profile.id), resolved.profile]]);
    sendJson(
      req,
      res,
      201,
      {
        status: "success",
        message: "OK",
        data: formatCommunityMessage(inserted, profileMap)
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  const commHideMatch = /^\/api\/community-chat\/([^/]+)\/(hide|unhide)$/.exec(pathname);
  if (commHideMatch && method === "PATCH") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const msgId = decodeURIComponent(commHideMatch[1]);
    const action = commHideMatch[2];
    if (!isUuid(msgId)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid message id", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: target } = await resolved.userClient
      .from("community_chat_messages")
      .select("*")
      .eq("id", msgId)
      .maybeSingle();

    if (!target) {
      sendJson(req, res, 404, { status: "error", message: "Message not found", data: null }, cookieHeaders(resolved));
      return true;
    }

    const canModerate = String(target.user_id) === String(resolved.profile.id) || isModOrAdmin(resolved.profile.role);
    if (!canModerate) {
      sendJson(req, res, 403, { status: "error", message: "Forbidden", data: null }, cookieHeaders(resolved));
      return true;
    }

    const updatePayload = action === "hide"
      ? { hidden_at: new Date().toISOString(), hidden_by: resolved.profile.id }
      : { hidden_at: null, hidden_by: null };

    const { data: updated, error } = await resolved.userClient
      .from("community_chat_messages")
      .update(updatePayload)
      .eq("id", msgId)
      .select("*")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const profileMap = await fetchProfilesMap(resolved.userClient, [updated.user_id]);
    sendJson(
      req,
      res,
      200,
      { status: "success", message: "OK", data: formatCommunityMessage(updated, profileMap) },
      cookieHeaders(resolved)
    );
    return true;
  }

  const commBanMatch = /^\/api\/community-chat\/(ban|unban)\/([^/]+)$/.exec(pathname);
  if (commBanMatch && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    if (!isModOrAdmin(resolved.profile.role)) {
      sendJson(req, res, 403, { status: "error", message: "Forbidden", data: null }, cookieHeaders(resolved));
      return true;
    }
    const action = commBanMatch[1];
    const targetUid = decodeURIComponent(commBanMatch[2]);
    if (!isUuid(targetUid)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid user id", data: null }, cookieHeaders(resolved));
      return true;
    }

    if (action === "ban") {
      const body = await parseJsonBody(req);
      const reason = String(body?.reason || "").trim();
      const durationDays = Math.min(365, Math.max(1, Number(body?.durationDays || body?.duration_days || 7) || 7));
      const expiresAt = new Date(Date.now() + durationDays * 86400000).toISOString();
      const { data: banRow, error } = await resolved.userClient
        .from("community_chat_bans")
        .upsert(
          {
            user_id: targetUid,
            banned_by: resolved.profile.id,
            reason,
            expires_at: expiresAt
          },
          { onConflict: "user_id" }
        )
        .select("*")
        .single();
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "OK", data: banRow }, cookieHeaders(resolved));
      return true;
    }

    await resolved.userClient.from("community_chat_bans").delete().eq("user_id", targetUid);
    sendJson(req, res, 200, { status: "success", message: "OK", data: { unbanned: true } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/friends" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const me = String(resolved.profile.id);
    const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 20) || 20));

    const { data: rows, error } = await resolved.userClient
      .from("friendships")
      .select("*")
      .eq("status", "accepted")
      .or(`requester_id.eq.${me},receiver_id.eq.${me}`)
      .order("updated_at", { ascending: false });

    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const all = rows || [];
    const total = all.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit;
    const pageRows = all.slice(start, start + limit);
    const partnerIds = pageRows.map((r) => (String(r.requester_id) === me ? r.receiver_id : r.requester_id));
    const profileMap = await fetchProfilesMap(resolved.userClient, partnerIds);

    const data = pageRows.map((r) => {
      const pid = String(r.requester_id) === me ? String(r.receiver_id) : String(r.requester_id);
      return {
        friendship_id: r.id,
        user: formatChatUser(profileMap.get(pid), pid),
        created_at: r.created_at
      };
    });

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data,
        pagination: { current_page: page, total_pages: totalPages, total }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/friends/requests/incoming" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const me = String(resolved.profile.id);
    const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 20) || 20));
    const start = (page - 1) * limit;

    const { data: rows } = await resolved.userClient
      .from("friendships")
      .select("*")
      .eq("receiver_id", me)
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    const all = rows || [];
    const sliced = all.slice(start, start + limit);
    const profileMap = await fetchProfilesMap(resolved.userClient, sliced.map((r) => r.requester_id));
    const data = sliced.map((r) => ({
      _id: r.id,
      sender: formatChatUser(profileMap.get(String(r.requester_id)), String(r.requester_id)),
      created_at: r.created_at
    }));

    sendJson(req, res, 200, { status: "success", message: "OK", data }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/friends/search" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const me = String(resolved.profile.id);
    const q = sanitizeIlikeTerm(url.searchParams.get("q") || "");
    const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 20) || 20));
    if (!q) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: [] }, cookieHeaders(resolved));
      return true;
    }

    const start = (page - 1) * limit;
    const { data: profiles } = await resolved.userClient
      .from("public_profiles")
      .select("id,username,display_name,photo_url,selected_avatar_frame,selected_background,selected_badge,premium,level,role")
      .neq("id", me)
      .or(`username.ilike.%${q}%,display_name.ilike.%${q}%`)
      .range(start, start + limit - 1);

    const list = profiles || [];
    const targetIds = list.map((p) => String(p.id));
    const statusMap = new Map();

    if (targetIds.length) {
      const { data: fsRows } = await resolved.userClient
        .from("friendships")
        .select("requester_id,receiver_id,status")
        .or(`requester_id.eq.${me},receiver_id.eq.${me}`);

      for (const r of fsRows || []) {
        const isReq = String(r.requester_id) === me;
        const otherId = isReq ? String(r.receiver_id) : String(r.requester_id);
        if (!targetIds.includes(otherId)) continue;
        if (r.status === "accepted") {
          statusMap.set(otherId, "friends");
        } else if (r.status === "pending") {
          statusMap.set(otherId, isReq ? "pending_sent" : "pending_received");
        }
      }
    }

    const data = list.map((p) => ({
      ...formatChatUser(p),
      friendship_status: statusMap.get(String(p.id)) || "none"
    }));
    sendJson(req, res, 200, { status: "success", message: "OK", data }, cookieHeaders(resolved));
    return true;
  }

  const friendStatusMatch = /^\/api\/friends\/status\/([^/]+)$/.exec(pathname);
  if (friendStatusMatch && method === "GET") {
    const targetId = decodeURIComponent(friendStatusMatch[1]);
    const resolved = await resolveSession(req);
    if (!resolved || !isUuid(targetId)) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: { status: "none", friendship_status: "none" } });
      return true;
    }
    const me = String(resolved.profile.id);
    if (me === targetId) {
      sendJson(
        req,
        res,
        200,
        { status: "success", message: "OK", data: { status: "self", friendship_status: "self" } },
        cookieHeaders(resolved)
      );
      return true;
    }

    const { data: fsRow } = await resolved.userClient
      .from("friendships")
      .select("requester_id,receiver_id,status")
      .or(`and(requester_id.eq.${me},receiver_id.eq.${targetId}),and(requester_id.eq.${targetId},receiver_id.eq.${me})`)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    let fs = "none";
    if (fsRow) {
      if (fsRow.status === "accepted") {
        fs = "friends";
      } else if (fsRow.status === "pending") {
        fs = String(fsRow.requester_id) === me ? "pending_sent" : "pending_received";
      }
    }
    sendJson(
      req,
      res,
      200,
      { status: "success", message: "OK", data: { status: fs, friendship_status: fs } },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/friends/request" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const receiverId = String(body?.receiver_id || "").trim();
    const me = String(resolved.profile.id);
    if (!isUuid(receiverId) || receiverId === me) {
      sendJson(req, res, 400, { status: "error", message: "Invalid receiver_id", data: null }, cookieHeaders(resolved));
      return true;
    }

    const block = await checkBlockPair(resolved.userClient, me, receiverId);
    if (block.blocked_by_them) {
      sendJson(req, res, 403, { status: "error", message: "Blocked by user", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: reverse } = await resolved.userClient
      .from("friendships")
      .select("*")
      .eq("requester_id", receiverId)
      .eq("receiver_id", me)
      .maybeSingle();

    const nowIso = new Date().toISOString();
    if (reverse && reverse.status === "pending") {
      const { data: accepted, error } = await resolved.userClient
        .from("friendships")
        .update({ status: "accepted", updated_at: nowIso })
        .eq("id", reverse.id)
        .select("*")
        .single();
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      sendJson(req, res, 200, { status: "success", message: "Accepted", data: { ...accepted, friendship_status: "friends" } }, cookieHeaders(resolved));
      return true;
    }
    if (reverse && reverse.status === "accepted") {
      sendJson(req, res, 200, { status: "success", message: "Already friends", data: { ...reverse, friendship_status: "friends" } }, cookieHeaders(resolved));
      return true;
    }

    const { data: existing } = await resolved.userClient
      .from("friendships")
      .select("*")
      .eq("requester_id", me)
      .eq("receiver_id", receiverId)
      .maybeSingle();

    if (existing && existing.status === "accepted") {
      sendJson(req, res, 200, { status: "success", message: "Already friends", data: { ...existing, friendship_status: "friends" } }, cookieHeaders(resolved));
      return true;
    }

    let saved;
    if (existing) {
      const { data: upd, error } = await resolved.userClient
        .from("friendships")
        .update({ status: "pending", updated_at: nowIso })
        .eq("id", existing.id)
        .select("*")
        .single();
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      saved = upd;
    } else {
      const { data: ins, error } = await resolved.userClient
        .from("friendships")
        .insert({
          requester_id: me,
          receiver_id: receiverId,
          status: "pending",
          updated_at: nowIso
        })
        .select("*")
        .single();
      if (error) {
        sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
        return true;
      }
      saved = ins;
    }

    if (pushNotification && receiverId !== me) {
      const sender = senderFromProfile(resolved.profile);
      await pushNotification(resolved.userClient, receiverId, "FRIEND_REQUEST", {
        latest_sender: sender,
        senders: [sender],
        data: { total_count: 1 }
      });
    }

    sendJson(
      req,
      res,
      200,
      { status: "success", message: "Request sent", data: { ...saved, friendship_status: "pending_sent" } },
      cookieHeaders(resolved)
    );
    return true;
  }

  const friendActionMatch = /^\/api\/friends\/(accept|reject)\/([^/]+)$/.exec(pathname);
  if (friendActionMatch && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const action = friendActionMatch[1];
    const reqId = decodeURIComponent(friendActionMatch[2]);
    const me = String(resolved.profile.id);
    if (!isUuid(reqId)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid request id", data: null }, cookieHeaders(resolved));
      return true;
    }
    const nextStatus = action === "accept" ? "accepted" : "rejected";
    const { data: updated, error } = await resolved.userClient
      .from("friendships")
      .update({ status: nextStatus, updated_at: new Date().toISOString() })
      .eq("id", reqId)
      .eq("receiver_id", me)
      .select("*")
      .maybeSingle();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    if (!updated) {
      sendJson(req, res, 404, { status: "error", message: "Friend request not found", data: null }, cookieHeaders(resolved));
      return true;
    }
    if (action === "accept" && pushNotification && updated.requester_id && String(updated.requester_id) !== me) {
      const sender = senderFromProfile(resolved.profile);
      await pushNotification(resolved.userClient, updated.requester_id, "FRIEND_REQUEST_ACCEPTED", {
        latest_sender: sender,
        senders: [sender],
        data: { total_count: 1 }
      });
    }
    sendJson(req, res, 200, { status: "success", message: "OK", data: updated }, cookieHeaders(resolved));
    return true;
  }

  const friendDeleteMatch = /^\/api\/friends\/([^/]+)$/.exec(pathname);
  if (friendDeleteMatch && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const targetId = decodeURIComponent(friendDeleteMatch[1]);
    const me = String(resolved.profile.id);
    if (!isUuid(targetId)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid id", data: null }, cookieHeaders(resolved));
      return true;
    }
    const { data: byId } = await resolved.userClient
      .from("friendships")
      .select("id,requester_id,receiver_id")
      .eq("id", targetId)
      .maybeSingle();
    if (byId && (String(byId.requester_id) === me || String(byId.receiver_id) === me)) {
      await resolved.userClient.from("friendships").delete().eq("id", targetId);
    } else {
      await resolved.userClient
        .from("friendships")
        .delete()
        .or(`and(requester_id.eq.${me},receiver_id.eq.${targetId}),and(requester_id.eq.${targetId},receiver_id.eq.${me})`);
    }
    sendJson(req, res, 200, { status: "success", message: "Deleted", data: null }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/private-chat/unread-count" && method === "GET") {
    const resolved = await resolveSession(req);
    if (!resolved) {
      sendJson(req, res, 200, { status: "success", message: "OK", data: { count: 0, unread_count: 0 } });
      return true;
    }
    const me = String(resolved.profile.id);
    const { data: convs } = await resolved.userClient
      .from("private_conversations")
      .select("id,user1_id,user2_id,user1_last_read_at,user2_last_read_at")
      .or(`user1_id.eq.${me},user2_id.eq.${me}`);

    let totalUnread = 0;
    for (const c of convs || []) {
      const myLastRead = String(c.user1_id) === me ? c.user1_last_read_at : c.user2_last_read_at;
      const { count } = await resolved.userClient
        .from("private_messages")
        .select("id", { count: "exact", head: true })
        .eq("conversation_id", c.id)
        .neq("sender_id", me)
        .eq("is_deleted", false)
        .gt("created_at", myLastRead || "1970-01-01T00:00:00Z");
      totalUnread += Number(count || 0);
    }

    sendJson(
      req,
      res,
      200,
      { status: "success", message: "OK", data: { count: totalUnread, unread_count: totalUnread } },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/private-chat/conversations" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const me = String(resolved.profile.id);
    const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 20) || 20));

    const { data: convs, error } = await resolved.userClient
      .from("private_conversations")
      .select("*")
      .or(`user1_id.eq.${me},user2_id.eq.${me}`)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("updated_at", { ascending: false });

    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const all = convs || [];
    const total = all.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit;
    const pageConvs = all.slice(start, start + limit);
    const partnerIds = pageConvs.map((c) => (String(c.user1_id) === me ? c.user2_id : c.user1_id));
    const profileMap = await fetchProfilesMap(resolved.userClient, partnerIds);

    const data = [];
    for (const c of pageConvs) {
      const pid = String(c.user1_id) === me ? String(c.user2_id) : String(c.user1_id);
      const myLastRead = String(c.user1_id) === me ? c.user1_last_read_at : c.user2_last_read_at;
      const { count } = await resolved.userClient
        .from("private_messages")
        .select("id", { count: "exact", head: true })
        .eq("conversation_id", c.id)
        .neq("sender_id", me)
        .eq("is_deleted", false)
        .gt("created_at", myLastRead || "1970-01-01T00:00:00Z");
      data.push({
        _id: c.id,
        partner: formatChatUser(profileMap.get(pid), pid),
        last_message: c.last_message_text || "",
        last_message_at: c.last_message_at || null,
        unread_count: Number(count || 0),
        updated_at: c.updated_at
      });
    }

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data,
        pagination: { current_page: page, total_pages: totalPages, total }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/private-chat/block" && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const me = String(resolved.profile.id);
    const page = Math.max(1, Number(url.searchParams.get("page") || 1) || 1);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 20) || 20));

    const { data: rows } = await resolved.userClient
      .from("user_blocks")
      .select("*")
      .eq("blocker_id", me)
      .order("created_at", { ascending: false });

    const all = rows || [];
    const total = all.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit;
    const sliced = all.slice(start, start + limit);
    const profileMap = await fetchProfilesMap(resolved.userClient, sliced.map((r) => r.blocked_id));
    const data = sliced.map((r) => ({
      _id: r.id,
      user: formatChatUser(profileMap.get(String(r.blocked_id)), String(r.blocked_id)),
      created_at: r.created_at
    }));

    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data,
        pagination: { current_page: page, total_pages: totalPages, total }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/private-chat/block" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const blockedId = String(body?.blocked_id || "").trim();
    const me = String(resolved.profile.id);
    if (!isUuid(blockedId) || blockedId === me) {
      sendJson(req, res, 400, { status: "error", message: "Invalid blocked_id", data: null }, cookieHeaders(resolved));
      return true;
    }
    const { data: row, error } = await resolved.userClient
      .from("user_blocks")
      .upsert(
        { blocker_id: me, blocked_id: blockedId },
        { onConflict: "blocker_id,blocked_id" }
      )
      .select("*")
      .single();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "Blocked", data: row }, cookieHeaders(resolved));
    return true;
  }

  const blockCheckMatch = /^\/api\/private-chat\/block\/check\/([^/]+)$/.exec(pathname);
  if (blockCheckMatch && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const otherId = decodeURIComponent(blockCheckMatch[1]);
    if (!isUuid(otherId)) {
      sendJson(
        req,
        res,
        200,
        { status: "success", message: "OK", data: { is_blocked: false, blocked_by_me: false, blocked_by_them: false } },
        cookieHeaders(resolved)
      );
      return true;
    }
    const status = await checkBlockPair(resolved.userClient, String(resolved.profile.id), otherId);
    sendJson(req, res, 200, { status: "success", message: "OK", data: status }, cookieHeaders(resolved));
    return true;
  }

  const unblockMatch = /^\/api\/private-chat\/block\/([^/]+)$/.exec(pathname);
  if (unblockMatch && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const otherId = decodeURIComponent(unblockMatch[1]);
    if (!isUuid(otherId)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid user id", data: null }, cookieHeaders(resolved));
      return true;
    }
    await resolved.userClient
      .from("user_blocks")
      .delete()
      .eq("blocker_id", resolved.profile.id)
      .eq("blocked_id", otherId);
    sendJson(req, res, 200, { status: "success", message: "Unblocked", data: null }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/private-chat" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const partnerId = String(body?.partner_id || "").trim();
    const me = String(resolved.profile.id);
    if (!isUuid(partnerId) || partnerId === me) {
      sendJson(req, res, 400, { status: "error", message: "Invalid partner_id", data: null }, cookieHeaders(resolved));
      return true;
    }

    const block = await checkBlockPair(resolved.userClient, me, partnerId);
    if (block.blocked_by_them) {
      sendJson(req, res, 403, { status: "error", message: "Blocked by user", data: null }, cookieHeaders(resolved));
      return true;
    }

    const [user1Id, user2Id] = sortPair(me, partnerId);
    let { data: conv } = await resolved.userClient
      .from("private_conversations")
      .select("*")
      .eq("user1_id", user1Id)
      .eq("user2_id", user2Id)
      .maybeSingle();

    if (!conv) {
      const { data: created, error } = await resolved.userClient
        .from("private_conversations")
        .insert({ user1_id: user1Id, user2_id: user2Id })
        .select("*")
        .single();
      if (error) {
        if (error.code === "23505") {
          const retry = await resolved.userClient
            .from("private_conversations")
            .select("*")
            .eq("user1_id", user1Id)
            .eq("user2_id", user2Id)
            .single();
          conv = retry.data;
        } else {
          sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
          return true;
        }
      } else {
        conv = created;
      }
    }

    const profileMap = await fetchProfilesMap(resolved.userClient, [partnerId]);
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          _id: conv.id,
          partner: formatChatUser(profileMap.get(partnerId), partnerId),
          last_message: conv.last_message_text || "",
          unread_count: 0,
          updated_at: conv.updated_at
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  if (pathname === "/api/private-chat/messages" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const convId = String(body?.conversation_id || "").trim();
    const text = String(body?.text || "").trim();
    const me = String(resolved.profile.id);
    if (!isUuid(convId)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid conversation_id", data: null }, cookieHeaders(resolved));
      return true;
    }
    if (!text || text.length > 2000) {
      sendJson(req, res, 400, { status: "error", message: "Message must be between 1 and 2000 characters", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: conv } = await resolved.userClient
      .from("private_conversations")
      .select("*")
      .eq("id", convId)
      .maybeSingle();

    if (!conv || (String(conv.user1_id) !== me && String(conv.user2_id) !== me)) {
      sendJson(req, res, 404, { status: "error", message: "Conversation not found", data: null }, cookieHeaders(resolved));
      return true;
    }

    const partnerId = String(conv.user1_id) === me ? String(conv.user2_id) : String(conv.user1_id);
    const block = await checkBlockPair(resolved.userClient, me, partnerId);
    if (block.is_blocked) {
      sendJson(req, res, 403, { status: "error", message: "Cannot send message because user is blocked", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: msg, error } = await resolved.userClient
      .from("private_messages")
      .insert({
        conversation_id: convId,
        sender_id: me,
        text
      })
      .select("*")
      .single();

    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const nowIso = msg.created_at || new Date().toISOString();
    const convUpdate = {
      last_message_text: text.slice(0, 200),
      last_message_at: nowIso,
      updated_at: nowIso
    };
    if (String(conv.user1_id) === me) {
      convUpdate.user1_last_read_at = nowIso;
    } else {
      convUpdate.user2_last_read_at = nowIso;
    }
    await resolved.userClient.from("private_conversations").update(convUpdate).eq("id", convId);

    if (pushNotification && partnerId !== me) {
      const sender = senderFromProfile(resolved.profile);
      await pushNotification(resolved.userClient, partnerId, "PRIVATE_MESSAGE", {
        latest_sender: sender,
        senders: [sender],
        conversation_id: convId,
        data: { total_count: 1, conversation_id: convId }
      });
    }

    sendJson(req, res, 201, { status: "success", message: "OK", data: formatPrivateMessage(msg) }, cookieHeaders(resolved));
    return true;
  }

  const deletePrivateMsgMatch = /^\/api\/private-chat\/messages\/([^/]+)$/.exec(pathname);
  if (deletePrivateMsgMatch && method === "DELETE") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const msgId = decodeURIComponent(deletePrivateMsgMatch[1]);
    if (!isUuid(msgId)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid message id", data: null }, cookieHeaders(resolved));
      return true;
    }
    const { data: updated, error } = await resolved.userClient
      .from("private_messages")
      .update({ is_deleted: true, text: "" })
      .eq("id", msgId)
      .eq("sender_id", resolved.profile.id)
      .select("*")
      .maybeSingle();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    if (!updated) {
      sendJson(req, res, 404, { status: "error", message: "Message not found", data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 200, { status: "success", message: "Deleted", data: formatPrivateMessage(updated) }, cookieHeaders(resolved));
    return true;
  }

  const convMessagesMatch = /^\/api\/private-chat\/([^/]+)\/messages$/.exec(pathname);
  if (convMessagesMatch && method === "GET") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const convId = decodeURIComponent(convMessagesMatch[1]);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") || 20) || 20));
    const before = String(url.searchParams.get("before") || "").trim();
    const me = String(resolved.profile.id);
    if (!isUuid(convId)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid conversation id", data: null }, cookieHeaders(resolved));
      return true;
    }

    const { data: conv } = await resolved.userClient
      .from("private_conversations")
      .select("id,user1_id,user2_id")
      .eq("id", convId)
      .maybeSingle();

    if (!conv || (String(conv.user1_id) !== me && String(conv.user2_id) !== me)) {
      sendJson(req, res, 404, { status: "error", message: "Conversation not found", data: null }, cookieHeaders(resolved));
      return true;
    }

    let query = resolved.userClient
      .from("private_messages")
      .select("*")
      .eq("conversation_id", convId)
      .order("created_at", { ascending: false })
      .limit(limit + 1);

    if (before && isUuid(before)) {
      const { data: cursorRow } = await resolved.userClient
        .from("private_messages")
        .select("created_at")
        .eq("id", before)
        .eq("conversation_id", convId)
        .maybeSingle();
      if (cursorRow?.created_at) {
        query = query.lt("created_at", cursorRow.created_at);
      }
    }

    const { data: rows, error } = await query;
    if (error) {
      sendJson(req, res, 500, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }

    const all = rows || [];
    const hasMore = all.length > limit;
    const sliced = all.slice(0, limit);
    sendJson(
      req,
      res,
      200,
      {
        status: "success",
        message: "OK",
        data: {
          messages: sliced.map(formatPrivateMessage),
          hasMore
        }
      },
      cookieHeaders(resolved)
    );
    return true;
  }

  const readMatch = /^\/api\/private-chat\/([^/]+)\/read$/.exec(pathname);
  if (readMatch && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const convId = decodeURIComponent(readMatch[1]);
    const me = String(resolved.profile.id);
    if (!isUuid(convId)) {
      sendJson(req, res, 400, { status: "error", message: "Invalid conversation id", data: null }, cookieHeaders(resolved));
      return true;
    }
    const { data: conv } = await resolved.userClient
      .from("private_conversations")
      .select("id,user1_id,user2_id,last_message_at")
      .eq("id", convId)
      .maybeSingle();
    if (!conv || (String(conv.user1_id) !== me && String(conv.user2_id) !== me)) {
      sendJson(req, res, 404, { status: "error", message: "Conversation not found", data: null }, cookieHeaders(resolved));
      return true;
    }
    const { data: latestMsg } = await resolved.userClient
      .from("private_messages")
      .select("created_at")
      .eq("conversation_id", convId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const candidates = [new Date().toISOString(), conv.last_message_at, latestMsg?.created_at].filter(Boolean);
    let readAt = candidates[0];
    let maxMs = Date.parse(readAt) || 0;
    for (const ts of candidates) {
      const ms = Date.parse(ts) || 0;
      if (ms > maxMs || (ms === maxMs && String(ts).length > String(readAt).length)) {
        maxMs = ms;
        readAt = ts;
      }
    }
    const updateCol = String(conv.user1_id) === me ? { user1_last_read_at: readAt } : { user2_last_read_at: readAt };
    await resolved.userClient.from("private_conversations").update(updateCol).eq("id", convId);
    sendJson(req, res, 200, { status: "success", message: "OK", data: { read: true } }, cookieHeaders(resolved));
    return true;
  }

  if (pathname === "/api/posts/reports" && method === "POST") {
    const resolved = await requireAuth(req, res);
    if (!resolved) return true;
    const body = await parseJsonBody(req);
    const targetId = String(body?.target_id || "").trim();
    const targetType = String(body?.target_type || "message").trim();
    const description = String(body?.description || "").trim().slice(0, 1000);
    if (!targetId) {
      sendJson(req, res, 400, { status: "error", message: "target_id is required", data: null }, cookieHeaders(resolved));
      return true;
    }
    const { data: inserted, error } = await resolved.userClient
      .from("content_reports")
      .insert({
        reporter_id: resolved.profile.id,
        target_id: targetId,
        target_type: targetType,
        description
      })
      .select("id")
      .single();
    if (error) {
      sendJson(req, res, 400, { status: "error", message: error.message, data: null }, cookieHeaders(resolved));
      return true;
    }
    sendJson(req, res, 201, { status: "success", message: "Report submitted", data: { id: inserted.id } }, cookieHeaders(resolved));
    return true;
  }

  return false;
}
