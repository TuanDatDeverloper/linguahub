# Tiến Độ Dự Án LinguaHub

Cập nhật lần cuối: `2026-12-19` | Lịch sử chi tiết các hạng mục đã hoàn thành: [progress-history.md](./docs/archive/progress-history.md)

## 1. Quyết định kỹ thuật cốt lõi

- **Thương hiệu & tài nguyên tĩnh**: Sử dụng đồng bộ nhận diện `LinguaHub` với logo chữ `L` trắng trên nền xanh dương bo góc (`/assets/images/favicon/logo.png`, `/assets/images/favicon/favicon.svg`).
- **Cache-busting & Rewrite SSR**:
  - `server.mjs` trả `Cache-Control: no-cache` (`MUTABLE_CACHE`) cho mọi file, khởi chạy qua `node server.mjs --port=4173`.
  - Không sửa tên file JS trong `_buildManifest.js`; dùng regex trong `rewriteBody()` ([lib/rewrite.mjs](./lib/rewrite.mjs)) cùng `main-0f4aa6f53e4508ff.js` và `webpack-54d8d60c88d47f24.js` để gắn đồng bộ `?v=linguahub2` cho asset `/_next/static/*`.
  - Gỡ khóa `hostname` (`255:0` -> `0:0`) trong hàm `mix()` của module `58102` ([_app-19a95d9017bc66c2.js](./public/_next/static/chunks/pages/_app-19a95d9017bc66c2.js)) để giải mã `pageProps.payload` của bài học và truyện hoạt động trên mọi domain.
- **Chính sách miễn phí 100%**:
  - Chặn/redirect `302` về `/` (kèm `__N_REDIRECT` cho `_next/data`) các route `/pricing`, `/checkout`, `/activation`, `/affiliate`; API thanh toán/gói/khuyến mãi trả `{"data":[]}`.
  - Ép `isPremium = true` ở `AuthProvider`, chuẩn hóa `"is_pro":false`, `"is_free":true` trong API/SSR; vô hiệu hóa `ProBadge`, `QuotaWidget`, `AppBanner`, `ShareBar`, `BaolingoCard` và các modal thanh toán/quảng cáo qua chunk + `stripExternalHtmlBlocks()`.
  - Hợp nhất hạn mức từ vựng tối đa (`10` bộ, `250` nhóm, `8e3` thẻ, `5e3` mục).
- **Database Supabase PostgreSQL**:
  - Project ref `kzbostitltwpeddpfhqo`, schema gồm 24 bảng (`profiles`, `public_profiles`, `usernames`, `vocabulary_reviews`, `vocabulary_decks`, `sentence_notes`, `purchased_items`, `notifications`, `daily_activity`, `vocab_learning_progress`, `sentence_reviews`, `community_lessons`, `community_lesson_sentences`, `lesson_comments`, `story_stats`, `story_favorites`, `story_progress`, `community_chat_messages`, `community_chat_bans`, `friendships`, `private_conversations`, `private_messages`, `user_blocks`, `content_reports`) + triggers `private.sync_public_profile()`, `private.sync_story_favorite_count()` + RPCs `increment_community_lesson_view`, `increment_story_view`, bật RLS đầy đủ theo user JWT.
  - Nạp cấu hình từ `.env` (mẫu `.env.example`, không commit theo `.gitignore`).
- **Xác thực Email thật & Quy ước Frontend**:
  - Dùng Supabase Auth Email OTP / Magic Link (`/api/auth/email/send-otp`, `verify-otp`, `verify-link`, `session`, `me`, `logout`) qua cookie phiên (`access_token`, `refresh_token`) + Bearer token; vô hiệu hóa đăng nhập mạng xã hội (`POST /api/auth/google` trả `400`).
  - Giữ các bản vá UI quan trọng: tránh lỗi TDZ `isPremium:w=!0` trong `CreateCommunityLessonCard` (`5247`), tránh shadow biến `v` gây `React error #130` ở `LoginModal`/`EncourageLoginModal` (`7468`), và giữ key số ít (`avatar_frame`, `background`, `name_color`, `badge`) ở `/api/shop/items/purchased/by-type`.

## 2. Tính năng đã chạy ổn định

