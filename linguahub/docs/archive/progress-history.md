# Lịch sử Tiến Độ Dự Án TuanDat English (Archive)

Tài liệu lưu trữ chi tiết toàn bộ các hạng mục đã hoàn thành và danh sách file đã chỉnh sửa qua từng giai đoạn. Xem trạng thái hiện tại, quyết định kỹ thuật cốt lõi và kế hoạch tiếp theo tại [PROGRESS.md](../../PROGRESS.md).

---

## 1. Bộ nhận diện & Tài nguyên tĩnh (`TuanDat`)

### Hình ảnh & Biểu tượng
Thiết lập đồng bộ icon, favicon, logo và mascot chim cánh cụt cho `TuanDat`:
- `public/assets/images/penguin-mascot.png` (mascot cho trang dictation & community)
- `public/favicon.ico`, `public/favicon/96x96.png`
- `public/assets/images/favicon/16x16.png`, `32x32.png`, `96x96.png`, `apple-touch-icon.png`, `favicon.ico`, `favicon.svg`, `logo.png`
- `public/assets/images/logo.png`, `logo-header.png`, `logo-footer.png`
- `public/assets/assets/logo.png`

### Mã nguồn & JS chunks
- [lib/rewrite.mjs](../../lib/rewrite.mjs):
  - Thay thế SVG logo inline bằng `<svg><image href="/assets/images/favicon/logo.png" .../></svg>`.
  - Dùng regex trong `rewriteBody` để gắn `?v=tuandat13` cho mọi thuộc tính `src="/_next/static/...js"` và `href="/_next/static/...css"`.
- [public/_next/static/chunks/main-0f4aa6f53e4508ff.js](../../public/_next/static/chunks/main-0f4aa6f53e4508ff.js): Cập nhật `getDeploymentIdQueryOrEmptyString()` trả về `"?v=tuandat13"` để Next.js route loader tải các chunk kèm query string mới.
- [public/_next/static/chunks/webpack-54d8d60c88d47f24.js](../../public/_next/static/chunks/webpack-54d8d60c88d47f24.js): Cập nhật `__webpack_require__.u` nối thêm `"?v=tuandat13"` cho mọi dynamic chunk.
- [public/_next/static/chunks/pages/_app-19a95d9017bc66c2.js](../../public/_next/static/chunks/pages/_app-19a95d9017bc66c2.js): Cập nhật component logo `t.Z` sang ảnh `/assets/images/favicon/logo.png`.
- [public/_next/static/chunks/pages/lessons/dictation/[lessonSlug]-95806c9eee963a67.js](../../public/_next/static/chunks/pages/lessons/dictation/%5BlessonSlug%5D-95806c9eee963a67.js): Thay `RiveAnimation` bằng `<img src="/assets/images/penguin-mascot.png" ...>`.
- [public/_next/static/chunks/pages/community-8dbbfaf0fe11f4d4.js](../../public/_next/static/chunks/pages/community-8dbbfaf0fe11f4d4.js): Hiển thị mascot chim cánh cụt `<img src="/assets/images/penguin-mascot.png" alt="TuanDat" ...>`.

## 2. Cấu hình Server & Cache

- [server.mjs](../../server.mjs):
  - `cachePolicy()` trả về `MUTABLE_CACHE` (`"no-cache"`) cho toàn bộ file để trình duyệt luôn kiểm tra bản mới.
  - Khởi chạy server bằng `node server.mjs --port=4173` trong thư mục `tuandat-english`.

## 3. Dọn giao diện phụ thuộc ngoài

- **Banner tải app (`AppBanner`) & thanh chia sẻ nổi (`ShareBar`)**:
  - [public/_next/static/chunks/7963-07d6ff3cd7352ba9.js](../../public/_next/static/chunks/7963-07d6ff3cd7352ba9.js): Vô hiệu hóa `AppBanner` và `ShareBar` (`()=>null`); xóa nút mạng xã hội trên header.
  - [public/_next/static/chunks/8874-b7741a5847b900ff.js](../../public/_next/static/chunks/8874-b7741a5847b900ff.js): Vô hiệu hóa `AppBanner` và `ShareBar` (`()=>null`); xóa mục tải app và dãy icon mạng xã hội ở footer; đặt thương hiệu `TuanDat`.
  - [public/_next/static/chunks/1594.980da426ab3ce945.js](../../public/_next/static/chunks/1594.980da426ab3ce945.js), [5220.875b4e60b4f9d9ea.js](../../public/_next/static/chunks/5220.875b4e60b4f9d9ea.js), [6197.4a604b8d99bc45fe.js](../../public/_next/static/chunks/6197.4a604b8d99bc45fe.js): Trả `null` cho banner/share bar.
- **Các trang thành phần**:
  - Ẩn khối tải app, liên kết mạng xã hội ngoài trên trang chủ, `about-us`, `community`, `authors`, `advisors`, `link`.
  - Đồng bộ bộ lọc `stripExternalHtmlBlocks(text)` trong [lib/rewrite.mjs](../../lib/rewrite.mjs).

## 4. Chế độ Miễn phí 100%

- **Server & API ([server.mjs](../../server.mjs), [lib/rewrite.mjs](../../lib/rewrite.mjs), `public/api/*`)**:
  - Chặn và redirect (`302` về `/`, và trả `__N_REDIRECT` cho `_next/data`) đối với `/pricing`, `/checkout`, `/activation`, `/affiliate` (kể cả prefix ngôn ngữ như `/vi/...`).
  - Các API thanh toán/gói/giới thiệu (`/api/prices`, `/api/promo/active`, `/api/affiliate`, `/api/orders`, `/api/payment`, `/api/activation`) trả `{"data":[]}`.
  - Chuẩn hóa `"is_pro":true` -> `"is_pro":false`, `"is_free":false` -> `"is_free":true` trong `lib/rewrite.mjs` và `public/api/lessons.*.json`.
- **Frontend & Chunks**:
  - Ép `isPremium` trong `AuthProvider` luôn là `true`, vô hiệu hóa `CheckoutModal`, `PremiumRequiredModal`, `ThankYouModal`, `EventPromoModal`, `GoogleAdsLoader`, `ProBadge`, `QuotaWidget`, vương miện Pro và các kiểm tra giới hạn Free/Pro.
  - Hợp nhất hạn mức trong `getVocabularyLimits` và `Ub` (`10` bộ, `250` nhóm, `8e3` thẻ, `5e3` mục).

