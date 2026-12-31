# laim-web — 라임(LAIM) 독립 정적 웹 패키지

`laim.co.kr` (Cloudflare Pages 등 정적 호스팅)에 올리기 위한 정적 웹사이트 패키지입니다.
빌드 과정 없이 이 폴더를 그대로 배포하면 됩니다.

## 구조

| 경로 | 내용 | 원본 |
| --- | --- | --- |
| `/` (`index.html`) | 라임 LAIM 플랫폼 (기술자·발주처 GPS 매칭) | `woori-hyunjang/index.html` |
| `/quote/` (`quote/index.html`) | 수공간 인테리어 견적 스튜디오 PRO | `interior-quote-pro/index.html` |
| `fonts/`, `img/` | 라임 페이지 글꼴(WOFF)과 시공 사진 | `woori-hyunjang/fonts/`, `woori-hyunjang/img/` |
| `quote/images/` | 견적 스튜디오 실사 사진·공정 이미지 | `interior-quote-pro/images/` |

모든 참조는 상대 경로(`fonts/...`, `img/...`, `images/...`)라서 폴더째 어느 정적 호스팅에 올려도 동작합니다.

## 로컬 미리보기

```bash
cd projects/laim-web
python3 -m http.server 8000
# http://localhost:8000/        → 라임
# http://localhost:8000/quote/  → 수공간 인테리어 견적 스튜디오 PRO
```

## Cloudflare Pages 설정

- Framework preset: **None**
- Build command: **없음(빈칸)**
- Build output directory: **`/`** (저장소 루트를 출력 디렉터리로 사용)
- Root directory: 저장소 루트(`laim-web` 리포지토리의 최상위)

### `/app/` 딥링크 (`_redirects`) — 새 앱 라우트를 추가하면 여기도 같이

`app/` 은 Expo Router 웹 빌드의 단일 셸(`app/index.html`)이라, `/app/...` 주소로 바로 들어오거나 새로고침하면 `_redirects` 가 그 경로를 `/app/` 로 200 폴백해 줘야 404 가 안 난다.
스크립트로 자동 생성하지 않고 **손으로 관리**하므로, `laim-app` 의 `src/app/` (또는 `(tabs)/`)에 라우트 파일을 새로 만들면 `_redirects` 에도 같은 경로와 끝 슬래시 짝을 반드시 추가한다(정적 경로를 `:id` 동적 경로보다 먼저, `:id` 는 한 칸만 덮는다).
공유 페이지(`functions/p/[id].ts`)의 「앱에서 보기」 버튼 주소도 이 규칙 안에 있어야 한다(공고 `/app/job/:id` · 커뮤니티 글 `/app/post/:id` · 구직글 `/app/seeker-detail/:id`).

## 정적 웹 대비 변경점

- 라임 페이지: 변경 없음. 글꼴 3종을 `fonts/`에 번들하고 `@font-face`로 로드하며, 상태 저장은 `localStorage`/`sessionStorage`를 사용합니다(`/api/`·`window.pickle` 호출 없음).
- 견적 스튜디오: Pickle 앱 전용 `prompt:` 링크를 정적 웹에서도 안전하게 동작하도록 보완했습니다.
  - 상담 전화번호가 설정돼 있으면 기존처럼 `tel:` / `sms:` 링크로 동작합니다.
  - 전화번호가 없을 때 CTA 버튼은 `prompt:` 대신 `#` 링크가 되고, 클릭하면 상담 요청 내용을 공유(Web Share API)하거나 클립보드에 복사한 뒤 토스트를 띄웁니다.
  - 그 외 디자인·기능·`localStorage` 키는 기존 미니앱과 동일합니다.
  - 견적 스튜디오는 글꼴 파일을 번들하지 않고 시스템/locally 설치된 Pretendard 폰트 스택을 사용합니다(원본과 동일).

---

## API · D1 (라임 앱 실서버, 2026-12-22 연결)

`https://laim.co.kr/api/*` 는 이 저장소의 `functions/api/` (Cloudflare Pages Functions) 가 서빙하고,
데이터는 Cloudflare D1 **`laim-db`** (`f4e531f6-b6dc-4095-9dc8-aaba38e58246`, APAC) 에 저장됩니다.

| 경로 | 내용 |
| --- | --- |
| `functions/api/` | REST API (아래 표) |
| `functions/_lib/` | 인증(PBKDF2 PIN·세션 토큰), 검증, D1 조회/DTO 변환, 도메인 규칙(등급·신뢰도) |
| `migrations/0001_init.sql` | D1 스키마 (users, sessions, jobs, job_photos, applications, rooms, messages, reviews, room_reads, seeker_posts, notices, favorites) |
| `wrangler.toml` | Pages 프로젝트 설정 + D1 바인딩 `DB` → `laim-db` |

### 인증

- 휴대폰 번호(숫자만) + 숫자 PIN(4~6자리). 가입 시 PIN 은 PBKDF2-SHA256(10만 회, 사용자별 salt)으로 해시 저장.
- 로그인 성공 시 64자리 hex 세션 토큰을 발급(90일)하고, D1 `sessions` 에는 SHA-256 해시만 저장한다.
- 요청 헤더 `Authorization: Bearer <token>`.
- ※ 실제 문자(SMS) 인증은 아직 없습니다 — 번호 소유 확인 없이 가입됩니다(다음 단계).

### 소셜 로그인 (네이티브 SDK · 2026-12-29)

앱(`laim-app`)이 **네이티브 SDK**(Apple `expo-apple-authentication` · 카카오 `@react-native-seoul/kakao-login` ·
네이버 `@react-native-seoul/naver-login` · 구글 `@react-native-google-signin/google-signin`)로 받아 온 신원 증명을
서버가 검증하고, 기존과 같은 90일 세션 토큰을 내려 준다. 웹 브라우저 OAuth 흐름은 없다(웹은 휴대폰 번호 OTP 로그인만).

| 메서드 · 경로 | 설명 |
| --- | --- |
| `POST /api/auth/oauth/:provider` | `provider` = `apple` · `kakao` · `naver` · `google`. 본문: apple `{ identityToken, fullName? }` / google `{ idToken }` / kakao·naver `{ accessToken }`. 이미 연결된 계정이면 `{ ok, needsPhone:false, token, profile, isNew:false }`, 처음 보는 소셜이면 `{ ok, needsPhone:true, ticket, provider, email, name, picture }` (30분짜리 가입 티켓) |
| `GET /api/auth/oauth/status` | 서버가 지금 검증할 수 있는 공급자 `{ providers: { apple, kakao, naver, google } }` — 구글은 `GOOGLE_IOS_CLIENT_ID` 가 있어야 true |
| `POST /api/auth/otp/verify` + `socialTicket` | 소셜 가입 티켓을 함께 보내면, 인증번호 확인 뒤 그 회원에게 소셜 계정을 연결한다. 기존 번호면 그 계정에 연결해 로그인, 새 번호면 소셜 프로필(이메일·사진)을 채워 새 회원으로 가입 |

- **검증 방식** (`functions/_lib/oauth.ts`): Apple identityToken · Google idToken 은 RS256 JWT 를 공급자 JWKS(Apple `auth/keys`, Google `oauth2/v3/certs`)로 서명·만료·발급자·대상(aud)까지 확인한다(Apple aud = `kr.co.laim.app`, Google aud = 허용 클라이언트 ID). 카카오는 accessToken 으로 `kapi.kakao.com/v2/user/me`, 네이버는 `openapi.naver.com/v1/nid/me` 를 조회한다. `KAKAO_APP_ID` 를 설정하면 `access_token_info` 로 토큰을 발급한 앱이 우리 카카오 앱인지도 확인한다.
- **계정 연결**: ① 같은 소셜 계정(`oauth_identities` 의 provider+subject) → 그 회원으로 로그인 ② 공급자가 **검증한** 이메일이 `users.email`(email_verified=1) 과 같은 기존 회원이면 자동 연결 ③ 아니면 가입 티켓 → 앱이 휴대폰 번호 + 인증번호(OTP)를 확인하며 가입(이미 있는 번호면 그 계정에 소셜 연결 후 로그인). 검증되지 않은 이메일은 저장·연결에 쓰지 않는다.
- **D1**: `oauth_identities` · `oauth_tickets` · `users.email` / `users.email_verified` — `migrations/0024_oauth_social.sql` (= `functions/_lib/schema.ts` 의 지연 보강과 같은 내용, 첫 요청에서 자동 생성).
- **환경변수** (Cloudflare Pages → laim-web → Variables and Secrets, 또는 `npx wrangler pages secret put <NAME> --project-name laim-web`):
  - `GOOGLE_IOS_CLIENT_ID` — 구글 idToken 의 aud 로 허용할 iOS 클라이언트 ID. 없으면 구글 로그인 503 `provider_not_configured`("준비 중").
  - `GOOGLE_WEB_CLIENT_ID` · `GOOGLE_CLIENT_ID` — (선택) 추가 허용 클라이언트 ID · `GOOGLE_CLIENT_ID` 별칭.
  - `APPLE_BUNDLE_ID` — (선택) 기본값 `kr.co.laim.app`.
  - `KAKAO_APP_ID` — (선택·권장) 카카오 앱의 숫자 ID. 설정하면 다른 앱 토큰을 거절한다.
  - `APPLE_JWKS_URL` · `GOOGLE_JWKS_URL` · `KAKAO_API_BASE` · `NAVER_API_BASE` — 테스트용 주소 덮어쓰기(비우면 실제 주소).
- **로컬 검증**: `bash tests/oauth-runlocal.sh` — wrangler pages dev + D1 + 목 공급자(`tests/oauth-mock.py`: Apple/Google JWKS, 카카오·네이버 user/me)로 48개 검사.

### 엔드포인트 요약