- **Server & Rewrite**: Phục vụ tĩnh, dữ liệu API nội bộ, rewrite SSR/API, điều hướng miễn phí và cache-busting `?v=linguahub2`.
- **Triển khai Cloudflare Workers & Auto-Deploy GitHub**: Đã đưa ứng dụng lên `https://linguahub.dat5w7w7.workers.dev` qua `worker.mjs` + `wrangler.jsonc` (`nodejs_compat`, Static Assets binding `ASSETS`, secrets Supabase cấu hình trên Worker), đồng bộ auto-deploy mỗi khi push lên `main` qua `.github/workflows/deploy-cloudflare.yml`. Đã track và deploy full 4.445 file dữ liệu/media (`vi`, `en`, toàn bộ `assets/assets`, `assets/blog`, `_next/data/vi`, `_next/data/en`, `blog`, `stories`, `community-lessons`), đồng thời giữ fallback sang `en`/`vi` trong `worker.mjs` cho 15 ngôn ngữ phụ.
- **Giao diện sạch & Miễn phí toàn bộ**: Nhận diện `LinguaHub`, mở khóa toàn bộ bài học dictation, shadowing, truyện chêm, từ vựng, mini-game, đề thi IELTS/TOEIC và tạo bài học YouTube; đã gỡ hoàn toàn banner quảng cáo `Baolingo`.
- **Auth & Backend Supabase**: Đăng nhập/đăng ký qua Email OTP & Magic Link, duy trì/làm mới phiên tự động qua Axios interceptor + cookie phiên (`access_token`, `refresh_token`, chống race condition khi làm mới đồng thời); đầy đủ API hồ sơ, upload avatar/background, ví kim cương, streak, cấp độ & XP (`xp_to_next_level`, `progress_pct`), lịch hoạt động 90 ngày (`daily_activity`), ôn tập nhanh từ vựng (SM-2) & câu sai (`vocab_learning_progress`, `sentence_reviews`), nhiệm vụ ngày tự động hoàn thành khi học, bảng xếp hạng thật từ Supabase (`/api/leaderboard/home`, `/api/leaderboard/monthly`), ghi chú câu, shop vật phẩm và thông báo.
- **Kiểm thử gần nhất**:
  - Vượt qua `node --check`, 16/16 test API xác thực, kiểm thử UI (`/login`, `/vi/login`, `LoginModal`), và end-to-end Email OTP thật với Gmail.
  - Vô hiệu hóa `QuotaWidget` sau đăng nhập trong `5247-0206db5333cd284f.js` và kiểm thử HTTP + trình duyệt trên `/vi/shadowing`, `/vi/dictation`, `/vi/topics`, `/vi/community-lessons` (0 lỗi console).
  - Chuẩn hóa toàn bộ dự án sang tên riêng `tuandat-english` và loại bỏ toàn bộ mã/tài liệu phụ thuộc ngoài.
  - Gỡ `BaolingoCard` khỏi dashboard JS chunk, SSR HTML và `stripExternalHtmlBlocks()`, nâng cache-busting lên `?v=tuandat14` và xác minh giao diện trên trình duyệt tại `/vi/dashboard` và `/dashboard`.
  - Gỡ nút `MUA` (`Streak freeze`) trên Dashboard (`StreakHeader` + `dashboard.html` SSR) và `StreakPopoverContent`, gỡ huy hiệu kim cương trên `AppHeader` và `Header`.
  - Đổi tên dự án sang `linguahub` (`LinguaHub`), cập nhật đồng bộ logo/favicon chữ `L` nền xanh dương, metadata, JS chunks, JSON/HTML và nâng cache-busting lên `?v=linguahub1`.
  - Cập nhật backend trang chủ ([lib/dashboard-backend.mjs](./lib/dashboard-backend.mjs), [lib/auth-backend.mjs](./lib/auth-backend.mjs), [server.mjs](./server.mjs)) và migration `add_dashboard_activity_and_srs_tables`; đồng bộ `GET /api/lessons/daily` theo dữ liệu bài học thực có, bổ sung `GET /api/missions/feed`, `POST /api/missions/*/submit` (kèm FormData shadowing), `GET /api/friends/status/*` và fallback SSR/`_next/data` cho `/lessons/dictation/[slug]`, `/lessons/shadowing/[slug]`, `/profile/[id]`; seed 12 học viên mẫu + dữ liệu hoạt động/ôn tập cho `Datcline3` và xác minh 10/10 bài học nổi bật + toàn bộ trang đích trả `HTTP 200`.
  - Xây dựng full backend trang Luyện nghe (`/vi/dictation`) và toàn bộ trang đích ([lib/listening-backend.mjs](./lib/listening-backend.mjs), [lib/auth-backend.mjs](./lib/auth-backend.mjs), [server.mjs](./server.mjs), [worker.mjs](./worker.mjs)) + migration `add_listening_community_and_comments_tables` (`community_lessons`, `community_lesson_sentences`, `lesson_comments`, RPC `increment_community_lesson_view`): hỗ trợ tạo bài YouTube thật (`POST /api/community-lessons/from-youtube`, CRUD `/mine`, `/transcript`, `/view`, `/shorts`, `/tags/:slug/lessons`), `GET /api/lessons` động theo chủ đề, bình luận (`/api/lessons/:id/comments`), tra từ điển (`/api/dictionary/*`), và render động 25/25 trang `/topics/[slug]` + 196/196 bài `/lessons/dictation/[slug]` mã hóa AES-GCM chuẩn.
  - Khắc phục triệt để lỗi không phát video trên trang dictation: bổ sung [lib/lesson-media-map.json](./lib/lesson-media-map.json) (174 bài thiếu URL đã xác minh nhúng oEmbed) + cơ chế `searchYoutubeVideoId` fallback ở runtime và chuẩn hóa slug trong [lib/listening-backend.mjs](./lib/listening-backend.mjs), chuyển các bài `audio` thiếu `.mp3` tĩnh sang phát qua YouTube hợp lệ.
  - Hoàn thiện 100% backend & runtime cho **Shadowing**, **Truyện chêm** và **Chat** (migration `add_stories_chat_friends_tables`, [lib/stories-catalog.json](./lib/stories-catalog.json), [lib/stories-backend.mjs](./lib/stories-backend.mjs), [lib/chat-backend.mjs](./lib/chat-backend.mjs), [pages/lessons/shadowing/[lessonSlug]-6145dffb9c1279a2.js](./public/_next/static/chunks/pages/lessons/shadowing/[lessonSlug]-6145dffb9c1279a2.js), [server.mjs](./server.mjs), [worker.mjs](./worker.mjs)): mở route thật `/lessons/shadowing/[lessonSlug]` (tách tiến độ độc lập với dictation, chấm điểm `compareWords` + `ScoreArc` + `MediaRecorder`/Web Speech API + fallback nhập tay), backend 63 truyện (filter/search/sort/related/view/favorite/progress/comments + thưởng XP/kim cương lần đầu), Community Chat/moderation, Friends và Private Chat/block/report (đã fix lệch đồng hồ client/DB khi đánh dấu đã đọc). Đã deploy Cloudflare Workers (`cd272d1`), pass `19/19` public/SSR, `45/45` E2E 2-user và browser QA production.
  - Sửa triệt để lỗi đáp án bị gắn cứng `"Welcome to today's English listening lesson..."` trên bài học dictation/shadowing động: nâng cấp [lib/listening-backend.mjs](./lib/listening-backend.mjs) dùng YouTube Innertube `ANDROID`/`IOS` + parser `json3`/`srv3` XML (`<p t d><s>`) + lọc tag âm thanh + không cache fallback; bake sẵn `184/212` transcript thật vào [lib/lesson-transcripts.json](./lib/lesson-transcripts.json) (`196/224` tổng bài kể cả `12` bài tĩnh, Worker gzip `523.14 KiB`).

## 3. Lỗi tồn đọng & Tác vụ đang làm dở

- **Giới hạn hệ thống đã biết**: Còn `28/224` bài học gốc không có phụ đề tiếng Anh từ video YouTube hiện tại; Chat dùng polling HTTP theo chu kỳ của frontend gốc (chưa dùng WebSocket push); audio/video YouTube phụ thuộc bên thứ ba; React hydration warning `#418`/`#423` sẵn có do `stripExternalHtmlBlocks()` cắt khối HTML SSR trước khi hydrate.

## 4. Kế hoạch các bước tiếp theo

- Tiếp tục bổ sung phụ đề thay thế cho `28` bài còn thiếu và mở rộng backend cho `/vocabulary`, `/exams/*`, `/games`, `/community` khi cần.