## 5. Backend Supabase PostgreSQL & Xác thực Email

- **Supabase PostgreSQL Schema & RLS (Project ref `kzbostitltwpeddpfhqo`)**:
  - Khởi tạo 8 bảng (`public.profiles`, `public.public_profiles`, `public.usernames`, `public.vocabulary_reviews`, `public.vocabulary_decks`, `public.sentence_notes`, `public.purchased_items`, `public.notifications`), khóa ngoại kèm index, trigger `private.sync_public_profile()`, và bật RLS đầy đủ.
- **Backend Auth & PostgreSQL ([lib/supabase.mjs](../../lib/supabase.mjs), [lib/auth-backend.mjs](../../lib/auth-backend.mjs), [server.mjs](../../server.mjs))**:
  - Nạp biến môi trường từ `tuandat-english/.env` (`.env.example` làm mẫu).
  - Hỗ trợ Supabase Auth Email OTP / Magic Link (`send-otp`, `verify-otp`, `verify-link` hỗ trợ `access_token` / `token_hash` / `pkce_...`, `session` / `me` kèm `refreshSessionCoalesced()`, `logout`) và đầy đủ API hồ sơ, ví kim cương, streak, cấp độ, tiến độ bài học, từ vựng, ghi chú câu, shop vật phẩm, nhiệm vụ và thông báo.
- **Kiểm thử & Vá lỗi**:
  - Vượt qua `node --check`, 16/16 test API xác thực, kiểm thử UI `/login`, `LoginModal`, end-to-end Email OTP với Gmail, và kiểm thử trình duyệt trên `/vi/shadowing`, `/vi/dictation`, `/vi/topics`, `/vi/community-lessons` (`0` lỗi console).

## 6. Hoàn thiện Dự án Độc lập `tuandat-english` (`2026-11-15`)

- Đổi tên thư mục dự án, `package.json`, `package-lock.json`, và thông điệp server sang `tuandat-english` (`TuanDat English`).
- Gỡ bỏ các script và module đồng bộ/fallback bên ngoài; làm sạch toàn bộ dữ liệu tĩnh HTML, JS chunks, API JSON và tài liệu để dự án vận hành hoàn toàn độc lập.

## 7. Gỡ bỏ quảng cáo Baolingo (`2026-11-15`)

- [public/_next/static/chunks/pages/dashboard-2e4aff35c224b098.js](../../public/_next/static/chunks/pages/dashboard-2e4aff35c224b098.js): Gỡ `BaolingoCard`, dữ liệu Lottie kèm theo và khung `<div class="w-full lg+:w-[620px] lg+:flex-shrink-0">` trong `DashboardPage`.
- [public/dashboard.html](../../public/dashboard.html), [public/vi/dashboard.html](../../public/vi/dashboard.html), [public/missions.html](../../public/missions.html), [public/vi/missions.html](../../public/vi/missions.html), [public/profile.html](../../public/profile.html), [public/vi/profile.html](../../public/vi/profile.html): Xóa khối HTML SSR quảng cáo `https://baolingo.app/` và chuỗi khóa dịch `baolingo` trong `__NEXT_DATA__`.
- [lib/rewrite.mjs](../../lib/rewrite.mjs): Bổ sung lọc khối quảng cáo `https://baolingo.app/` trong `stripExternalHtmlBlocks()` và nâng cache-busting lên `?v=tuandat14` đồng bộ với [main-0f4aa6f53e4508ff.js](../../public/_next/static/chunks/main-0f4aa6f53e4508ff.js) và [webpack-54d8d60c88d47f24.js](../../public/_next/static/chunks/webpack-54d8d60c88d47f24.js).
## 8. Gỡ nút Mua Streak Freeze & Huy hiệu Kim cương trên Header (`2026-11-30`)

- [public/_next/static/chunks/pages/dashboard-2e4aff35c224b098.js](../../public/_next/static/chunks/pages/dashboard-2e4aff35c224b098.js) (`StreakHeader`), [public/_next/static/chunks/3480-3c37c1ac30021006.js](../../public/_next/static/chunks/3480-3c37c1ac30021006.js) (`StreakPopoverContent`), và `public/**/dashboard.html` SSR: Gỡ nút `MUA` / `Mua` khỏi khung `Streak freeze`.
- [public/_next/static/chunks/7963-07d6ff3cd7352ba9.js](../../public/_next/static/chunks/7963-07d6ff3cd7352ba9.js) (`AppHeader`) và [public/_next/static/chunks/8874-b7741a5847b900ff.js](../../public/_next/static/chunks/8874-b7741a5847b900ff.js) (`Header` + menu user): Gỡ huy hiệu số kim cương (`💎`) khỏi thanh điều hướng.
- [lib/rewrite.mjs](../../lib/rewrite.mjs), [main-0f4aa6f53e4508ff.js](../../public/_next/static/chunks/main-0f4aa6f53e4508ff.js), [webpack-54d8d60c88d47f24.js](../../public/_next/static/chunks/webpack-54d8d60c88d47f24.js): Nâng cache-busting lên `?v=tuandat15`.

## 9. Nâng cấp Backend Trang chủ (`2026-11-30`)

- **Migration Supabase `add_dashboard_activity_and_srs_tables` (project `kzbostitltwpeddpfhqo`)**:
  - Tạo thêm 3 bảng với index và chính sách RLS theo JWT người dùng: `public.daily_activity`, `public.vocab_learning_progress`, `public.sentence_reviews`.
- **XP, Level, Streak & Heatmap ([lib/dashboard-backend.mjs](../../lib/dashboard-backend.mjs), [lib/auth-backend.mjs](../../lib/auth-backend.mjs))**:
  - Thêm `computeLevelMetrics()` và cập nhật `buildLevelState()` trả đầy đủ `xp_to_next_level`, `progress_pct`, `is_max`, `total_xp` khớp giao diện dashboard; chuẩn hóa `GET /api/level/milestones` và `GET /api/streak/milestones` theo format `{ milestones: [...], status }` kèm `pending_milestone_count`.
  - Cộng XP và ghi nhận `daily_activity` khi điểm danh (`+25 XP`), hoàn thành nhiệm vụ (`+50 XP`), nộp câu (`+10 XP`), hoàn thành bài học (`+50 XP`), ôn từ vựng (`+10 XP`) và heartbeat thời gian học.
  - Nâng cấp `GET /api/streak/calendar` trả `days[]` 90 ngày từ `daily_activity` kết hợp `checkin_dates`.