| 메서드 · 경로 | 설명 |
| --- | --- |
| `GET /api/health` | 서버·D1 상태 (`{ok, db, version}`) — 앱이 체험/실서버 모드 판별에 사용 |
| `POST /api/auth/register` | `{phone, name, pin}` → `{token, profile}` |
| `POST /api/auth/login` | `{phone, pin}` → `{token, profile}` |
| `POST /api/auth/logout` | 현재 세션 토큰 삭제 |
| `GET /api/me` · `PATCH /api/me` | 내 프로필 조회 / 수정(이름·동네·주력 공정·역할·경력·소개·장비·사진). 신뢰도·등급·인증 배지는 서버만 변경 |
| `GET /api/me/reviews` | 내가 받은 후기 목록 |
| `GET /api/jobs` | 공고 목록 (`process`, `role`, `urgent=1`, `q`, `status`, `mine=1`, `limit`, `offset`) — 모집 중 + 내 공고 + 내가 지원한 공고 |
| `GET /api/jobs/:id` · `PATCH /api/jobs/:id` | 공고 상세(내 지원 포함) / 올린 사람이 `모집중`↔`마감` 전환 |
| `POST /api/jobs` | 공고 등록(사진 최대 5장, data URL) |
| `POST /api/jobs/:id/apply` | 지원 → 지원 내역 + 채팅방 자동 생성 (같은 공고 중복 지원은 기존 것 반환) |
| `GET /api/applications` | 내 지원(`myApplications`) + 내 공고의 지원자(`applicants`) |
| `PATCH /api/applications/:id` | `다음에` / 되돌리기(`지원완료`) |
| `POST /api/applications/:id/chat` | (발주자) 지원자와 채팅방 열기 — 없으면 생성, `지원완료`→`채팅중` |
| `GET /api/rooms` · `GET /api/rooms/:roomId` | 내 채팅방 목록(+메시지·안읽음) / 채팅방 하나 |
| `GET/POST /api/rooms/:roomId/messages` | 메시지 조회 / 보내기(작업 완료된 방은 읽기 전용) |
| `POST /api/rooms/:roomId/read` | 읽음 처리(안읽음 0) |
| `POST /api/rooms/:roomId/confirm` | 작업 확정 카드 → `작업확정`, 공고 `마감`·`confirmedWith` · 다른 지원자에게 ‘채용이 완료됐어요’ 알림 |
| `POST /api/rooms/:roomId/complete` | 작업 완료 → 양쪽 신뢰도 +1.0°, 완료 작업 +1 (알림 표시가 없는 공고면 다른 지원자에게 ‘채용이 완료됐어요’ 알림) |
| `POST /api/rooms/:roomId/review` | 추천 태그·한 줄 후기 → 상대 신뢰도 상승(태그 0.5°/개 최대 1.5° + 재호출 2.0°), 받은 태그 누적 |
| `GET/POST /api/seekers` · `DELETE /api/seekers/:id` | 구직글 |
| `GET /api/notices` · `POST /api/notices/read` | 알림 / 하나(`id`)·전체(`all:true`) 읽음 |
| `POST /api/favorites/:jobId` | 찜 토글 |
| `GET /api/sync` | 앱 화면 상태 한 번에 불러오기(프로필·공고·지원/지원자·채팅방·구직글·알림·찜) |
| `POST /api/ws-ticket` | 실시간 채팅(WebSocket) 연결용 1회용 티켓(60초, `ws_tickets` 해시 저장) |
| `GET /api/ws?ticket=...` | (WebSocket 업그레이드) 티켓 검증 → 사용자별 Durable Object(`laim-ws` 의 `RoomHub`)로 연결 |

- 모든 응답은 JSON 이며 성공은 `{ "ok": true, ... }`, 실패는 `{ "ok": false, "code": "...", "error": "..." }` (400/401/403/404/409/413/5xx).
- **채용 완료 알림**: 공고가 마감(작업 확정)되거나 완료되면 그 공고에 지원했던 다른 지원자(확정된 지원자·공고주 제외)에게 알림(kind `hired`, 제목 `채용이 완료됐어요`, 본문 `공고 제목 · 동네`) · 실시간 `sync`(알림 배지 즉시 갱신) · 앱 푸시(`data: { type: 'jobClosed', jobId }`)가 공고당 한 번 나갑니다. 중복 방지는 `jobs.closed_notified_at`(첫 확정/완료 요청에 지연 보강, `migrations/0019_job_closed_notify.sql` 은 기록용) — `functions/_lib/jobClose.ts`.
- CORS 는 `laim.co.kr`, `www.laim.co.kr`, `*.laim-web.pages.dev`, `localhost`·`127.0.0.1` Origin 만 허용합니다 (`functions/api/_middleware.ts`).
- 시드(체험) 데이터는 실서버로 이관하지 않았습니다 — 실제 회원이 없을 때의 빈 화면은 정상이며, 체험 모드(시드)는 로그인 전 "둘러보기"로 그대로 볼 수 있습니다.

### D1 운영

```bash
# 스키마 적용(최초 1회, 이미 완료됨)
wrangler d1 execute laim-db --remote --file migrations/0001_init.sql

# 백업(JSON SQL 덤프)
wrangler d1 export laim-db --remote --output=backup-$(date +%F).sql

# 복구
wrangler d1 execute laim-db --remote --file=backup-2026-12-22.sql

# 조회
wrangler d1 execute laim-db --remote --command "SELECT COUNT(*) FROM users"
```

- 무료 플랜 한도: 하루 읽기 500만 행 / 쓰기 10만 행 / 저장 5GB — 현재 규모(수백 명)에서는 충분합니다. 유료 결제는 필요 없습니다.
- D1 무료 플랜에는 자동 시점 복구(Time Travel 30일)가 포함되어 있어 실수로 지운 경우 복원 시점을 지정해 되돌릴 수 있습니다.
- `wrangler.toml` 이 저장소에 들어 있어 GitHub `main` 푸시만으로 Functions 빌드와 D1 바인딩이 함께 배포됩니다.

### 실시간 채팅 (WebSocket · Durable Object)

- Cloudflare Pages 는 Durable Object 를 직접 정의할 수 없어서, DO(`RoomHub`)는 별도 Worker **`laim-ws`**(`ws/` 폴더)에 두고
  `wrangler.toml` 의 `[[durable_objects.bindings]]`(`name = "ROOM_HUB"`, `script_name = "laim-ws"`)로 바인딩합니다.
- 연결 흐름: 앱이 `POST /api/ws-ticket` → `wss://laim.co.kr/api/ws?ticket=...` → `functions/api/ws.ts` 가 티켓을 1회 소비·검증 → 사용자별 DO(`user:<userId>`).
- 서버 푸시: `functions/_lib/realtime.ts` 의 `pushRoomEvent()` 가 메시지 전송·읽음·확정·완료·후기·지원/채팅 생성 때
  받는 사람 관점의 채팅방 DTO 와 알림 목록을 DO `/notify` 로 보내면, 그 사용자의 연결된 모든 소켓에 즉시 전달됩니다.
- 앱은 WebSocket 이 연결돼 있으면 폴링을 멈추고, 끊기면(백오프 재연결 중) 기존 4초(채팅방)·8초(채팅 목록) 폴링으로 자연스럽게 폴백합니다.
- 마이그레이션: `migrations/0002_ws_tickets.sql` · Worker 배포: `cd ws && npx wrangler deploy` (무료 플랜 SQLite DO + Hibernation).
- **읽음 표시**: 채팅방 DTO 에 `peerLastReadAt`(상대가 마지막으로 읽은 시각, ms)을 포함합니다. `POST /api/rooms/:roomId/read` 는 같은 계정의 다른 기기뿐 아니라 상대에게도 `read` 이벤트로 읽은 시각을 푸시해, 발신자 화면의 내 메시지 옆 `읽음` 표시가 즉시 바뀝니다.

---

## 비공개 운영 콘솔 · 스킨 스위치 (2차, 2026-12-23)

- **경로**: `https://laim.co.kr/ops-k9m2/` — `ops-k9m2/index.html` (검색 엔진 색인 금지: `<meta name="robots" content="noindex,nofollow,noarchive">`, `robots.txt` 의 `Disallow: /ops-k9m2/`, `_headers` 의 `X-Robots-Tag`). `/admin/` 은 쓰지 않습니다.
- **로그인**: 휴대폰 번호 + PIN → `/api/auth/login` → `/api/me` 의 `isAdmin` 확인. 관리자가 아니면 즉시 접근 거부하고 세션을 폐기합니다. (인증번호 로그인 탭도 있음)
- **앱에서 바로 입장 (2026-12-24)**: 라임 앱 마이페이지의 `관리자 콘솔` 행을 누르면 앱이 로그인 세션으로 `POST /api/admin/ops-ticket` 에서 60초·1회용 티켓을 받아 `/ops-k9m2/#t=<ticket>` 으로 이동한다. 콘솔은 해시를 읽자마자 `history.replaceState` 로 주소에서 지우고 `POST /api/admin/ops-ticket/claim` 으로 세션 토큰과 바꿔 로그인 화면 없이 운영 화면을 연다. 만료·재사용 티켓이면 로그인 화면에 "입장 시간이 지났어요. 앱에서 관리자 콘솔을 다시 눌러 주세요."를 띄운다. 기존 PIN·인증번호 로그인 탭은 그대로.
- **티켓 테이블**: `migrations/0009_ops_tickets.sql` — `ops_tickets(ticket_hash PRIMARY KEY, user_id, created_at, expires_at)`. 원문은 저장하지 않고 SHA-256 해시만 두며 claim 시 `DELETE … RETURNING` 으로 한 번만 쓰이고 바로 삭제된다. 발급 시 같은 사용자의 이전 티켓과 만료분을 정리한다.
- **메뉴 5개**: 운영 현황판 · 회원/인증 관리 · 공고 관리 · 신고/분쟁함 · 스킨/설정
- **실시간 스킨 스위치**: `블랙 + 라임` ↔ `아이보리 + 라임`(내부 값 `white-lime`, 2026-12-24 미색 팔레트로 개편 — 바탕 `#F1EADB` · 크림 카드 `#FBF6EA` · 흑갈색 글씨 `#1C1810` · 선 대신 색 구분) 카드를 누르면 `PUT /api/admin/theme` → D1 `app_settings.theme_skin` 저장 → `laim.co.kr/` 메인 웹과 `/app/` 라임 앱이 `/api/config` 를 읽어 즉시 반영(앱은 진입 시 + 20초마다, 메인 웹은 진입 시 + 15초마다).
- **관리자 판별** (`functions/_lib/admin.ts`): `users.is_admin = 1` 이거나 휴대폰 번호가 `ADMIN_PHONES`(환경변수, 기본 `01094978540`)에 포함.
- **마이그레이션**: `migrations/0003_app_settings_and_admin.sql` — `app_settings` · `users.is_admin` · `reports` 추가(비파괴). `ALTER TABLE users ADD COLUMN is_admin` 은 한 번만 실행해야 하므로 적용 전 `PRAGMA table_info(users)` 로 확인합니다.

### 추가 API

| 메서드 · 경로 | 설명 |
| --- | --- |
| `GET /api/config` | 공개 설정 — `{ ok, themeSkin: 'black-lime' \| 'white-lime' }` |
| `POST /api/reports` · `GET /api/reports` | 앱 안전·신고 센터에서 신고 접수(로그인) / 내 신고 내역 |
| `GET /api/admin/stats` | 운영 현황판 지표 (관리자 전용) |
| `GET /api/admin/users` · `PATCH /api/admin/users/:id` | 회원 목록(전화번호 마스킹) / `isAdmin`·`verifiedBiz`·`verifiedPhone` 토글 |
| `GET /api/admin/jobs` · `PATCH /api/admin/jobs/:id` · `DELETE /api/admin/jobs/:id` | 공고 목록 / 숨김(마감)·모집중 복구 / 삭제 |
| `GET /api/admin/reports` · `PATCH /api/admin/reports/:id` | 신고/분쟁함 목록 / 상태(`접수`·`검토중`·`처리완료`·`기각`) 변경 |
| `PUT /api/admin/theme` | `{ themeSkin }` 검증 후 `app_settings` 저장 |
| `POST /api/admin/ops-ticket` | (관리자) 앱→콘솔 바로 입장용 1회용 티켓 발급 `{ ok:true, ticket, expiresAt }` (60초) |
| `POST /api/admin/ops-ticket/claim` | `{ ticket }` → 콘솔 세션 토큰 `{ ok:true, token }`. 만료·재사용 401 `invalid_ticket`, 권한 회수 403 `forbidden` |

- `/api/admin/*` 는 모두 로그인 세션 + 관리자 권한 필수입니다(미로그인 401, 비관리자 403).

---

## 견적서 공유 링크 (2026-12-24)

견적 스튜디오(`/quote/`)에서 발행한 견적서를 고객에게 **읽기 전용 링크**로 보낼 수 있게 D1 에 저장한다.