- **Ôn tập nhanh & Nhiệm vụ ngày tự động**:
  - Hỗ trợ giải mã JWT payload từ `handleProtect` qua `decodeProtectedPayload()` cho `POST /api/sentences/submit`, `/api/sentences/submit-shadowing`, `/api/lessons/complete`, `/api/sentences/review/submit*`; lưu câu sai vào `sentence_reviews` và tự động đánh dấu hoàn thành nhiệm vụ ngày tương ứng.
  - Triển khai SRS SM-2 cho từ vựng (`/api/learning-vocabulary/stats`, `/enc/due`, `/cards/due` có trường `count`, `/submit`, `/session/start|current|history`, `/card/:id`, `/deck/:id`, `/cards/remove`, `/cards/reset`) và đồng bộ từ vựng đã lưu từ `/api/user/vocabulary-review`.
- **Bảng xếp hạng thật trên Supabase**:
  - Triển khai `GET /api/leaderboard/home` (`weekly`/`monthly`, `active_time`/`diamonds_earned`) và `GET /api/leaderboard/monthly` tổng hợp trực tiếp từ `daily_activity` và `public_profiles` kèm `user_rank`, `user_total`.
- **Kiểm thử & Dọn dẹp**:
  - Đạt `node --check`, `npm run verify` (`6301` route, `app 289/289`) và test unit + HTTP thực tế trên server cục bộ; dọn sạch file tạm sau khi chạy.
- **Bổ sung trang đích từ trang chủ & bài học nổi bật (`2026-11-30`)**:
  - Đồng bộ lại thư mục `_next/data` và `548` tệp media trong `public/assets/assets/` cho worktree.
  - [lib/dashboard-backend.mjs](../../lib/dashboard-backend.mjs): `GET /api/lessons/daily` chỉ trả các bài học có sẵn dữ liệu `_next/data` (10 bài: 4 YouTube + 6 audio); `GET /api/missions/feed` lấy hoạt động học viên thật từ `daily_activity` + `public_profiles`; bổ sung `GET /api/friends/status/*`.
  - [lib/auth-backend.mjs](../../lib/auth-backend.mjs): Cập nhật `POST /api/missions/*/submit` hỗ trợ `multipart/form-data` cho shadowing, cộng `+15 XP` và ghi `daily_activity`.
  - [server.mjs](../../server.mjs): Bổ sung SSR fallback động cho `/lessons/dictation/[slug]`, redirect `/lessons/shadowing/[slug]` sang dictation, fallback `_next/data` đa ngôn ngữ và fallback `/profile/[id]`.
  - Seed `12` học viên mẫu và dữ liệu học tập/ôn tập cho `Datcline3` trên Supabase; kiểm tra 10/10 bài học nổi bật và toàn bộ trang đích (`/vi/dashboard`, `/vi/missions`, `/vi/review`, `/vi/vocabulary/review`, `/vi/leaderboard`, `/vi/profile/minhanh_ielts`, `/vi/topics`, `/vi/dictation`, `/vi/shadowing`) trả `HTTP 200`.

## Giai đoạn 2026-12-01 — Đổi tên dự án sang LinguaHub
- Đổi tên thư mục dự án từ `tuandat-english` sang `linguahub`, cập nhật `.gitignore`, `README.md`, `package.json`, `server.mjs`, `lib/auth-backend.mjs`, `lib/rewrite.mjs` (`?v=linguahub1`).
- Tạo bộ logo/favicon mới (chữ `L` trắng trên nền xanh dương `#1D63ED` bo góc) cho toàn bộ kích thước PNG (`16`, `32`, `96`, `160`, `180`, `512`), `favicon.ico` và `favicon.svg`.
- Thay thế đồng bộ thương hiệu `TuanDat` -> `LinguaHub` trên toàn bộ `.html`, `.json`, `.js` trong `public/` và xác minh bằng `npm run verify`.


## Giai đoạn: Hoàn thiện 100% Backend & Runtime cho Shadowing, Truyện chêm và Chat (`2026-12-19`)

- **Migration Supabase (`add_stories_chat_friends_tables`)** trên project `kzbostitltwpeddpfhqo`:
  - Tạo 10 bảng mới kèm index và RLS đầy đủ (`(select auth.uid())`, `TO authenticated`/`TO anon`, `UPDATE` có cả `USING` và `WITH CHECK`): `story_stats`, `story_favorites`, `story_progress`, `community_chat_messages`, `community_chat_bans`, `friendships`, `private_conversations`, `private_messages`, `user_blocks`, `content_reports`.
  - Tạo trigger `private.sync_story_favorite_count()` đồng bộ `story_stats.favorite_count` tự động từ `story_favorites`.
  - Tạo RPC `public.increment_story_view(p_story_id text)` (`SECURITY DEFINER`, `SET search_path = ''`, grant `anon`/`authenticated`).
  - Advisors (`get_issues`): `0` lỗi `critical`, `0` `auth_rls_initplan` và `0` `unindexed_foreign_keys` trên 10 bảng mới.
- **Truyện chêm (`lib/stories-catalog.json`, `lib/stories-backend.mjs`)**:
  - Giải mã 63 truyện trong `public/_next/data/5yvq-OgoPecVqxR6LR8-B/vi/stories/*.json` thành `lib/stories-catalog.json` (222.975 bytes).
  - Triển khai đầy đủ API: `GET /api/stories` (lọc `level`, `collection`, `q`, `sort=popular|new`, phân trang), `GET /api/stories/favorites`, `GET /api/stories/:id/related`, `POST|GET /api/stories/:id/view`, `GET|POST /api/stories/:id/favorite`, `GET|PUT /api/stories/:id/progress` (thưởng `40 XP` + `15 💎` khi hoàn thành lần đầu), kết hợp bình luận sẵn có ở `lib/listening-backend.mjs` (`/api/stories/:id/comments`).
- **Chat & Bạn bè (`lib/chat-backend.mjs`)**:
  - Community Chat: `GET|POST /api/community-chat`, `PATCH /api/community-chat/:id/hide|unhide`, `POST /api/community-chat/ban|unban/:uid`.
  - Friends: `GET /api/friends`, `GET /api/friends/requests/incoming`, `GET /api/friends/search`, `GET /api/friends/status/:targetId`, `POST /api/friends/request`, `POST /api/friends/accept|reject/:requestId`, `DELETE /api/friends/:id`.
  - Private Chat / Block / Report: `POST /api/private-chat`, `GET /api/private-chat/conversations`, `GET /api/private-chat/:id/messages`, `POST /api/private-chat/messages`, `POST /api/private-chat/:id/read` (chống lệch đồng hồ client/DB bằng cách chọn mốc thời gian lớn nhất giữa `now()`, `last_message_at`, và `private_messages.created_at` mới nhất), `DELETE /api/private-chat/messages/:msgId` (xóa mềm), `GET /api/private-chat/unread-count`, `GET|POST /api/private-chat/block`, `GET /api/private-chat/block/check/:uid`, `DELETE /api/private-chat/block/:uid`, `POST /api/posts/reports`.
  - Gỡ bỏ các stub cũ trong `lib/auth-backend.mjs` và `lib/dashboard-backend.mjs`.
- **Shadowing (`public/_next/static/chunks/pages/lessons/shadowing/[lessonSlug]-6145dffb9c1279a2.js`, `server.mjs`, `worker.mjs`, `lib/auth-backend.mjs`, `lib/dashboard-backend.mjs`)**:
  - Tách độc lập tiến độ Shadowing và Dictation (`completed_sentences["shadowing:" + lessonId]`, `lesson_progress.type`, lọc `?type=shadowing|dictation` ở `/api/user/completed-sentences/:lessonId` và `/api/lessons/progress`, tính trung bình `stats.shadowing_stats.average_score`).
  - Gỡ bỏ redirect `302` / `__N_REDIRECT` ở `server.mjs` và `worker.mjs`, bổ sung `sendDynamicShadowingPage` nạp thêm chunk `2260-8606587551610c04.js` và trang `pages/lessons/shadowing/[lessonSlug]-6145dffb9c1279a2.js` dùng trực tiếp module webpack sẵn có (`58102.tA` + `52122.ow`, `97398.j`, `59338.mB`, `44774.J`, `1621.A`, `79617._`, `91777.x`, `75277.F`, `77383.{e4,Cr,xj}`).
  - Hỗ trợ ghi âm `MediaRecorder` + nhận diện giọng nói Web Speech API, fallback nhập transcript thủ công để chấm điểm `compareWords` + `ScoreArc` trên mọi trình duyệt.
- **Kết quả kiểm thử & Dọn dẹp**:
  - `node --check` pass `7/7` file JS/MJS.
  - Public/SSR suite (`http://127.0.0.1:4188`): `19/19` pass.
  - E2E 2-user JWT suite: `45/45` pass (đã sửa lỗi lệch đồng hồ ở `POST /api/private-chat/:id/read`, xác nhận `unread_count` giảm `1 -> 0`).
  - Kiểm thử trình duyệt thật (5 trang): `/vi/shadowing`, `/vi/lessons/shadowing/kikis-delivery-service-official-english-trailer` (không redirect, chấm thử `100` điểm + 10 chip xanh lá), `/vi/stories` (63 truyện, lọc `A1` -> 11, tìm `Cinderella` -> 1), `/vi/stories/cinderella` (audio bar, nút Lưu `78`, bình luận), `/vi/chat` (tab Chat cộng đồng & Bạn bè, hiển thị tin nhắn thật từ Supabase). Ghi nhận React hydration error `#418`/`#423` sẵn có từ `stripExternalHtmlBlocks()` trên cả các trang tĩnh cũ.
  - Đã dừng server test và xóa sạch 2 user test (`e2e.alpha@linguahub.local`, `e2e.beta@linguahub.local`) cùng toàn bộ dữ liệu test trong Supabase.


## Giai đoạn: Sửa triệt để lỗi đáp án lặp cứng trên bài học Dictation/Shadowing (`2026-12-19`)

- **Nguyên nhân gốc**: `public/_next/data/5yvq-OgoPecVqxR6LR8-B/{vi,en}/lessons/dictation/` chỉ có `12` bài tĩnh; `212` bài còn lại gọi `fetchYoutubeLessonData()` ở [lib/listening-backend.mjs](./lib/listening-backend.mjs), nơi parser XML cũ chỉ đọc `<text start dur>` nên không parse được `timedtext format="3"` (`<p t d><s>`) của YouTube và rơi vào `buildFallbackSentences()` (`"Welcome to today's English listening lesson..."`).
- **Sửa code (`lib/listening-backend.mjs`, `lib/lesson-transcripts.json`)**:
  - Thêm `fetchYoutubeCaptionsInnertube(videoId)` (ưu tiên `ANDROID 20.10.38`, fallback `IOS 20.10.4`), tải `&fmt=json3` trước rồi fallback `srv3` XML.
  - Nâng cấp `parseJson3Captions()`, `parseXmlCaptions()` (hỗ trợ cả `<text>` và `<p t d><s>`), `trimOverlappingEvents()` và `mergeCaptionSegments()` (lọc tag `[Music]`/`[Applause]`/`[Laughter]`/`♪`, cắt chồng lấn ASR, ngắt câu tự nhiên).
  - Ngừng cache kết quả fallback vào `youtubeCache`.
  - Bake sẵn `184/212` transcript thật vào `lib/lesson-transcripts.json` (`821 KB` JSON, tổng upload Worker `2244.77 KiB / gzip 523.14 KiB`), đồng bộ `resolvedUrl` theo `baked.videoId` để video khớp chính xác lời thoại (kết hợp `12` bài tĩnh = `196/224` bài có lời thoại thật tức thì không tốn mạng runtime).
  - `28` bài còn lại hiện chưa có phụ đề tiếng Anh từ video gốc trên YouTube (để lại danh sách trong log kiểm tra, vẫn hoạt động qua fallback runtime khi YouTube bổ sung hoặc thay URL).
- **Deploy**: commit `3508cc5` (parser fix, run `50504535511` pass `23s`) + commit bake `lib/lesson-transcripts.json`.

## Giai đoạn: Gỡ bỏ 28 bài thiếu phụ đề tiếng Anh để đạt 196/196 bài có transcript thật (`2026-12-19`)