- **테이블**: `quote_share` — `migrations/0007_quote_share.sql` (비파괴, 새 테이블만 추가). `id, payload, edit_key_hash, rev, ip_hash, created_at, updated_at`.
- **고객 링크 형식**: `https://laim.co.kr/q/<12자리 id>` — 추측 불가능한 무작위 id(헷갈리는 i·l·o·0·1 제외 31글자, 약 59비트). `/q/<id>` 는 OG 미리보기(카카오톡·문자 풍선)용 HTML 을 돌려주고 곧바로 `/quote/?id=<id>` 로 넘어간다. 기존 `/quote/?id=<id>` 링크도 그대로 열린다(하위호환).
- **payload**: `{ v:1, quote, theme, contact }` JSON — 견적 데이터 전체 + 디자인 템플릿(`theme`) + 상담 번호. 고객은 다른 기기에서 열어도 같은 테마로 본다.

| 메서드 · 경로 | 설명 |
| --- | --- |
| `POST /api/quote/publish` | `{ quote, theme?, contact? }` → 새 링크 `{ ok:true, id, url, editKey, updated:false, rev:1 }` (201). 같은 견적을 다시 발행할 때는 `{ quote, theme?, contact?, id, editKey }` 를 보내면 **같은 링크 주소를 최신 내용으로 덮어쓴다**(200, `updated:true`, `rev` 증가). `editKey` 는 발행 응답에서 한 번만 알려 주며 서버에는 SHA-256 해시만 저장한다 — 관리자 기기의 보관함(`iqp_quotes_index` 항목의 `shareId`·`shareKey`, 공개 견적 `iqp_published`)에만 보관된다. 키가 없으면 새 링크가 만들어진다. |
| `GET /api/quote/share?id=<id>` | 고객 화면용 읽기 전용 견적서 `{ ok:true, id, quote, theme, contact, rev, createdAt, updatedAt }`. 없으면 404 `{ ok:false, code:'not_found', error }`. **id 목록·검색·공개 삭제 API 는 없다.** |
| `GET /q/:id` | (`functions/q/[id].ts`) 공유 견적서의 OG 미리보기 HTML — `og:title`(`현장명 견적서`, 현장명이 없으면 `견적서`)·`og:description`(`견적서 확인하기`)·`og:image`(항상 고정 `https://laim.co.kr/img/sugonggan-og.jpg`, 1200×630 수공간 로고 배너)·`og:url` 등 + meta refresh/JS 로 `/quote/?id=<id>` 이동. 미리보기에는 금액·평형·기간·부가세·시공 사진을 싣지 않는다. `/quote/` 정적 HTML 의 기본 OG 메타도 같은 값. 없는 id 는 404 안내 HTML. 크롤러와 브라우저 모두 같은 HTML 을 받는다. |

- **제한**: 본문 약 600KB(초과 시 413 + 한국어 안내 — AI 공간 이미지를 많이 넣으면 넘을 수 있음), `<script>`·`javascript:` 문구 거부, 같은 IP 에서 한 시간에 새 링크 40개까지(429).
- **운영**: 링크 갱신은 같은 주소를 유지하므로 이미 고객에게 보낸 링크도 최신 견적서를 보여 준다. 테스트로 만든 행은 `wrangler d1 execute laim-db --remote --command "DELETE FROM quote_share WHERE id='...'"` 로 지운다.

---

## 견적 스튜디오 관리자 계정 — 대표 · 운영자 (2026-12-24)

견적 스튜디오(`/quote/`)의 관리자 로그인이 브라우저 localStorage 단일 계정에서 **서버(D1) 계정 2단계 권한**으로 바뀌었다. 운영자는 자기 폰·다른 기기에서 그대로 로그인할 수 있다.

- **역할**: `owner`(대표 — 비밀번호 바꾸기 · 운영자 관리 · 상담 연락처 · 로그아웃) / `operator`(운영자 — 내 비밀번호 바꾸기 · 로그아웃만. 운영자 관리·상담 연락처는 화면에도 없고 API 도 403).
- **테이블**: `migrations/0008_quote_admin.sql` (추가 전용) — `quote_admin`(user_id 소문자 정규화·PBKDF2-SHA256 해시·role·active), `quote_admin_session`(Bearer 토큰의 SHA-256 해시만, 만료 30일), `quote_admin_login_attempt`(같은 IP 1시간 10회 실패 제한).
- **대표 부트스트랩**: `quote_admin` 에 owner 가 하나도 없을 때만 첫 로그인에 쓴 아이디·비밀번호로 owner 를 만든다(조건부 INSERT — 동시 요청에도 한 명). owner 가 생긴 뒤에는 새 owner 를 만드는 API 가 없다.
- **운영자 발급**: 대표가 설정에서 운영자 아이디를 발급 → 비밀번호를 비우면 서버가 추측 불가능한 8자리 임시 비밀번호를 만들어 그 응답에서 한 번만 보여 준다. 운영자가 잊어버리면 대표가 '비밀번호 초기화'로 새 임시 비밀번호를 발급(기존 세션 모두 끊김). 사용 중지/다시 사용/삭제 가능 — 대표 계정은 중지·삭제·초기화 불가.

| 메서드 · 경로 | 설명 |
| --- | --- |
| `POST /api/quote-admin/login` | `{ id, pw }` → `{ ok:true, token, id, role }`. 틀린 자격 401 `invalid_credentials`, 사용 중지 403 `account_disabled`, 같은 IP 1시간 10회 실패 시 429 `too_many_attempts`. owner 가 없으면 첫 로그인이 owner 부트스트랩. |
| `POST /api/quote-admin/logout` | Bearer 세션 삭제 (`{ ok:true }`) |
| `GET /api/quote-admin/me` | `{ ok:true, id, role }` — 새로고침 뒤 로그인 복원 |
| `POST /api/quote-admin/change-password` | `{ oldPw, newPw }` 본인 비밀번호 변경 (지금 세션만 남기고 다른 기기 세션은 끊음) |
| `GET /api/quote-admin/users` | (대표) 계정 목록 `{ ok:true, users:[{ id, role, active, createdAt }] }` |
| `POST /api/quote-admin/users` | (대표) `{ id, pw? }` 운영자 발급 → 201 `{ ok:true, id, role:'operator', tempPassword? }`. id 영문·숫자 3~20자(대소문자 무시), 중복 409 `id_exists` |
| `POST /api/quote-admin/users/:id/reset-password` | (대표) 새 임시 비밀번호 `{ ok:true, id, tempPassword }`, 그 운영자 세션 모두 끊김 |
| `PATCH /api/quote-admin/users/:id` | (대표) `{ active: true\|false }` 사용 중지/다시 사용 |
| `DELETE /api/quote-admin/users/:id` | (대표) 운영자 계정 삭제 |

- 인증은 `Authorization: Bearer <token>` 헤더. 토큰 원문은 로그인 응답에서만 내려가고 D1 에는 SHA-256 해시만 저장한다.
- 클라이언트는 토큰을 sessionStorage(`iqp_admin_session`)에만 두고, 새로고침하면 `GET /api/quote-admin/me` 로 `state.admin = {id, role, token}` 을 복원한다.
- **운영**: 테스트로 만든 계정·세션 정리 — `wrangler d1 execute laim-db --remote --command "DELETE FROM quote_admin_session; DELETE FROM quote_admin; DELETE FROM quote_admin_login_attempt"` (owner 가 0명이 되면 다음 첫 로그인이 다시 대표 부트스트랩이 된다).

---

## 운영 콘솔 확장 — 12종 기능 (2026-12-26)