- **Lý do**: Endpoint `/api/timedtext` của YouTube trả HTTP `429` (`Sorry...`) theo IP hiện tại khi tải phụ đề mới cho video thay thế; theo yêu cầu người dùng đã gỡ toàn bộ `28` bài thiếu phụ đề thay vì để fallback.
- **Sửa code ([lib/listening-backend.mjs](../../lib/listening-backend.mjs))**:
  - `pickCaptionTrack()` chỉ chọn track tiếng Anh (`en` / `en-*`), bỏ fallback `tracks[0]`.
  - `parseJson3Captions()` nối `ev.segs` bằng `""` và `cleanCaptionText()` lọc ký tự `>>` để tránh lỗi tách chữ cái (`W EL CO ME`).
  - `GET /api/community-lessons/:id/transcript` ưu tiên phục vụ transcript đã bake trong `lib/lesson-transcripts.json`; gỡ hằng số và nhánh mẫu chết `COMMUNITY_SAMPLE_TRANSCRIPT_REL` (`6af5b5a6e6005c9297174b49`).
- **Dọn dữ liệu đồng bộ**:
  - Cập nhật `51` file catalog JSON (`dictation.json`, `shadowing.json`, `topics.json`), `51` file catalog SSR HTML (`__NEXT_DATA__`), `83` file community tags/channels JSON, `13` file community tags/channels HTML, `public/api/community-lessons.9af3409c48.json` (bỏ `2` bài -> `22`), `public/api/community-lessons/shorts.6e77243a98.json` (bỏ `1` bài -> `9`), và `lib/lesson-media-map.json` (bỏ `23` key -> `151`).
  - Tự động loại bỏ chủ đề rỗng `voa-learning-english` (`categories` và `beginner`).
- **Kiểm thử**:
  - `node --check` pass `3/3` (`listening-backend.mjs`, `server.mjs`, `worker.mjs`).
  - Audit toàn bộ catalog: `196` bài duy nhất (`170` catalog + `22` community + `9` shorts có giao thoa), `12` bài tĩnh + `184` bài bake = **`196/196` (0 thiếu)**, `0` chủ đề rỗng, `0` slug đã gỡ còn sót trong file tracked dưới `public/` và `lib/`.
  - HTTP local (`127.0.0.1:4189`): `/vi/dictation`, `/vi/shadowing`, `/vi/topics`, `/vi/community-lessons`, `/api/lessons` (`170`), `/api/community-lessons` (`22`), `/api/community-lessons/shorts` (`9`), bài bake & bài tĩnh đều `200`; bài đã gỡ `/vi/lessons/dictation/love-mom` trả `404`.
  - `npx wrangler deploy --dry-run`: `Total Upload: 2244.46 KiB / gzip: 522.55 KiB`.
- **Ghi nhận tồn đọng riêng**: `4` bài đã bake trước đó có chất lượng phụ đề lỗi (phát hiện khi audit: `consonant-21-j` tiếng Hindi, `day-what-day-is-it-today-its-wednesday-easy-dialogue-english-video-for-kids` ASR Tây Ban Nha, `rescue-your-st-patricks-day-leftovers` 1 từ `"For"`, `elon-s-bombshell-lawsuit-against-openai` lỗi tách chữ cái) cần làm mới khi IP hết giới hạn 429.

## Giai đoạn: Gỡ bỏ mục Luyện nói, Luyện thi TOEIC và Luyện thi IELTS (`2026-12-19`)

- **UI JS chunks (giữ nguyên Shadowing `/shadowing`)**:
  - `7963-07d6ff3cd7352ba9.js`: gỡ `/practice-english-speaking`, `/exams/toeic`, `/exams/ielts` khỏi sidebar app.
  - `8874-b7741a5847b900ff.js`: gỡ `speaking`, `examsIelts`, `examsToeic` khỏi header (`eL`), dropdown (`eG`) và footer.
  - `pages/index-1ae47188658f8d74.js`: gỡ 3 card `community` (`/practice-english-speaking`), `examsIelts`, `examsToeic` (giữ card `speaking` trỏ `/shadowing`).
  - `8936-3a34213d72055cff.js`, `pages/games-bc57c5c30d550366.js`, `pages/vocabulary-5457c05b047fa177.js`: gỡ liên kết liên quan tới `speaking` / `examsToeic` / `examsIelts`.
- **SSR & Cache-busting**:
  - [lib/rewrite.mjs](../../lib/rewrite.mjs): lọc bỏ wrapper `<div class="relative">`, `<li>` và `<a>` trỏ tới `/practice-english-speaking`, `/exams/toeic`, `/exams/ielts` trong `stripExternalHtmlBlocks()`; nâng `?v=linguahub2` -> `?v=linguahub3` đồng bộ với `main-0f4aa6f53e4508ff.js` và `webpack-54d8d60c88d47f24.js`.
- **Route blocking**:
  - [server.mjs](../../server.mjs) & [worker.mjs](../../worker.mjs): thêm `BLOCKED_FEATURE_PAGE_RE` (redirect `302 -> /`) và `BLOCKED_FEATURE_DATA_RE` (trả `200` kèm `__N_REDIRECT: "/"` cho `_next/data`).
- **Kiểm thử**:
  - `node --check` pass `11/11` file JS/MJS đã sửa.
  - HTTP local (`127.0.0.1:4189`): `18/18` pass (`7/7` trang chính trả `200`, `?v=linguahub3`, giữ `/shadowing`, `0` `href` trỏ tới 3 mục đã gỡ; `8/8` URL bị chặn redirect `302 -> /`; `3/3` `_next/data` trả `__N_REDIRECT: "/"`).
  - `npx wrangler deploy --dry-run`: `Total Upload: 2245.43 KiB / gzip: 522.69 KiB`.

## Giai đoạn: Backend PostgreSQL thật & loại bỏ dữ liệu mock cho Vocabulary (`2026-12-19`)

- **Supabase Migration (`add_vocabulary_backend_tables` trên `kzbostitltwpeddpfhqo`)**:
  - Tạo bảng `public.vocab_categories`, `public.vocabulary_groups`, `public.vocabulary_cards` (có cột generated `word_lower`), mở rộng `public.vocabulary_decks` (`user_id` nullable, `slug` unique, `category_id`, `thumbnail`, `difficulty`, `locale`, `tags`, `status`, `is_official`, `total_groups`, `total_cards`, `study_count`, `meta`).
  - Bật RLS đầy đủ với `(SELECT auth.uid())`, thêm indexes tra cứu/FK (`idx_vocabulary_decks_*`, `idx_vocab_learning_progress_*`).
  - Tạo trigger `private.recalc_vocab_group_and_deck_counts` tự đồng bộ `total_groups` / `total_cards` và RPC `public.increment_vocab_deck_study(p_deck_id text)` (`SECURITY DEFINER`, `set search_path = ''`).
  - Seed danh mục thật: **`6` categories, `9` decks, `9` groups, `196` cards** (`en`/`vi`, 0 media thiếu trong `public/`, chuẩn thương hiệu `LinguaHub`, `study_count = 0`).
  - Xóa toàn bộ dữ liệu mock DB (`seed_vocab_%` trong `vocab_learning_progress`, reset `daily_activity.vocabulary = 0` cho `%.student@tuandat.local`).
- **Dọn fixtures & deck rỗng**:
  - Xóa `public/api/vocabulary`, `public/api/learning-vocabulary`, `public/api/vocab-battle`, `public/api/leaderboard/monthly.384b9f698b.json`, `public/api/vocab-battle/leaderboard.json` và gỡ `8` entry khỏi `public/api/_fixtures.json`.
  - Xóa `408` file HTML/JSON của `12` deck rỗng (`ets-toeic`, `high-school-entrance`, `high-school-exam`, `ielts-band-6-7`, `ielts-band-8-9`, `ielts-idioms`, `oxford-3000-b1`, `oxford-3000-b2`, `oxford-5000-b2`, `oxford-5000-c1`, `sat-essential`, `toeic-idioms`), cập nhật metadata `9` deck thật trong `340` file SSR/JSON và gỡ liên kết deck rỗng khỏi `17` file `vocabulary.html`.
- **Code Backend & SSR**:
  - Tạo [lib/vocabulary-backend.mjs](../../lib/vocabulary-backend.mjs) (không comment, tương thích Node + Cloudflare Workers): catalog công khai, `user-published`, lookup theo slug/id, groups/cards, quiz 4 đáp án thật, SM-2 (`again|hard|good|easy` & `1..4`, +10 XP/+5 kim cương), master, reset/remove, session current/history, CRUD `/api/user/vocabulary/*` + publish/unpublish + import + search (DB trước, fallback DictionaryAPI/MyMemory), `/api/vocab-battle/leaderboard` trả `[]`.
  - Nối vào [lib/auth-backend.mjs](../../lib/auth-backend.mjs); dọn stub `/api/learning-vocabulary/*` cũ và 2 helper thừa (`mapVocabRowToCard`, `computeSm2Schedule`) khỏi [lib/dashboard-backend.mjs](../../lib/dashboard-backend.mjs); cập nhật `GET /api/leaderboard/monthly` lọc `vocabulary_cards_completed > 0` khi `sortBy=vocabulary`.
  - Tạo chunk còn thiếu [pages/my-vocabulary/[id]-bc73a0cad0f9790a.js](../../public/_next/static/chunks/pages/my-vocabulary/[id]-bc73a0cad0f9790a.js) (chunk ID `9941`).
  - Cập nhật [server.mjs](../../server.mjs) & [worker.mjs](../../worker.mjs) phục vụ động SSR và `_next/data` cho `/vocabulary/[slug]` (bỏ qua slug reserved) và `/my-vocabulary/[id]` (fix regex khớp `crossorigin=""` trên `__NEXT_DATA__` và thẻ script của `vi/my-vocabulary.html`).
- **Kiểm thử & dọn dẹp**:
  - `node --check` pass `6/6` file (`server.mjs`, `worker.mjs`, `lib/vocabulary-backend.mjs`, `lib/auth-backend.mjs`, `lib/dashboard-backend.mjs`, `pages/my-vocabulary/[id]-bc73a0cad0f9790a.js`).
  - Public API + SSR + `_next/data` + auth guard + hygiene: **`20/20` PASS** (9 decks, 6 cats, 24 cards/quiz 4 options, 0 `parroto.app`, 0 mock leaderboard, `ets-toeic` trả `404`, `/vi/my-vocabulary/test-id` tải đủ chunk `470`/`8433`/`2189`/`6974`/`%5Bid%5D`).
  - Authenticated E2E (user tạm, đã xóa sạch sau khi test): **`27/27` PASS** (create/list deck, group, card, import, trigger count, search, publish, user-published, SSR deck user, `_next/data`, study RPC, SM-2 `good`/`again`, due, master, stats, groups-progress, cards, session current/history, reset group, unpublish, delete).
  - `npx wrangler deploy --dry-run`: `Total Upload: 2315.47 KiB / gzip: 533.68 KiB` (exit 0).
  - Đã xóa sạch user test + file SQL tạm trong `scratch/`; trạng thái DB cuối: `cats=6, decks=9, groups=9, cards=196, sum_deck_cards=196, sum_study_count=0, temp_user_left=0`.

## Giai đoạn: Backend PostgreSQL thật, WebSocket Vocab Battle & khôi phục chunk cho Trò chơi (`2026-12-20`)

- **Supabase Migration (`add_games_backend_tables` trên `kzbostitltwpeddpfhqo`)**:
  - Tạo bảng `public.game_sessions` (`id`, `user_id`, `game`, `deck_id`, `deck_name`, `score`, `victory`, `milestones_cleared`, `milestones_total`, `words_cleared`, `duration_ms`, `result`, `opponent_id`, `opponent_snapshot`, `xp_earned`, `diamonds_earned`, `created_at`) kèm 4 indexes (`created_at`, `game`, `user_id`, `opponent_id`), bật RLS (`SELECT` public, `INSERT`/`DELETE` theo `(SELECT auth.uid()) = user_id`).
  - Tạo bảng `public.vocab_battle_stats` (`user_id` PK, `elo` default `1000`, `total_games`, `total_wins`, `total_losses`, `total_draws`, `total_rounds_won`, `current_win_streak`, `best_win_streak`, `last_played_at`) kèm index `idx_vocab_battle_stats_elo`, bật RLS (`SELECT` public, `INSERT`/`UPDATE` theo `(SELECT auth.uid()) = user_id`).
  - Chạy `get_advisors` (`security`, `performance`): 0 cảnh báo bảo mật trên 2 bảng mới.