- **콘솔 메뉴 11개**: 운영 현황판 · 회원/인증 관리 · 공고 관리 · 구직글 관리 · 신고/분쟁함 · 인증 심사 · 커뮤니티 · 견적 상담 · 공지 · 푸시 · 작업 로그 · 스킨/설정
- **지연 스키마 보강**: `functions/_lib/schema.ts` 의 `ensurePlatformSchema()` 가 첫 요청에서 컬럼/테이블을 자동 보강한다(`migrations/0012_admin_enhancements.sql` · `0013_platform_features.sql` 은 같은 내용의 수동 마이그레이션).
- **회원 정지(기간제 · 영구)**: `users.banned_at / banned_until / banned_reason`. `PATCH /api/admin/users/:id` 에 `banned: true` + `bannedDays`(1~3650, `bannedUntil` epoch ms 도 가능) → 기간 정지, `bannedDays: null/0/생략` → 영구 정지, `banned: false` → 해제. 정지 즉시 세션 삭제, `requireUser` · PIN/OTP 로그인에서 정지 차단(만료된 `banned_until` 은 자동 해제로 간주). 관리자 · 본인 계정은 정지/삭제 불가.
- **회원 강제 탈퇴**: `DELETE /api/admin/users/:id` (관리자 · 본인 불가, 세션 · 푸시 토큰 정리 후 삭제).
- **구직글 관리**: `GET /api/admin/seekers?q=` · `DELETE /api/admin/seekers/:id`.
- **신고 상세**: `GET /api/admin/reports/:id` — 대상 회원 · 공고 · 구직글 · 채팅방 + 최근 메시지 50건 + 증거 사진. 채팅 메시지는 이 신고 상세를 통해서만 열리고, 열리면 `admin_logs` 에 `report.view_chat`(target_type `report`, target_id 신고 id, detail roomId)으로 반드시 기록된다. 상태 변경 시 신고자에게 앱 알림 + 푸시.
- **신고 증거 사진**: `POST /api/reports` 에 `evidenceUrl`(data:image/… 또는 https://) — `reports.evidence_url`.
- **공지 · 전체 푸시**: `POST /api/admin/broadcast` `{ title, body, sendNotice, sendPush }`. 앱 알림은 `notices`(kind `system`) 로 정지 중이 아닌 회원 전원, 푸시는 `push_tokens` 로 100건 단위 발송(`DeviceNotRegistered` 토큰 정리).
- **견적 상담**: `GET /api/admin/quote-requests` — `quote_request` + `quote_share` 를 합쳐 최근 100건.
- **작업 로그 · 샘플 정리**: `GET /api/admin/logs` (최근 100건), `GET /api/admin/seed-cleanup` (미리보기), `POST /api/admin/seed-cleanup` `{ confirm: 'DELETE_SEED' }` — `id LIKE 'seed-%'` 인 회원/공고/구직글만 삭제. 관리자 동작(회원 정지/해제/수정/삭제 · 공고 상태/삭제 · 구직글 삭제 · 신고 상태/채팅 열람 · 공지·푸시 · 샘플 정리 · 인증 심사 · 커뮤니티 삭제)은 `admin_logs` 에 남는다.
- **사업자/자격 인증 서류**: `POST /api/me/verify-request` `{ kind: 'biz'|'license', docDataUrl, note? }`, `GET /api/me/verify-request`, `GET /api/admin/verifications`, `PATCH /api/admin/verifications/:id` `{ status: '승인'|'반려', adminNote? }` — 승인 시 `users.verified_biz = 1`, 승인/반려 모두 회원에게 알림 + 푸시. `verification_requests` 테이블.
- **작업 확정 취소 · 노쇼**: `POST /api/rooms/:roomId/cancel` `{ reason, kind: 'cancel'|'noshow' }` — `room.status === '작업확정'` 이고 취소 전일 때만. `rooms.status` · `applications.status` 는 CHECK 제약으로 `'취소'` 를 저장할 수 없어 `rooms.cancelled_at / cancel_*` · `applications.cancelled_at` 으로 표시하고 DTO `status` 를 `'취소'` 로 내려준다(테이블 재생성은 D1 ON DELETE CASCADE 로 메시지가 지워질 수 있어 하지 않음). 공고는 `모집중` 복구 + `confirmed_with` 해제, 시스템 메시지 · 상대 알림/푸시 · 실시간 갱신. `noshow` 면 `reports` 에 `노쇼` 접수 초안(target_type `chat`)을 만들어 운영진이 확인한다(신뢰도 자동 차감 없음).
- **devCode 안전 스위치**: `auth/otp/request` — 알리고 자격증명(`ALIGO_API_KEY` · `ALIGO_USER_ID` · `ALIGO_SENDER`)이 없을 때만 `devCode` 를 돌려주고, 설정되면 발송 실패 시에도 절대 내려주지 않는다(실패 시 502 `sms_failed`).
- **커뮤니티 · 차단 목록 D1**: `GET/POST /api/blocks`, `DELETE /api/blocks/:id` (`user_blocks`), `GET/POST /api/community`, `DELETE /api/community/:id` (`community_posts`, 소프트 삭제), 관리자 `GET /api/admin/community`, `DELETE /api/admin/community/:id`.
- **관리자 로그인 실패 제한**: 관리자 휴대폰 번호의 PIN/OTP 로그인 실패를 IP 해시 기준 10분에 5회로 제한(`admin_login_attempts`), 초과 시 429 `too_many_attempts`.
- **CSV 내보내기**: 콘솔에서 회원 목록 · 신고 내역을 UTF-8 BOM CSV 로 내려받는다(클라이언트 생성).

---

## 3D 스캔 치수 받기 — 라임 앱 RoomPlan → 견적 스튜디오 (2026-12-26)

라임 iOS 앱의 3D 공간 스캔 결과에서 `수공간 견적 스튜디오로 보내기`를 누르면 여는 주소로 스캔 요약 치수를 넘겨받는다. 서버·DB 변경 없음(정적 HTML 안의 순수 함수 + `localStorage['iqp_scan_import']`).

- **주소 형식**: `/quote/?scan=1&fa=<바닥㎡>&wa=<벽㎡>&ch=<평균 천장고 m>&pm=<둘레 m>&dn=<문>&wn=<창문>&on=<개구부>&wl=<벽 수>&rm=<방 수>[&fe=1]`
  - `wa` 는 문·창문·개구부 면적을 빼지 않은 스캔 겉면적, `fe=1` 이면 바닥 면적이 벽 위치로 추정한 값. 벽별 치수 전체는 URL 에 싣지 않는다(요약만).
  - `quote/index.html` 의 `4b. 3D 스캔 치수 받기 (SCAN:START ~ SCAN:END)` 블록: `parseScanParams` → 값 범위 검증(바닥 0.5~2000㎡, 천장고 0.5~10m, 개수 0~99 등) → `iqp_scan_import` 에 저장 → `history.replaceState` 로 주소에서 `scan·fa·…` 파라미터 제거(새로고침해도 다시 들어오지 않음). `?id=` 공유 링크·`?demo=1` 체험 모드와 겹치지 않는다(체험 모드에서는 메모리 저장소).
- **화면**
  - 관리자 스튜디오 상단 **3D 스캔 바** (`#scanImportBar`, 보관함·상담 정리·견적 다듬기 공통): 받은 치수 요약 + `이 치수로 새 견적 시작`(상담 정리로) · `치수만으로 견적 다듬기`(공정을 모두 꺼 둔 초안을 바로 견적 다듬기로) · `지우기`.
  - **상담 정리**의 `상담 내용 정리하기`: `parseConsultation(text, { scan })` — 상담 메모에 평형·면적이 없으면 스캔 값으로 평형(`4.6평형 (15.1㎡)` 형식)·평당 추정 기준을 채운다. 메모에 직접 적은 평형이 있으면 그쪽이 우선. 평형·면적 정규식이 소수(`17.5평`, `56.2㎡`)를 읽도록 넓어졌다.
  - **견적 다듬기(STEP 2)**: 견적 초안에 `scan` 이 붙어 있으면 스캔 카드(치수 요약 · `평형에 넣기` · `이 견적에서 스캔 치수 빼기`)가 보인다. `scan` 은 `normalizeQuote`·보관함 저장·발행 payload 를 그대로 따라간다.
- **검증**: 390×844 헤드리스 크롬 스모크 32개 통과(체험 모드 · 관리자 세션 모의 `/api/quote-admin/me` · 기존 샘플 상담 분석 34평형/6,320만원 회귀 포함, 콘솔 오류 0). 스크린샷: `/workspace/tmp/quote-shots/`.

---

## 프로젝터 매핑 사진 AI 진단 (Gemini Vision, 2026-12-26)

매핑 도구(`도구 → 매핑`)가 현장에서 찍은 프로젝터 투사 사진을 보내면, Gemini 가 어긋난 부분과 손으로 조정할 동작을 한국어 코치 문장으로 돌려주는 API다.

| 메서드 · 경로 | 설명 |
| --- | --- |
| `POST /api/mapping/diagnose` | 본문 `{ imageBase64, mimeType?, context? }` → `{ ok:true, status, summary, speech, steps, blendTip, colorCheck, projectorSettings, fineTune, question?, model, latencyMs }` |
| `POST /api/mapping/live-token` | 본문 `{ context? }` → 15분 일회용 Gemini Live 임시 토큰 `{ ok:true, token, model, wsUrl, expireTime, newSessionExpireTime, expiresInSec, newSessionExpiresInSec, systemInstruction, setupLocked, latencyMs }` |
| `POST /api/home/command` | 본문 `{ text }`(1~200자) → 자연어 의도 `{ ok:true, action, query?, dong?, process?, role?, urgent?, toolId?, tab?, draftTitle?, draftPay?, draftDate?, dateFilter?, reply?, model, latencyMs }` (Gemini `gemini-3.5-flash-lite`) |
| `POST /api/home/transcribe` | 본문 JSON `{ audioBase64, mimeType? }` 또는 원시 오디오 바이트(최대 12MB) → `{ ok:true, transcript, engine:'workers-ai'|'gemini', model, latencyMs }` |

- **입력**: `imageBase64` 는 순수 base64 또는 `data:image/png;base64,…` data URL(자동 제거, data URL 의 MIME 도 인식). 6MB(base64 문자) 초과는 413. `mimeType` 은 `image/jpeg` · `image/png` · `image/webp`(기본 `image/jpeg`, `image/jpg` 허용).
- **`context`(선택)**: `{ projectors: '1'|'2h'|'2v', wallType: 'flat'|'corner'|'curved', symptom?, overlapPct?(0~60), gamma?(1~3.2), note? }` — 2대(`2h` 가로 · `2v` 세로)면 A 고정·B 조절로 안내하고, 기하가 맞기 전에는 Soft Edge 를 끄게 안내한다.
- **응답**: `status` 는 `aligned` | `needs_adjust` | `retake`, `summary` 한 줄 진단(40자 이내), `speech` 귀로 듣고 바로 손이 움직이는 1~2문장 존댓말(+ 필요하면 컬러·설정 조치 1문장), `steps` 최대 3개 `[{ target, action, reason }]`, `blendTip` 엣지 블렌딩·감마(기본 2.2) 한 줄 팁. 사진이 너무 어둡거나 흔들리면 지어내지 않고 `retake` 로 안내한다.
- **추가(선택) 필드 — 2026-12-26 업그레이드** (기존 `status/summary/speech/steps/blendTip` 은 그대로, 모르는 앱은 무시하면 된다):
  - `colorCheck`: `{ brightness, colorTemp, rgbAdjust, contrast }` — 2대(A/B) 좌·우(또는 위·아래) 밝기·명암·색온도·RGB Gain/Bias 조정 방향. 판단이 어려우면 `"판단 불가 — 밝은 흰색/그레이 테스트 화면에서 다시 확인하세요."`
  - `projectorSettings`: 최대 4개 `[{ item, check }]` — 프로젝터 본체 OSD 체크(키스톤 0/최소·렌즈 시프트·에코/램프 모드 두 대 동일·색온도 프리셋 통일·감마 2.2·자동 대비 OFF 등)
  - `fineTune`: 거의 맞은 상태에서의 마지막 1~2px·1~2단계 초미세 조정 팁 한 줄
  - `question?`: `{ text, options: [2~4개] }` — 사진으로 알 수 없는 것(에코 모드·키스톤 숫자·어느 쪽이 A인지 등)을 짐작하지 않고 물어볼 때만. 없으면 생략.
- **실시간 음성 코치**: `POST /api/mapping/live-token` 이 `systemInstruction` 에 같은 원칙(프로젝터 설정 체크·좌/우 컬러 매칭·1~2단계 초미세 조정, 안 보이는 것은 추측하지 않고 / 짧게 질문하며 대화)을 담아 15분 일회용 토큰에 잠근다.
- **오류**: `400 bad_request`(본문·형식·context 검증) · `413 payload_too_large` · `405 method_not_allowed` · `429 too_many_requests`(같은 IP 10분 20회) · `502 ai_failed/ai_unreachable/ai_timeout/ai_invalid_response/ai_blocked/ai_rate_limited` · `503 ai_not_configured`(`GEMINI_API_KEY` 미설정 — 다른 기능은 영향 없음).
- **모델 · 키**: 기본 `gemini-3.5-flash-lite` (`gemini-2.5-flash` 는 신규 사용자에 404 `no longer available to new users` 로 막혀 있어 Google 이 권고한 대체 모델 사용). `GEMINI_API_KEY` 는 Cloudflare Pages `laim-web` production Secret(`secret_text`)으로만 두고, 로그·오류 응답에 키를 남기지 않는다.
- **호출 예**(앱): `POST https://laim.co.kr/api/mapping/diagnose`, `Content-Type: application/json`, `{ "imageBase64": "data:image/jpeg;base64,…", "context": { "projectors": "2h", "wallType": "flat" } }` → 3초 안팍에 위 JSON 응답. CORS 는 기존 `/api/*` 규칙 그대로다.

---

## 걷기 스캔 3D(가우시안 스플래트) 복원 프록시 + 뷰어 (2026-12-26, 빌드 21)

라임 앱 `도구 → 3D 스캔 → 걸으며 3D 스캔`(빌드 21+)이 걷는 동안 모은 프레임을 **Modal GPU 3D 복원 서버 `laim-splat-gpu`** 로 넘기고,
완성된 `.splat` 을 앱 안 WebView 뷰어로 여는 경로다. **Modal 의 Bearer 토큰은 서버(이 Functions)에만 있고 앱에는 내려가지 않는다.**

| 메서드 · 경로 | 설명 |
| --- | --- |
| `GET /api/splat/jobs` | `{ ok:true, configured:boolean, presets:['fast','standard','quality'], maxImages:120 }` — `configured:false` 면 아직 환경변수 미설정(앱이 "준비 중" 안내) |
| `POST /api/splat/jobs` | `multipart/form-data`: `images` 파일 1~120장(JPEG/PNG/WebP, 장당 25MB, 전체 80MB 이하) + `quality=fast\|standard\|quality` → Modal `POST /jobs` 로 그대로 전달 → `202 { ok:true, job_id(24hex), status, poll_interval_sec, status_url, result_url }` |
| `GET /api/splat/jobs/{id}` | 잡 상태 — `{ ok, job_id, status:queued\|running\|done\|failed, stage:extracting\|colmap\|training\|exporting, progress(0~1), error, gaussians, result_url, result_url_ply, created_at, finished_at }` (Modal 응답의 결과 주소를 이 프록시 주소로 바꿔 내려 준다) |
| `GET /api/splat/jobs/{id}/result?format=splat\|ply` | 완성된 `.splat`(32B/개) / `.ply` 스트림 — 뷰어가 같은 출처에서 fetch (끝나기 전 409 `splat_not_ready`, 없으면 404) |
| `GET /splat/viewer?job={id}&v=1` | 정적 WebGL2 가우시안 뷰어 (CDN 의존 0, `viewer_test.html` 개선판 · 파일은 `splat/viewer.html`, Cloudflare Pages 가 `.html` → `/splat/viewer` 로 308 리다이렉트하므로 앱은 `/splat/viewer` 를 쓴다). `?job=` 이 있으면 그 잡의 결과를 바로 연다 (`?embed=1`: 샘플·파일열기 버튼 숨김) |

- **설정 (Cloudflare Pages `laim-web` → Settings → Variables and Secrets, Production)** — 이 두 개가 없으면 `/api/splat/*` 는 503 `splat_not_configured` 를 돌려주고 앱은 "3D 복원 서버가 아직 준비 중" 안내만 띄운다(다른 기능은 영향 없음):
  1. `SPLAT_API_TOKEN` (Secret) — Modal Secret `laim-splat-api` 의 `SPLAT_API_TOKEN` 과 같은 값 (Modal `POST /jobs` 의 `Authorization: Bearer` 토큰)
  2. `SPLAT_API_URL` (Variable) — `modal deploy modal_app.py` 후 나온 주소, 예: `https://<워크스페이스>--laim-splat-gpu-api.modal.run` (https 만 허용, 끝 슬래시는 알아서 제거)
- **오류 코드**: `503 splat_not_configured` · `400 splat_bad_request`(Modal 400) · `413 payload_too_large` · `429 splat_busy`(Modal 429 동시 잡 초과) · `502 splat_auth`(토큰 불일치) · `502 splat_unreachable`/`splat_upstream_error`/`splat_invalid_response` · `404 not_found`(잡 없음·14일 보관 만료) · `409 splat_not_ready`.
- **보안 메모**: 잡 ID 는 24자리 hex 난수(96비트)라 주소를 아는 사람만 상태·결과를 볼 수 있다(앱에서 로그인 없이 보기 위함). 토큰·Modal 주소는 응답·오류·로그에 남기지 않는다.
- **뷰어 기능** (`splat/viewer.html`): ① 장면 자동 맞춤(가우시안 중앙값=방 한가운데, 크기에서 이동범위·속도 계산) ② 드래그 둘러보기 · ▲▼◀▶(바라보는 방향으로 걷기 → 계단·경사) · 두 손가락 나란히 밀기=앞으로 걷기 · 핀치=확대 ③ **[치수] 패널**: 두 지점 탭 → 가장 가까운 가우시안 중심을 3D 점으로 골라 거리 표시(핀은 시점 따라 이동), 실제 거리(m) 입력으로 눈금 보정(보정 전에는 "단위/추정") ④ **이름으로 묻기**: 앱이 `LaimSplatViewer.setDims([...])`로 붙여 준 RoomPlan 실측 치수(문·창문·벽·천장·바닥)에서 검색 ⑤ WebView 이벤트 `ready / loaded / error / measure` 를 `postMessage` 로 보낸다.
- **아직 없는 것**: Modal 서버는 미배포(결제수단 등록 대기). 그리고 ARKit 경로(`path.json`)와 스플랫 좌표를 잇는 정렬(Umeyama)은 서버가 COLMAP 카메라 중심을 내보내야 해서 미구현 — 지금 뷰어의 치수는 "추정"으로 표시된다.

### 3D 서버 자동 켜기·자동 끄기 + 결과 영구 보관 (2026-12-26 밤 · 빌드 22 OTA)

SaladCloud GPU 컨테이너 그룹 `laim-splat-gpu`(RTX 3090 · $0.127/h)를 앱 [3D로 만들기] 한 번으로 알아서 켜고 끈다.
**흐름**: 앱이 `POST /api/splat/server/wake` → 꺼져 있으면 Salad `POST …/containers/laim-splat-gpu/start`(202) → 앱이 `GET /api/splat/server` 을 5초쯤 간격으로 폴링(보통 4~7분, `elapsedSec · etaMinSec 240 · etaMaxSec 420`) → 게이트웨이 `/health` 가 OK(`state:'ready'`)가 되면 앱이 **다시 누르지 않아도 자동으로 업로드**(`POST /api/splat/jobs`) → 잡 완료(`done`)를 받는 그 자리에서 결과를 영구 보관소에 올리고 → 다른 활성 잡이 없으면 `POST …/stop`.

| 메서드 · 경로 | 설명 |
| --- | --- |
| `GET /api/splat/server` | `{ ok, configured, autoPower, state: ready\|starting\|stopping\|stopped\|failed\|unknown\|unavailable, elapsedSec, etaMinSec, etaMaxSec, leaseUntil, leaseLeftSec, activeJobId, storage, checkedAt }` — 켜지는 않는다. 떠 있는데 임대(lease)가 끝난 유휴 서버면 그 자리에서 내린다(`stopping`) |
| `POST /api/splat/server/wake` | 자동 켜기(idempotent) — `ready` 면 바로, 꺼져 있으면 start 를 걸고 `starting`. 이미 기동 중이면 start 를 다시 부르지 않고 임대도 연장하지 않는다. 오류 `503 splat_not_configured` · `503 splat_power_unavailable`(SALAD_API_KEY 없음) · `502 splat_wake_failed` |
| `POST /api/splat/server/reap` | 유휴 자동 끄기 — `laim-ws` Worker cron(`* * * * *`, 매분)이 부른다. 잡이 있으면 절대 끄지 않고(`job_active`), 없고 임대가 끝났으면 stop(`lease_expired`), 기동 중 임대(12분) 초과면 stop(`start_timeout`). 완료됐는데 아직 보관 전인 잡이 있으면 여기서 보관한다. 로그인 없이 불러도 안전(유휴일 때만 내림) |
| `GET /api/splat/jobs` | 위에 `autoPower · storage(r2\|d1\|none) · serverReady` 추가 |
| `POST /api/splat/jobs` | GPU `/health` 가 실패하면 Salad start 를 걸고 `503 { ok:false, code:'splat_waking', state, elapsed_sec, eta_min_sec, eta_max_sec, retry_after_sec:5 }` (구버전 앱에도 이 문구가 그대로 보인다). 성공하면 D1 `splat_jobs` 에 등록 |
| `GET /api/splat/jobs/{id}` | 위에 `stored · storage · stopped` 추가. 보관된 잡은 GPU 가 꺼져 있어도 D1 만으로 `done` 을 답한다. `done` 을 처음 받으면 그 자리에서 보관(R2 또는 D1 대체) → 다른 활성 잡이 없으면 stop |
| `GET /api/splat/jobs/{id}/result?format=splat\|ply` | 보관본(R2 → D1 대체)을 먼저 서빙 → GPU 가 꺼진 뒤에도 뷰어·내려받기 동작 |

- **결과 영구 보관 (`_lib/splatStore.ts`)**:
  - **R2 (권장)** — `SPLAT_RESULTS` 바인딩(`[[r2_buckets]] bucket_name="laim-splat-results"`, `wrangler.toml` 에 주석으로 준비). 키 `splat/<jobId>/room.splat` · `room.ply` · `meta.json`. R2 는 대시보드에서 카드 등록으로 구독을 켠 뒤 `npx wrangler r2 bucket create laim-splat-results` → 주석 해제 → 재배포.
  - **D1 대체 보관 (지금 바로 동작)** — R2 바인딩이 없으면 같은 `DB` 에 `.splat` 만 1.2M 글자 base64 조각(`splat_result_chunks`)으로 나눠 보관한다. 무료 D1 DB 한도(500MB)를 지키려 최근 6건만 남기고 오래된 것은 지운다. `.ply` 와 12MB 넘는 `.splat` 은 대체 보관하지 않는다(`404 not_found · 이 결과는 .splat 만 보관돼 있어요`). R2 를 켜면 코드 변경 없이 R2 경로가 쓰인다.
    - ⚠️ base64 변환은 V8 내장 `Uint8Array.toBase64/fromBase64` 를 써서 CPU 를 줄였지만(4.6MB ≈ 13ms · 12MB ≈ 15ms, JS 루프는 67~147ms), Workers Free CPU 한도(10ms/요청)에 가까워 한도 초과(Error 1102)를 만날 수 있다. 뷰어 로딩이 가끔 실패하면 R2 를 켜는 것이 답(스트림 서빙이라 CPU 거의 없음).
  - 보관에 실패하면 GPU 를 끄지 않고 15분(`SPLAT_ARCHIVE_FAIL_GRACE_MS`)만 남겨 둔 뒤 reaper 가 정리한다. 잡이 실패하면 5분(`SPLAT_FAILURE_GRACE_MS`)만 남긴다.
- **안전장치**: D1 `splat_server`(1행: 상태 · `awake_at` · `lease_until` · `stop_requested_at`) · `splat_jobs`(활성 잡 · `stored_at` · 보관 잠금 `archive_started_at`) · `splat_results` · `splat_result_chunks`. 스키마는 첫 요청에 `ensureSplatSchema()` 가 지연 생성(`migrations/0017_splat_autopower.sql` 은 기록용 · 멱등). 임대는 wake 때 12분, 업로드 시작 5분, 잡 등록 20분이며 **잡(queued/running)이 있으면 임대와 무관하게 절대 끄지 않는다**. 50분 넘게 갱신이 없는 잡은 '활성'으로 보지 않는다(서버 JOB_TIMEOUT 35분 + 여유).
- **설정 추가 (Cloudflare Pages `laim-web` Production)** — `SALAD_API_KEY`(Secret, SaladCloud Public API 키 · vault `SALADCLOUD_API_KEY` 와 같은 값). 없으면 `autoPower:false` 가 되고 자동 켜기만 503 `splat_power_unavailable` — 수동으로 켜 둔 서버에서는 그대로 동작한다. 선택 변수: `SALAD_API_BASE`(기본 `https://api.salad.com/api/public`) · `SALAD_ORG`(laim) · `SALAD_PROJECT`(default) · `SALAD_GROUP`(laim-splat-gpu) · `SPLAT_DISABLE_ARCHIVE=1`(보관 끔, 테스트용).
- **Worker cron**: `ws/wrangler.toml` 에 `[triggers] crons = ["* * * * *"]` · `ws/src/index.js` 의 `scheduled()` 가 `POST https://laim.co.kr/api/splat/server/reap` 을 부른다(주소는 `SPLAT_REAP_URL` secret 으로 바꿀 수 있다). Pages Functions 에는 cron trigger 가 없어서 이미 배포된 이 Worker 를 쓴다. `cd ws && npx wrangler deploy` 로 반영.
- **검증**: 로컬 `wrangler pages dev` + 목 Salad/GPU(`tests/splat-autopower-mock.py` · `tests/splat-autopower-api-test.py`, 실행 `/workspace/tmp/splat-autopower-runlocal.sh 0|1`) — R2 없음(D1 대체) **53/53 + 키 없음 4/4**, 로컬 R2 바인딩 **53/53 + 4/4**.


---

## 홈 화면 구성 확장 — 생동감 모션 · 히어로 배너 · 메뉴 비주얼 (2026-12-26)

관리자 콘솔 `홈 화면 구성`(`/ops-k9m2/`)에서 앱 홈·메뉴의 움직임과 그림을 정한다. 기존 `sections` 계약은 그대로 두고 선택 필드만 덧붙여 **100% 하위 호환**이다.

- **저장**: `app_settings(key = 'home_config')` JSON 재사용(새 테이블 없음). 예전에 저장된 `{ sections }` 레코드에는 새 필드를 기본값으로 자동 병합해 돌려준다.
- **`GET /api/home-config`**(공개) · **`GET/PUT /api/admin/home-config`** 응답 `config`:
  ```json
  {
    "sections": [ { "key": "info|tools|jobs|community", "visible": true, "count": 3 } ],
    "motionEnabled": true,
    "heroBanner": {
      "enabled": true,
      "badge": "LIVE · 현장 플랫폼",
      "title": "오늘의 현장,\n라임 하나로 끝.",
      "subtitle": "3D 스캔부터 AI 매핑·구인구직까지",
      "imageUrl": "",
      "ctaLabel": "도구 열기",
      "ctaRoute": "/(tabs)/tools"
    },
    "menuVisuals": { "showImages": true, "style": "lime-glow" },
    "toolImages": { "scan": "https://…" }
  }
  ```
  - `motionEnabled` 기본 `true` — 앱 홈·메뉴 등장/눌림/은은한 모션 ON·OFF.
  - `menuVisuals.style` — `lime-glow`(라임 글로우) · `minimal`(미니멀) · `photo`(사진 강조), 기본 `lime-glow`.
  - `toolImages` — 도구별 이미지 URL override(`scan` · `mapping` · `pay` · `area` · `stair` · `tile` · `calc` · `unit` · `wmcam` · `dict` · `mat` · `level` · `color` 등). 키는 `^[a-z0-9][a-z0-9_-]{0,23}$`, 최대 30개. 빈 문자열 = 그 도구는 기본 그림.
- **PUT 검증** (위반은 `400 bad_request`):
  - 기존 `sections` 검증 그대로 — 배열 필수, 모르는 key · 중복 key · count 1~10 밖 · visible 비불리언 → 400, 빠진 key 는 기본값으로 채움.
  - **새 필드는 보낸 것만 변경** — 예전 콘솔처럼 `sections` 만 보내면 나머지 설정은 저장된 값을 유지한다. `toolImages` 는 보내면 그 내용으로 전체 교체(빈 값은 해제).
  - **이미지 URL(`heroBanner.imageUrl` · `toolImages[k]`)** 은 빈 문자열이거나 `https://` URL 만 허용. `javascript:` · `data:` · `http:` · 공백/따옴표/꺾쇠 포함 주소는 400(XSS 차단). 스킴은 소문자 `https://` 로 정규화.
  - **`heroBanner.ctaRoute`** 는 빈 문자열 · `/` 로 시작하는 앱 경로(예: `/(tabs)/tools`) · `https://` 주소만 허용(`javascript:` · `//evil.com` 차단).
  - 길이 상한: badge 40 · title 120(줄바꿈 허용) · subtitle 200 · ctaLabel 30 · ctaRoute 200 · 이미지 URL 500자. 모든 boolean 은 실제 `true`/`false` 만 받는다.
- **콘솔 `홈 화면 구성` 탭**: 맨 위에 ①「생동감 모션 · 비주얼 스타일」(모션 사용 토글 · 메뉴 가상 이미지 표시 토글 · 비주얼 스타일 3개 선택 · 메뉴 타일 예시) ②「홈 상단 히어로 배너」(배너 표시 토글 · 배지/제목/부제/버튼 문구/이동 경로/이미지 URL 입력 · 사진 썸네일 · 다크+라임 실시간 미니 미리보기 카드) ③「도구별 이미지 주소」(접힘 details, 도구별 https URL + 썸네일 + 입력된 개수) 카드가 추가됐다. 아래 기존 섹션 순서(↑/↓) · 보이기 · 개수 편집과 **저장 버튼 하나**로 전체를 PUT 한다. 클라이언트에서도 잘못된 URL 을 먼저 막는다.
- **적용 범위**: 이번 단계는 `laim-web` API + 콘솔까지. 라임 앱(`laim-app`) 홈·메뉴의 모션·배너·이미지 렌더링과 `laim.co.kr` 첫 화면(웹) 히어로 반영은 별도 작업이다(응답 필드는 그대로 준비돼 있음).
- **검증**: 로컬 `wrangler pages dev` + D1 사본으로 API 통합 테스트 65/65, 콘솔 Playwright(390×844 · 1280×800 · white-lime) 25/25 통과, `tsc --noEmit` 기저선 `auth.ts:36` 외 신규 오류 0. 스크린샷: `/workspace/verify-laim/home-cfg/`.

---

## 앱 내 1:1 음성 통화 — 신호 · 오디오 중계 (2026-12-26, 빌드 22)

라임 앱 1:1 채팅방에서 앱→앱 음성 통화를 건다. **새 네이티브 모듈 · 새 DO 클래스 · D1 컬럼 변경 없이** 기존 인프라를 재사용한다
(앱: expo-audio `AudioStream`(16kHz·int16·mono PCM) + `AudioPlaylist`(PCM→WAV 이어 재생) · 서버: 기존 RoomHub DO·ws-ticket·Expo 푸시).

- **테이블**: `calls` — `migrations/0016_calls.sql` (비파괴 · 새 테이블만). `functions/_lib/calls.ts` 의 `ensureCallsTable()` 이 첫 요청에서 같은 테이블을 지연 생성한다.
  - `status`: `ringing` → `active` → `ended` · `ringing` → `rejected`(거절) | `canceled`(발신자 취소) | `missed`(벨 45초 초과 · 부재중)
  - 통화 기록 카드는 기존 `messages` 의 `kind='system'`(sender NULL): **"📞 통화 2분 30초" · "📞 통화 거절" · "📞 부재중 통화"** — 문구 형식은 앱 `src/domain/call.ts` 의 `formatCallDuration` 과 같아야 한다.
- **신호 API** — `GET /api/rooms/:roomId/call` (지금 살아 있는 통화 하나 · `direction: incoming|outgoing` 포함) · `POST /api/rooms/:roomId/call` `{ action: 'invite'|'accept'|'reject'|'cancel'|'end', callId?, reason? }`:
  - `invite`(방 참여자) → `calls` ringing 행 · 받는 사람에게 실시간 WS `{type:'call', action:'invite', callId, roomId, fromName}` + Expo 푸시 `data:{type:'call', action:'invite', callId, roomId}` (APNs 키 연결 전에는 best-effort)
  - `accept`(받는 사람) → active · 발신자에게 `accept` 신호 · 양쪽 모두 오디오 채널(`/api/call-ws`) 오픈
  - `reject`(받는 사람) → **"📞 통화 거절"** 카드 + 발신자에게 `reject` 신호
  - `cancel`(발신자 · 벨 중, `reason:'timeout'` → `missed`) → **"📞 부재중 통화"** 카드 + 받는 사람에게 `cancel` 신호
  - `end`(양쪽 · 통화 중) → `duration_ms` 확정(accepted_at ~ now) · **"📞 통화 n분 n초"** 카드 + 상대에게 `end` 신호(멱등 — 중복 카드 없음)
  - 방 밖의 사람은 `roomContext` 가 403, 방이 취소·작업완료면 409 `room_closed`, 이미 통화가 있으면 409 `call_busy`.
  - 안전장치: `expireStaleCalls()` — 벨 45초 초과 ringing → missed, active 3시간 초과 → ended + 종료 카드(다음 조회·신호 때 정리).
- **오디오 중계** — `GET /api/call-ws?ticket=<1회용 ws-ticket>&callId=<callId>` (WebSocket 업그레이드)
  - Pages Function `functions/api/call-ws.ts` 와 workers.dev 예비 경로(`laim-ws.<계정>.workers.dev/api/call-ws`) 모두 **기존 ws_tickets 1회용 티켓 검증** + `calls` 참여자·`status='active'` 확인 후
    기존 `RoomHub` 클래스를 `call:<callId>` 이름의 DO 인스턴스로 불러 넘긴다 (**새 DO 클래스·마이그레이션 없음**).
  - DO 는 소켓을 **2개(발신·수신)** 만 받고(세 번째는 409 `call_full`), 클라이언트가 보낸 **바이너리 프레임(16kHz·16bit·mono PCM 100ms = 3200바이트)을 상대 소켓으로 그대로 중계**한다. 텍스트 프레임은 `ping`→`pong` 만.
  - 연결 시 `ready` → `{type:'call-peers', count}` 브로드캐스트(2가 되면 통화 시작) · 소켓이 끊기면 남은 한 명에게 `{type:'call-peer-left'}`.
  - 통화 소켓은 Hibernation API(`ctx.acceptWebSocket`) 사용 · attachment `{kind:'call'}` 로 채팅 소켓과 구분한다(기존 `user:<id>` 채팅 동작은 그대로).
- **배포 순서**: ① `functions/_lib/schema.ts` DDL 로 지연 생성되므로 D1 마이그레이션은 필수 아님(`wrangler d1 execute laim-db --remote --file migrations/0016_calls.sql` 는 선택) ② Pages(`laim-web`) 배포 ③ `cd ws && npx wrangler deploy` (RoomHub 통화 분기 반영 — Pages 보다 먼저 배포해도 무해).
- **비용(무료 플랜)**: DO 요청 100,000/일 · 수신 WebSocket 메시지는 20:1 로 계산(100개=5요청) · 발신 메시지 무료.
  100ms 청크면 양방향 합쳐 분당 약 1,200개 수신 메시지 = 약 60요청/분 → 하루 약 27시간 통화 여유. duration 한도 13,000 GB-s/일 ≈ 통화 약 28시간/일.
- **검증**: 로컬 `wrangler pages dev` + D1 사본으로 신호 API 44항목 중 40 통과(나머지 4는 로컬 환경에 ROOM_HUB 바인딩이 없어 ws-ticket 503 이거나 테스트 기대값 오류),
  로컬 `wrangler dev`(laim-ws) + WebSocket 2개로 DO 중계 14/14 통과(입장 검증 · call-peers · 바이너리 PCM 순서 중계 · ping/pong · peer-left · 재연결).



---

## 홈 하이브리드 AI 검색 · 음성 커맨드 (2단계, 2026-12-28)

라임 앱 홈 커맨드 바(`무엇이든 말하거나 검색...`)의 규칙 기반 빠른 명령 + AI 자연어 의도 파악 + 음성 입력.
**새 테이블 · 마이그레이션 · 바인딩 추가 없음** — 기존 `GEMINI_API_KEY` Secret 과 `wrangler.toml` 의 `[ai] binding = "AI"`(Workers AI)를 그대로 쓴다.

- **`POST /api/home/command`** (`functions/api/home/command.ts`) — 복잡한 자연어 하나를 아래 JSON 하나로 바꾼다.
  - `action`: `search` | `open_tool` | `filter_jobs` | `draft_job` | `open_tab` | `answer`
  - 필드: `query`, `dong`, `process`(24개 공정 허용값만), `role`(반장/팀·기공·준기공·조공·인부), `urgent`, `toolId`(11개 도구만), `tab`, `draftTitle`, `draftPay`, `draftDate`, `dateFilter`(선택 확장: 오늘·내일·이번 주), `reply`
  - 모델 `gemini-3.5-flash-lite`, `responseSchema` + `maxOutputTokens 600` + 짧은 시스템 프롬프트(오늘 한국시간 날짜 포함)로 토큰을 아낀다. 같은 IP 10분 60회 제한.
  - 앱 안 규칙 파서(`laim-app src/domain/homeCommand.ts`)가 먼저 처리하는 단순 명령(3D 스캔·수평기·줄자·물량 계산·일당·공고 쓰기·"송파 도배 급구"·"내일 목수 공고 올려줘" 등)은 이 API 를 부르지 않는다(0원 · 즉시).
  - 오류: 400(빈 text·형식·200자 초과) · 413 · 429 · 502 `ai_timeout`·`ai_rate_limited`·`ai_failed`·`ai_unreachable`·`ai_invalid_response`·`ai_blocked` · 503 `ai_not_configured`. 앱은 어떤 오류에도 멈추지 않고 기존 글자 검색 결과 + 안내 문구로 폴백한다.
- **`POST /api/home/transcribe`** (`functions/api/home/transcribe.ts`) — 짧은 음성 녹음 받아쓰기.
  - 1단계: `env.AI` 가 있으면 `@cf/openai/whisper-large-v3-turbo` 로 전사 (`engine: "workers-ai"`). 프로덕션에서 이 바인딩이 실제 동작함을 견적 받아쓰기(`/api/quote/transcribe`)와 이 엔드포인트로 확인했다.
  - 2단계: 바인딩이 없거나 실패하면 `GEMINI_API_KEY` + `gemini-3.5-flash-lite` 오디오 inlineData 전사로 폴백 (`engine: "gemini"`). 지시문 반복 같은 메타 응답은 빈 문자열로 걸러 낸다.
  - 둘 다 안 되면 503 `transcribe_unavailable`. 빈 오디오 400, 12MB 초과 413, 같은 IP 5분 30회 제한.
  - ⚠️ Gemini 무료 티어는 짧은 시간에 여러 번 부르면 429(quota)가 난다 — 평소에는 Workers AI 경로가 쓰이고, 그 경로가 실패했을 때만 Gemini 로 가므로 정상 상황에서는 무료 한도를 거의 쓰지 않는다.
- **검증**: 로컬 `wrangler pages dev`(Gemini 키만 주입 · AI 바인딩 없음)로 `/api/home/command` 입력 검증 7/7 + 자연어 의도 6건 + `/api/home/transcribe` Gemini 폴백(mp3·m4a·원시 바이트) 확인. `functions` tsc 는 기저선 `auth.ts:36` 외 0.

---

## 3D 스캔 USDZ 원격 공유 링크 `/s/:token` (2026-12-30 · 빌드 25)

앱에서 스캔한 RoomPlan USDZ 를 D1 에 조각으로 보관하고 **추측 불가능한 토큰 링크**로만 열람한다. 받는 사람은 로그인 없이 아이폰 사파리에서 AR Quick Look 으로 실제 공간에 띄워 본다. (검색·목록에 공개되지 않는다 — noindex · Referrer-Policy no-referrer · no-store.)

- **테이블**: `migrations/0027_scan_shares.sql` — `scan_shares(token PK, owner_user_id, label, total_bytes, received_bytes, total_chunks, received_chunks, state open|ready, views, created_at, updated_at)` · `scan_share_chunks(token, seq, data base64, bytes, PK(token, seq))`. `functions/_lib/scanShare.ts` 의 `ensureScanShareSchema()` 가 첫 요청에 같은 DDL 을 지연 생성(마이그레이션 파일은 기록용·멱등).
- **크기**: 조각 786,432바이트(768KB) → base64 1,048,576글자(D1 행 2MB 한도 아래) · 최대 **60MB** · 조각 수 `ceil(bytes / 786432)`.
- **API (로그인 = Authorization: Bearer, 본인만 · 남의 토큰은 404)**
  - `POST /api/scans/shares` `{label?, bytes}` → `201 { ok, token, url, label, bytes, chunk_bytes, total_chunks, max_bytes }` · 토큰은 128비트 난수 32자리 hex, `url = https://laim.co.kr/s/<token>`
  - `POST /api/scans/shares/:token/chunk?seq=N` — 본문은 원본 바이트 그대로(`application/octet-stream`, 정확히 그 조각 크기 — 마지막만 짧다). 같은 seq 재전송은 덮어쓰기(멱등). 오류 404 · 409 `share_closed` · 413 · 400
  - `POST /api/scans/shares/:token/complete` → `200 { ok, token, url, bytes, chunks, created_at }` (조각이 모자라면 409 `share_incomplete` · 중복 호출 200 `already:true`)
  - `GET /api/scans/shares` → 내 링크 목록(메타만) · `GET /api/scans/shares/:token` 상세 · `DELETE /api/scans/shares/:token` → 조각까지 삭제
- **공개 (토큰만 · 로그인 불필요)**
  - `GET /s/:token` (`functions/s/[token].ts`) — 200 HTML. `rel="ar"` 링크 `<a rel="ar" href="/s/:token/model.usdz"><img src="/img/scan-ar-poster.svg"></a>` → iOS Safari 에서 Apple AR Quick Look. 라벨은 사용자가 붙인 이름만, 사용자 정보·위치 없음. 페이지 조회수 +1.
  - `GET /s/:token/model.usdz` (`functions/s/[token]/[file].ts`) — `Content-Type: model/vnd.usdz+zip` · `Content-Disposition: inline` · `Accept-Ranges: bytes` · 단일 Range 206 / 416 · HEAD. D1 조각을 4개씩만 읽어 `FixedLengthStream` 으로 스트림(Content-Length 유지).
  - 없는 토큰·형식 오류·아직 ready 전 → 404 안내(HTML/텍스트).
- **검증**: `bash tests/scan-share-runlocal.sh` — 로컬 `wrangler pages dev` + D1 로 64항목 통과 (인증 401 · 검증 400/413 · 소유자만 404 · 조각 멱등 · 미완료 409 · 공개 페이지 헤더·rel=ar·라벨·비노출 · USDZ 전체/경계/접미사 Range · HEAD · 목록 · 삭제 → 404).

---

## 1:1 문의함 — 문의하기 폼 + 답변함 (2026-12-30 · JS/OTA)

앱 마이 → '1:1 문의하기'로 들어온 문의를 운영 콘솔 '1:1 문의함'에서 확인하고 답변한다. 답변을 저장하면 작성자에게 앱 알림(notices)과 푸시(`type: 'inquiry'`)가 간다.

- **테이블**: `migrations/0028_inquiries.sql` — `inquiries(id PK, user_id, category, title, body, contact_note, status open|answered|closed, admin_reply, replied_at, created_at, updated_at)` · 인덱스 `(user_id, created_at DESC)` · `(status, created_at DESC)` · `(created_at DESC)`. ※ 0027 은 빌드 25 `scan_shares` 가 사용. `functions/_lib/inquiries.ts` 의 `ensureInquiriesSchema()` 가 첫 요청에 같은 DDL 을 지연 생성(이 파일은 기록용·멱등).
- **유형 4종**: `계정/로그인` · `공고/지원` · `오류/버그` · `제안/기타` · 제목 2~100자 · 내용 2~2000자 · 연락처 메모 200자(선택) · 답변 2~3000자.
- **사용자 API (로그인 = Authorization: Bearer, 본인만)**
  - `POST /api/inquiries` `{ category, title, body, contactNote? }` → `201 { ok, inquiry }` (상태 `open`)
  - `GET /api/inquiries/mine` → `{ ok, inquiries, count, openCount }` — 내 문의 최신 순 50건 · `adminReply` · `repliedAt` · `statusLabel`(답변 대기/답변 완료/종료). 회원 id · 연락처 메모는 내려주지 않는다.
- **관리자 API (`requireAdmin` 가드 그대로)**
  - `GET /api/admin/inquiries?status=open|answered|closed` → `{ ok, inquiries, count, counts: { open, answered, closed, total } }` — 답변 대기 먼저, 그다음 최신순 · 회원 이름/전화 · 연락처 메모 포함
  - `POST /api/admin/inquiries/:id/reply` `{ reply }` → 상태 `answered` · `replied_at` · 작성자에게 `notices` 알림과 푸시(`data.type: 'inquiry'`) · `admin_logs` `inquiry.reply`
  - `PATCH /api/admin/inquiries/:id` `{ status }` — `closed`(종료) · `open`(다시 열기) · `answered`(답변이 이미 있을 때만)
  - `GET /api/admin/stats` 에 `inquiriesPending` · `inquiriesTotal` 추가
- **운영 콘솔** `/ops-k9m2/` — **`1:1 문의함`** 탭(미답변 배지) · 필터 칩(전체/답변 대기/답변 완료/종료) · 문의 목록 · 상세 모달(문의 내용 · 연락처 메모 · 보낸 답변 · 답변 입력/저장 · 문의 종료/다시 열기) · 현황판 '1:1 문의 대기' 카드.
- **검증**: `bash tests/inquiries-runlocal.sh` — 로컬 `wrangler pages dev` + D1 로 **61/61** 통과(인증 401 · 관리자 403 · 검증 400 · 등록 201 · 내 문의 분리 · 관리자 필터/건수 · 답변 저장/알림/admin_logs · 종료/다시 열기 · 현황판). `node --test tests/inquiries-unit.test.mjs` 7/7 · functions tsc 기저선 `auth.ts:36` 외 0.

---

## 자체 방문 분석 — 방문자·체류 시간·유입 경로 (2026-12-31)

외부 분석 도구 없이 라임이 직접 방문을 모은다. 운영 콘솔 `/ops-k9m2/` → **`방문 분석`** 탭에서 하루 방문자, 한 사람(세션)당 체류 시간, 유입 경로(직접·검색·SNS·외부 링크·사이트 내 이동 · UTM), 인기 화면을 본다. 운영 현황판에는 **`오늘 방문자`** 카드가 추가됐다.

- **테이블**: `migrations/0036_visit_analytics.sql` — `visit_visits(id PK, session_id, visitor_id, path, title, platform web|app|quote|tools, is_entry, ref_kind direct|search|sns|link|internal, ref_host, utm_source, utm_medium, utm_campaign, duration_ms, ip_hash, created_at)` · 인덱스 `(created_at DESC)` · `(session_id)` · `(visitor_id)` · `(path, created_at DESC)` · `(ip_hash, created_at)`. ※ 번호는 0036 — 0030·0031 이 두 파일씩(작업 관리·투어 / 채팅 미디어·알림 링크) 있다. `functions/_lib/visits.ts` 의 `ensureVisitSchema()` 가 첫 요청에 같은 DDL 을 지연 생성(이 파일은 기록용·멱등).
- **한 행 = 한 화면(페이지뷰)**. 체류 시간은 같은 행의 `duration_ms` 에 채운다(화면을 떠날 때 `visibilitychange`·`pagehide`·`beforeunload`, 보고 있는 동안 60초마다 `navigator.sendBeacon`). 서버는 **최댓값만 반영**하고 30분 상한(`VISIT_DWELL_CAP_MS`)을 둔다.
- **익명 ID (개인정보 미연결)**: `visitor_id` = 브라우저 localStorage `laim_vid`(1년, 24자리 hex) · `session_id` = 쿠키 `laim_sid`(30분 비활동이면 새 세션, 활동 시 연장). **원본 IP 는 저장하지 않는다** — 남용 방지용 `ip_hash = sha256('visit:' + IP)`(40자리)만 둔다. Authorization 토큰·회원 정보는 읽지 않는다. 유입은 **referrer 호스트만**(전체 주소·경로 X) · UTM 은 그 세션의 첫 페이지뷰(`is_entry=1`)에만 남긴다. 봇·헤드리스 UA 와 Do Not Track 브라우저는 세지 않는다. 180일 뒤 정리.
- **수집 API (공개 · 인증 없음)**: `POST /api/visit` (`functions/api/visit.ts`) — `application/json` · `text/plain`(sendBeacon) 둘 다 받는다.
  - `{ t:'pv', sid, vid, path, title?, platform?, ref?, utm?: { source, medium, campaign } }` → `{ ok:true, recorded:true, id }`. 그 `session_id` 의 첫 페이지뷰면 `is_entry=1` 로 두고 `ref` 호스트를 분류(`google.`·`naver.com`(블로그·카페 제외)·`daum`·`bing`·`youtube`·`instagram`·`x.com` … → search/sns/link/direct/internal), 아니면 `internal` · 호스트·UTM 비움. 경로는 정규화(`/app/job/abc` → `/app/job/:id`, `/app/room/:r` → `/app/room/:roomId`, `/app/applicants/:jobId`, `/app/terms/:slug`, `/s/:token`, `/q/:id`, 끝 슬래시·쿼리·해시 제거, 안전 문자만, 160자).
  - `{ t:'dwell', id, sid, d }` → `{ ok:true, updated:true }` — 같은 `sid` 의 그 행에만, 지금 값보다 클 때만 반영(30분 상한).
  - 같은 IP 해시로 1분 120 페이지뷰까지(초과 429 `visit_rate_limited`) · 본문 4KB 상한 · 봇 UA → `recorded:false`.
- **관리자 API (`requireAdmin`)**: `GET /api/admin/visits?days=1|7|30|90` → `{ ok, generatedAt, days, summary:{ visitors, sessions, pageviews, totalDwellMs, avgSessionSec, avgPageSec, pagesPerSession }, today:{…}, daily[days](KST·빈 날 0), hourly[24](KST), pages[≤20] { path, label, views, dwellMs, avgSec }, entryPages[≤10] { path, label, sessions }, refKinds { kind, label, sessions, share }, referrers[≤15] { host, sessions }(direct·internal 제외), utm[≤15] { source, medium, campaign, sessions }, platforms, recent[20] }`. 응답에 `session_id`·`visitor_id`·`ip_hash` 는 내려주지 않는다. `GET /api/admin/stats` 에 `visitsTodayVisitors` · `visitsTodaySessions` · `visitsTodayPageviews` 추가.
- **수집기 `visit.js`** (사이트 루트 `/visit.js`, 약 10KB, 의존성 없음) — `<script src="/visit.js" defer>` 한 줄로 붙는다: `index.html`(랜딩, `setView()` 탭 이동도 `window.LaimVisit.page('/view/<탭>')` 로 기록) · `app/index.html`(Expo 웹 `/app/` — history.pushState·popstate 감지, 동적 경로 접기) · `quote/index.html` · `quote-intro/index.html` · `tools/index.html`. 운영 콘솔(`/ops-k9m2/`)은 세지 않는다. ※ `/app/` 셸은 `laim-app` 의 웹 export(`app/index.html`)라서 다시 빌드하면 이 한 줄이 사라질 수 있다 — `laim-app` 쪽 HTML 템플릿(또는 `scripts` 의 `+html.tsx`)에도 같은 `<script src="/visit.js" defer>` 를 넣어야 한다.
- **운영 콘솔** `/ops-k9m2/` — **`방문 분석`** 탭(두 번째 탭): 기간 칩(오늘/최근 7일/최근 30일/최근 90일) · 요약 카드 6개(고유 방문자 · 세션 · 페이지뷰 · 세션당 체류 · 페이지 평균 체류 · 총 체류 시간) · 일별 고유 방문자 막대 · 시간대별 페이지뷰(KST 0~23시) · 유입 경로(5종 막대 · 외부에서 온 곳 · UTM 캠페인) · 첫 진입 페이지 · 인기 페이지·화면 · 어디서 봤나(웹/앱/견적/도구) · 최근 방문 20건. 현황판 '오늘 방문자' 카드(누르면 이동).
- **검증**: `bash tests/visits-runlocal.sh` — 로컬 `wrangler pages dev` + D1 로 **85/85** 통과 (401/403 가드 · 400 검증 · 봇 미기록 · text/plain · 5세션 7페이지뷰 숫자 일치 — 방문자 4 · 세션 5 · 페이지뷰 7 · 총 체류 54초 · 세션당 10.8초 · 페이지 9초 · 1.4쪽, 유입 5종 · UTM · 경로 정규화 · 체류 최댓값·상한·다른 sid 차단 · stats 지표 · 120/121 429). Playwright 실브라우저 E2E(`/workspace/tmp/visits-e2e-run.sh`) — 랜딩(인스타 UTM) → 커뮤니티/홈 탭 → 앱(/app/home → /app/jobs → /app/job/:id) → 견적(blog.naver.com 링크) → 직접 방문 → 현장 도구: 9행(방문자 5 · 세션 5 · 페이지뷰 9 · 체류 합 21.6초), 콘솔 화면 숫자 일치, 콘솔 오류 0. 스크린샷 `/workspace/verify-laim/visits/`. functions `tsc --noEmit` 기저선(`auth.ts:36`·`types.ts:40/119`) 외 신규 오류 0.
- **개인정보 문구 제안(미반영)**: `privacy/index.html` 8. 쿠키와 자동 수집 정보 끝에 — "웹·앱 방문 통계를 위해 브라우저에 저장되는 익명 식별자(임의의 문자열)와 방문한 화면 주소 · 체류 시간 · 유입 경로(외부 사이트 주소) · UTM 광고 파라미터를 수집합니다. 원래의 IP 주소 · 이름 · 전화번호 등 회원 정보와 연결하지 않으며, 180일 뒤 삭제합니다."

## 회원 탈퇴 · 30일 유예 · 복구 · 자동 파기 (2026-12-31 · 앱 JS/OTA + 웹/API + 콘솔)

앱 마이 → 회원 탈퇴(사유 선택) → 즉시 로그아웃 · **30일 유예**(같은 번호로 다시 로그인하면 복구) · 유예가 끝나면 자동 완전 파기. 애플 5.1.1(v) 계정 삭제 요건용.

- **마이그레이션**: `migrations/0037_member_withdrawals.sql`
  - `users` 컬럼 추가: `withdraw_status`(NULL | 'pending') · `withdrawn_at` · `purge_at`(신청 + 30일) · `withdraw_reason` · `last_login_at`
  - `member_withdrawals`(id `wdr_…`, user_id, **name·phone 은 유예 중 복구용 원본 — 파기/복구 후 NULL**, name_masked, phone_masked, reason, source app|admin|mail, status pending|restored|purged, requested_at, purge_at, resolved_at, resolved_by, note)
  - `withdraw_tickets`(ticket_hash, withdrawal_id, phone, created_at, expires_at — 탈퇴 번호 OTP 확인 뒤 복구/새 가입을 고르는 10분짜리 1회용 티켓, 해시만 저장)
  - `functions/_lib/schema.ts` `ensurePlatformSchema` 도 같은 컬럼·테이블을 지연 생성.
- **탈퇴 즉시 처리** (`functions/_lib/withdraw.ts` `requestWithdrawal`): 세션 · 푸시 토큰 · 인증번호 · 소셜 연결 삭제, `users.phone = 'wd:<id>'`(UNIQUE 비움 → 같은 번호 바로 재가입 가능), 이름 '탈퇴회원' · 사진/소개/장비/이메일/PIN 삭제, `last_login_at` NULL, 정지 표시 해제. 공고·지원·채팅·후기·글·사진은 유예 동안 남아 있다가 파기 때 CASCADE 삭제.
- **API**
  - `DELETE /api/me` (선택 본문 `{ reason }`) → `{ ok, withdrawn:true, requestedAt, purgeAt, graceDays:30 }` — 바로 로그아웃, 기존 토큰 401, 공개 프로필 404.
  - `POST /api/auth/otp/verify` — 탈퇴 유예 중인 번호면 `{ ok, withdrawPending:true, ticket, ticketExpiresAt, requestedAt, purgeAt, nameMasked }` (세션 없음) → 앱이 복구/새 가입을 묻는다.
  - `POST /api/auth/recover` `{ ticket, action:'restore' }` → 계정 복구 + 세션(전화번호 · 이름 · 활동 기록 복원, 사진·소개는 다시 올림) · `{ ticket, action:'new', name, accountType?, role? }` → 탈퇴 계정 즉시 파기 + 같은 번호로 새 계정.
  - `GET /api/admin/withdrawals?q=&status=pending|restored|purged` → `{ items, stats:{ total, pending, restored, purged, byReason } }` (조회 시 만료 건 먼저 파기)
  - `PATCH /api/admin/withdrawals/:id` `{ action:'restore' }` → 복구(만료 410 · 같은 번호 새 계정 있으면 409 `phone_taken`) · `DELETE /api/admin/withdrawals/:id` → 유예 건너뛰고 즉시 파기. `admin_logs` `user.withdraw.restore` · `user.withdraw.purge`
  - `DELETE /api/admin/users/:id`(강제 탈퇴) = `member_withdrawals` 기록(purged · source admin) 남기고 즉시 파기 · `GET /api/admin/users` · `GET /api/admin/stats`(`withdrawPending`, 가입자 수에서 탈퇴 회원 제외)
  - **자동 파기**: `/api/*` 미들웨어(5분에 한 번, waitUntil) · 기존 cron 이 매분 부르는 `POST /api/splat/server/reap`(응답에 `purgedWithdrawals`) · `POST /api/withdraw/purge-due`
- **운영 콘솔** `/ops-k9m2/` — **`탈퇴 회원 관리`** 탭: 상태 카드(유예중/탈퇴완료/복구) · 사유별 통계 막대 · 목록(마스킹 이름·전화, 탈퇴 신청일, 유예 만료일·D-day, 사유, 상태) · 복구 / 즉시 삭제 · 검색 · 상태 필터 · CSV. 회원/인증 관리 · 현황판(탈퇴 유예 카드)에도 탈퇴 상태 표시.
- **안내 문서**: `account-deletion/` · `privacy/` · 앱 약관/방침 문구에 탈퇴 즉시 정리 · 30일 유예 · 파기 기간을 맞춰 적었다.
- **검증**: `bash tests/member-withdraw-runlocal.sh` — 로컬 `wrangler pages dev` + D1 **98/98** 통과. 콘솔 Playwright 스크린샷: `/workspace/handoffs/👤-회원-탈퇴-관리-앱서-탈퇴-콘솔-탈퇴-관리/screenshots/`.