- **Backend REST & Real-time Engine**:
  - Tạo [lib/games-backend.mjs](../../lib/games-backend.mjs): `POST /api/games/sessions` (auth bắt buộc, giải mã JWT/JSON, cập nhật XP/kim cương/`daily_activity`/mission), `GET /api/games/feed` (cursor `before`, filter `game`/`user_id`, lọc `vocab-battle` chỉ trả `win`/`draw`), `GET /api/games/top-players` (tổng hợp điểm theo game/user trong `window_hours`, fallback all-time khi không truyền `window_hours`), `GET /api/vocab-battle/leaderboard`, `GET /api/vocab-battle/activity/:userId`.
  - Tạo [lib/node-ws.mjs](../../lib/node-ws.mjs) (RFC 6455 pure Node.js) và [lib/vocab-battle-engine.mjs](../../lib/vocab-battle-engine.mjs) (Engine.IO/Socket.IO v4, dùng thẻ thật từ `vocabulary_cards`, gợi ý theo thời gian, quick-match có fallback bot `LinguaBot`, phòng public/private kiểm tra mật khẩu, rematch, quit/disconnect, lưu Elo `K=32`).
  - Nối vào [lib/auth-backend.mjs](../../lib/auth-backend.mjs), [server.mjs](../../server.mjs) (`server.on("upgrade")`), [worker.mjs](../../worker.mjs) (`WebSocketPair`), gỡ stub `/api/vocab-battle/leaderboard` trong [lib/vocabulary-backend.mjs](../../lib/vocabulary-backend.mjs).
  - Xóa mock tĩnh `public/api/games/feed.aeb223772a.json`, `public/api/games/top-players.6e77243a98.json`, thư mục `public/api/games/` và gỡ 2 entry khỏi [public/api/_fixtures.json](../../public/api/_fixtures.json).
- **Khôi phục 16 dynamic webpack chunks cho 10 game solo**:
  - `7` icon alias chunks: `522`, `5123`, `5265`, `5662`, `5808`, `7744`, `9993`.
  - `1` runtime chunk dùng chung: `5735` (`useGameQueue`, `GameHud`, `GameSummary`, `playAudio`, `shuffle`).
  - `8` game canvas chunks: `7712` (`TypingGameCanvas` cho `typing-game`, `word-rain`, `spelling-bee`), `5228` (`WordMatchGame`), `5453` (`QuizMeteorGame`), `5136` (`WordGuessGame`), `1012` (`BubblePopGame`), `8953` (`FruitTossGame`), `378` (`SkyRunnerCanvas`), `8399` (`BridgeBuilderCanvas`).
- **Kiểm thử & dọn dẹp**:
  - `node --check`: **`23/23` PASS**.
  - Public SSR (`14` trang) + `16` chunks + REST APIs + unauth `401` + WS reject `44`: **`36/36` PASS**.
  - Authenticated E2E 2-user (`POST /api/games/sessions` JWT & JSON, feed pagination/filter, top-players, private room wrong/right password, wrong answer bubble, quit/game-over, Elo `1016`/`984`, leaderboard, feed ẩn loss, quick-match ghép bot `LinguaBot Nova`): **`22/22` PASS**.
  - `npx wrangler deploy --dry-run`: `Total Upload: 2365.37 KiB / gzip: 544.75 KiB` (exit 0).
  - Đã tắt server test, xóa script tạm và dọn sạch 2 user test cùng dữ liệu DB (`temp_users_left=0`, `game_sessions_left=0`, `vocab_battle_stats_left=0`).

## Giai đoạn: Xử lý triệt để lỗi React hydration `#418`/`#423` (`2026-12-20`)

- **Nguyên nhân**: HTML SSR tĩnh trong `public/**/*.html` bị chỉnh sửa khi serve (`stripExternalHtmlBlocks()`, `replaceInlineLogoSvg()`, gỡ `ProBadge`/`QuotaWidget`/`BaolingoCard`/Speaking/TOEIC/IELTS, query `?v=`), khiến `hydrateRoot` của Next.js báo mismatch `#418` và `#423` rồi fallback render lại phía client.
- **Khắc phục (`2cbc781`)**:
  - Đổi nhánh khởi tạo trong [main-0f4aa6f53e4508ff.js](../../public/_next/static/chunks/main-0f4aa6f53e4508ff.js) từ `hydrateRoot` sang `r.textContent="",(en=w.default.createRoot(r,{onRecoverableError:Q.default})).render(o),ea=!1` (giữ nguyên HTML SSR cho lần vẽ đầu và SEO, tránh duplicate DOM).
  - Nâng cache-busting đồng bộ `?v=linguahub3` → `?v=linguahub4` trong `main-0f4aa6f53e4508ff.js`, `webpack-54d8d60c88d47f24.js`, và [lib/rewrite.mjs](../../lib/rewrite.mjs).
- **Kiểm thử production (`50570514439`)**:
  - `node --check`: `3/3` PASS.
  - Deploy Cloudflare Workers thành công trong `28s`.
  - Browser QA trên `https://linguahub.dat5w7w7.workers.dev` (`/vi/games`, `/vi/vocab-battle`, `/vi/vocabulary/typing-game`, `/vi/dashboard`): **`0` console errors (`#418`/`#423` biến mất hoàn toàn), `0` 404/500, `0` duplicate DOM**, `100%` chunk mang `?v=linguahub4`.

## Giai đoạn: Gỡ bỏ hoàn toàn trang Podcast (`2026-12-20`)

- Gỡ liên kết `/podcast/` khỏi sidebar ([7963-07d6ff3cd7352ba9.js](../../public/_next/static/chunks/7963-07d6ff3cd7352ba9.js)), header và footer ([8874-b7741a5847b900ff.js](../../public/_next/static/chunks/8874-b7741a5847b900ff.js)).
- Cập nhật `stripExternalHtmlBlocks()` trong [lib/rewrite.mjs](../../lib/rewrite.mjs) để lọc link `href="/podcast/"` (và theo locale) mà không ảnh hưởng tag `/community-lessons/tags/podcast`, nâng cache-busting `?v=linguahub4` → `?v=linguahub5` đồng bộ ở `lib/rewrite.mjs`, `main-0f4aa6f53e4508ff.js`, `webpack-54d8d60c88d47f24.js`.
- Thêm `podcast` vào `BLOCKED_FEATURE_PAGE_RE` và `BLOCKED_FEATURE_DATA_RE` trong [server.mjs](../../server.mjs) & [worker.mjs](../../worker.mjs) (redirect `302 -> /` và trả `__N_REDIRECT: "/"` cho `_next/data`).
- Xóa `public/podcast/` và `public/assets/podcast/`; giữ nguyên `community-lessons/tags/podcast.*`.
- `node --check`: `7/7` PASS.


## Giai đoạn: Hoàn thiện toàn bộ backend còn thiếu, dynamic chunks & Durable Object Vocab Battle (`2026-12-20`)

- **Supabase Migration (`add_community_feedback_errors_and_notifications_rpc` trên `kzbostitltwpeddpfhqo`)**:
  - Tạo 7 bảng mới: `community_post_categories` (9 danh mục seed), `community_posts` (3 bài viết mẫu sạch `vi`/`en`), `community_post_votes`, `community_post_comments`, `community_post_comment_votes`, `feedbacks` (3 đánh giá mẫu), `content_error_reports` kèm indexes và RLS đầy đủ với `(select auth.uid())`.
  - Tạo 3 triggers tự đồng bộ đếm (`private.sync_community_post_vote_count`, `private.sync_community_post_comment_counts`, `private.sync_community_comment_vote_count`).
  - Tạo 2 RPCs `SECURITY DEFINER`: `public.increment_community_post_view(text)` và `public.push_user_notification(uuid, text, jsonb)`.
- **Vá endpoint lỗi & config động**:
  - Di chuyển catalog cửa hàng sang [lib/shop-catalog.json](../../lib/shop-catalog.json), thêm `GET /api/shop/items` động trong [lib/auth-backend.mjs](../../lib/auth-backend.mjs) (fix 404 trên `/vi/shop`).
  - Sửa `POST /api/sentence-notes/:sentenceId` và chuẩn hóa `sentence_id` dạng `{ _id }` trên `GET`/`POST /api/sentence-notes`.
  - Chuyển `GET /api/streak/config` và `GET /api/missions/config` sang xử lý động trong [lib/auth-backend.mjs](../../lib/auth-backend.mjs).
  - Tự ghi `ranking_history` (theo ngày/chế độ, tối đa 90 điểm) trong [lib/dashboard-backend.mjs](../../lib/dashboard-backend.mjs) khi nộp câu hoặc hoàn thành bài học; thêm fallback tổng hợp từ `stats` trong `GET /api/user/ranking-history*`.
- **Backend mới & Thông báo**:
  - Tạo [lib/community-backend.mjs](../../lib/community-backend.mjs): CRUD/vote/comments/replies cho `/api/posts*`, thống kê thật `/api/community-stats/my-stats`, `/api/feedback/public|my` & `POST /api/feedback`, `POST /api/sentence-errors`, `POST /api/vocabulary-errors` và `buildDynamicCommunityPostData`.
  - Thêm `GET /api/lessons/suggest` trong [lib/listening-backend.mjs](../../lib/listening-backend.mjs).
  - Nối `pushNotification` vào vote/comment/reply cộng đồng, `FRIEND_REQUEST`, `FRIEND_REQUEST_ACCEPTED`, `PRIVATE_MESSAGE` ([lib/chat-backend.mjs](../../lib/chat-backend.mjs)), `LESSON_COMMENT_REPLY`/`STORY_COMMENT_REPLY` ([lib/listening-backend.mjs](../../lib/listening-backend.mjs)).
- **Dynamic SSR & 4 webpack chunks còn thiếu**:
  - Tạo [3425-30308441a00eafc5.js](../../public/_next/static/chunks/3425-30308441a00eafc5.js), [pages/profile/[id]-9a0d6898358096ed.js](../../public/_next/static/chunks/pages/profile/[id]-9a0d6898358096ed.js), [pages/community-lessons/[id]/edit-c421edf03967351f.js](../../public/_next/static/chunks/pages/community-lessons/[id]/edit-c421edf03967351f.js), [pages/dictionary/[word]-22d06399bb25b21b.js](../../public/_next/static/chunks/pages/dictionary/[word]-22d06399bb25b21b.js).
  - Bổ sung SSR & `_next/data` động cho `/community/[postId]`, `/profile/[id]`, `/community-lessons/[id]/edit`, `/dictionary/[word]` trong [server.mjs](../../server.mjs) & [worker.mjs](../../worker.mjs); nâng cache-busting `?v=linguahub5` → `?v=linguahub6`.
- **Cloudflare Durable Object cho Vocab Battle**:
  - Export `createVocabBattleEngine()` trong [lib/vocab-battle-engine.mjs](../../lib/vocab-battle-engine.mjs).
  - Thêm class `VocabBattleRoom extends DurableObject` trong [worker.mjs](../../worker.mjs) và khai báo `VOCAB_BATTLE` + migration `v1` (`new_sqlite_classes`) trong [wrangler.jsonc](../../wrangler.jsonc).
- **Dọn dẹp fixture tĩnh**:
  - Xóa toàn bộ fixture thừa trong `public/api/` (`exams`, `posts`, `shop`, `streak`, `promo`, `stories`, `leaderboard`, `missions`, `lessons/daily.json`, `lessons.9497393d47.json`, `prices.json`, `wallet.json`, `streak.json`, `community-lessons/6af5b5a6e6005c9297174b49`) và đặt `public/api/_fixtures.json` = `{}`; giữ nguyên 4 JSON catalog còn được `dashboard-backend.mjs` & `listening-backend.mjs` đọc.
- **Kiểm thử**:
  - `node --check`: **`15/15` PASS**.
  - Local HTTP/API/SSR/chunk/auth-guard (`127.0.0.1:4188`): **`30/30` PASS**.
  - `npx wrangler deploy --dry-run`: `Total Upload: 2435.37 KiB / gzip: 555.47 KiB` (exit 0).
  - Chưa chạy `wrangler deploy` trực tiếp do môi trường local không có `CLOUDFLARE_API_TOKEN` (sẽ tự deploy qua GitHub Actions khi push lên `main`).
