/** Cloudflare Pages Functions 에서 쓰는 최소 타입 (외부 의존성 없이 컴파일되도록 직접 선언) */

export interface D1Meta {
  changes?: number;
  last_row_id?: number;
  duration?: number;
  served_by?: string;
}

export interface D1Result<T = unknown> {
  results?: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(colName?: string): Promise<T | null>;
  all<T = unknown>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
  exec(query: string): Promise<unknown>;
}

export interface DurableObjectStubLike {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

/** R2 버킷(CHAT_MEDIA)에서 쓰는 최소 부분만 직접 선언한다 */
export interface R2ObjectBodyLike {
  body: ReadableStream;
  size?: number;
  etag?: string;
  httpMetadata?: { contentType?: string };
}

export interface R2ObjectHeadLike {
  size: number;
  etag?: string;
  httpMetadata?: { contentType?: string };
}

export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer | ReadableStream | string,
    options?: {
      httpMetadata?: { contentType?: string; cacheControl?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
  get(key: string, options?: { range?: { offset: number; length?: number } }): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<R2ObjectHeadLike | null>;
  delete(key: string | string[]): Promise<void>;
}

export interface Env {
  DB: D1Database;
  /** 실시간 채팅 Durable Object (laim-ws Worker 의 RoomHub) — wrangler.toml 의 ROOM_HUB 바인딩 */
  ROOM_HUB?: DurableObjectNamespaceLike;
  CF_PAGES?: string;
  CF_PAGES_BRANCH?: string;
  CF_PAGES_COMMIT_SHA?: string;
  /** 관리자 휴대폰 번호(쉼표 구분). 비어 있으면 대표 번호 01094978540 */
  ADMIN_PHONES?: string;
  /** 현장 정보 자동 수집용 토큰 — POST /api/info/ingest 의 x-ingest-token 헤더와 비교한다. 비어 있으면 수집 API 가 503 */
  INFO_INGEST_TOKEN?: string;
  /** Gemini API 키 (Google AI Studio) — POST /api/mapping/diagnose 의 투사 사진 AI 진단에 쓴다. 비어 있으면 503 ai_not_configured */
  GEMINI_API_KEY?: string;
  /** Modal GPU 3D 가우시안 복원 서버(laim-splat-gpu)의 Bearer 토큰 — POST /api/splat/jobs 프록시가 서버 측에서만 쓴다. 비어 있으면 503 splat_not_configured */
  SPLAT_API_TOKEN?: string;
  /** Modal 복원 서버 주소 (예: https://<워크스페이스>--laim-splat-gpu-api.modal.run). SPLAT_API_TOKEN 과 함께 설정 */
  SPLAT_API_URL?: string;
  /** SaladCloud Public API 키 — 3D GPU 컨테이너 그룹(laim-splat-gpu) 자동 start/stop 에 쓴다. 비어 있으면 자동 전원 기능만 꺼진다 */
  SALAD_API_KEY?: string;
  /** SaladCloud API 주소 (기본 https://api.salad.com/api/public) — 로컬 목 테스트에서 바꾼다 */
  SALAD_API_BASE?: string;
  /** SaladCloud 조직 이름 (기본 laim) */
  SALAD_ORG?: string;
  /** SaladCloud 프로젝트 이름 (기본 default) */
  SALAD_PROJECT?: string;
  /** SaladCloud 컨테이너 그룹 이름 (기본 laim-splat-gpu) */
  SALAD_GROUP?: string;
  /** 3D 결과 영구 저장 R2 버킷 (바인딩 이름 SPLAT_RESULTS). 없으면 D1 분할 저장으로 자동 대체한다 */
  SPLAT_RESULTS?: R2BucketLike;
  /** D1 대체 저장을 끄고 싶을 때 '1' (테스트용) */
  SPLAT_DISABLE_ARCHIVE?: string;

  /* ── 소셜 로그인 (네이티브 SDK · functions/_lib/oauth.ts) ── */
  /** Apple identityToken 의 aud — 기본 kr.co.laim.app (앱 번들 ID) */
  APPLE_BUNDLE_ID?: string;
  /** 구글 idToken 의 aud 로 허용할 클라이언트 ID — 비어 있으면 구글 로그인은 503 준비 중 */
  GOOGLE_IOS_CLIENT_ID?: string;
  /** (선택) 구글 웹 클라이언트 ID — 서버 클라이언트 ID(serverClientId)를 따로 두는 경우 */
  GOOGLE_WEB_CLIENT_ID?: string;
  /** (선택) 구글 클라이언트 ID 별칭 */
  GOOGLE_CLIENT_ID?: string;
  /** (선택) 카카오 토큰을 발급한 앱 ID 가 우리 앱인지 확인한다 */
  KAKAO_APP_ID?: string;
  /* 테스트용 공급자 주소 덮어쓰기 (비어 있으면 실제 공급자 주소) */
  APPLE_JWKS_URL?: string;
  GOOGLE_JWKS_URL?: string;
  KAKAO_API_BASE?: string;
  NAVER_API_BASE?: string;
  /** 자재 편집샵 상품 사진 R2 버킷 (바인딩 이름 SHOP_IMAGES · 2027-01-02). 없으면 사진 업로드만 503, URL 입력은 동작 */
  SHOP_IMAGES?: R2BucketLike;
  /* ── 자재 편집샵 결제(토스페이먼츠) — 2027-01-02 골격. 키가 둘 다 있어야 PG 가 켜진다(없으면 계좌이체만) ── */
  TOSS_SECRET_KEY?: string;
  TOSS_CLIENT_KEY?: string;
  /** 테스트용 토스 API 주소 덮어쓰기 (기본 https://api.tosspayments.com) */
  TOSS_API_BASE?: string;
  /** '0' 이면 키가 있어도 PG 를 끈다 (기본 켜짐) */
  SHOP_PG_ENABLED?: string;
  /* ── 주문 접수 알림 메일 (Resend) — 키가 없으면 알림을 건너뛰고 주문 접수는 그대로 진행 ── */
  RESEND_API_KEY?: string;
  SHOP_EMAIL_FROM?: string;
  SHOP_ADMIN_EMAIL?: string;
  /* ── 카카오 알림톡 (알리고 Aligo) 골격 — 2027-01-02 · 3차. 키·발신프로필·발신번호·템플릿이 모두 있어야 실제 발송 ── */
  ALIGO_API_KEY?: string;
  ALIGO_USER_ID?: string;
  ALIGO_SENDER_KEY?: string;
  ALIGO_SENDER_PHONE?: string;
  /** 주문 접수 · 입금 확인 · 배송 시작 · 취소·반품·교환 요청 템플릿 코드 (tpl_code) */
  ALIGO_TPL_ORDERED?: string;
  ALIGO_TPL_PAID?: string;
  ALIGO_TPL_SHIPPING?: string;
  ALIGO_TPL_CLAIM?: string;
  /** 테스트용 알리고 API 주소 덮어쓰기 (기본 https://kakaoapi.aligo.in) */
  ALIGO_API_BASE?: string;
  /* ── 국세청 사업자등록정보 상태조회 · 진위확인 (공공데이터포털) 골격 — 2027-01-02 · 4차. 키가 없으면 503 nts_not_configured ── */
  NTS_API_KEY?: string;
  /** 테스트용 국세청 API 주소 덮어쓰기 (기본 https://api.odcloud.kr/api/nts-businessman/v1) */
  NTS_API_BASE?: string;
}

/** Cloudflare R2 바인딩 중 이 코드가 쓰는 메서드만 최소로 선언 (외부 의존성 없이 컴파일) */
export interface R2ObjectBodyLike {
  size?: number;
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<unknown>;
  head(key: string): Promise<{ size?: number } | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string; size?: number }[];
    truncated?: boolean;
    cursor?: string;
  }>;
  /**
   * 채팅 영상 저장용 R2 버킷 — wrangler.toml 의 [[r2_buckets]] binding = "CHAT_MEDIA"
   * (버킷을 만들고 바인딩을 켜기 전에는 undefined → 영상 업로드 API 가 503 media_not_configured, 앱은 사진만 보낸다)
   */
  CHAT_MEDIA?: R2BucketLike;
}

export interface PagesContext {
  request: Request;
  env: Env;
  params: Record<string, string>;
  data: Record<string, unknown>;
  next: () => Promise<Response>;
  waitUntil: (promise: Promise<unknown>) => void;
}


export interface UserRow {
  id: string;
  phone: string;
  pin_hash: string;
  pin_salt: string;
  name: string;
  initial: string;
  dong: string;
  processes: string;
  role: string;
  account_type?: string;
  career_years: number;
  bio: string;
  equipment: string;
  photo_uri: string | null;
  temp: number;
  completed_jobs: number;
  rehires: number;
  tags_received: string;
  no_shows: number;
  verified_biz: number;
  verified_phone: number;
  response_rate: number;
  is_admin: number;
  banned_at?: number | null;
  banned_until?: number | null;
  banned_reason?: string | null;
  /** 회원 탈퇴 · 30일 유예 (migrations/0036) — NULL 이면 정상, 'pending' 이면 탈퇴 유예 중 */
  withdraw_status?: string | null;
  withdrawn_at?: number | null;
  purge_at?: number | null;
  withdraw_reason?: string | null;
  last_login_at?: number | null;
  created_at: number;
}

export interface JobRow {
  id: string;
  owner_id: string;
  urgent: number;
  process: string;
  role: string;
  title: string;
  short_title: string;
  site: string;
  dong: string;
  lat: number;
  lng: number;
  start_date: string;
  period_days: number;
  time_range: string;
  pay_type: string;
  pay_amount: number;
  memo: string;
  image_key: string | null;
  status: string;
  confirmed_with: string | null;
  /** 채용 완료 알림(다른 지원자)을 보낸 시각 — 공고당 1회 (migrations/0019 · schema.ts 지연 보강) */
  closed_notified_at?: number | null;
  created_at: number;
}

export interface ApplicationRow {
  id: string;
  job_id: string;
  applicant_id: string;
  message: string;
  available: string;
  proposed_pay: number | null;
  status: string;
  cancelled_at?: number | null;
  created_at: number;
}

export interface RoomRow {
  id: string;
  job_id: string;
  application_id: string;
  contractor_id: string;
  applicant_id: string;
  /** 'job' = 공고 지원으로 열린 방(기본) · 'proposal' = 구직글 제안으로 열린 방 (migrations/0033) */
  kind?: string;
  /** 구직 제안 방이면 연결된 구직글 id */
  seeker_post_id?: string | null;
  status: string;
  reviewed_by_contractor: number;
  reviewed_by_applicant: number;
  cancelled_at?: number | null;
  cancel_kind?: string | null;
  cancel_reason?: string | null;
  cancelled_by?: string | null;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  room_id: string;
  sender_id: string | null;
  kind: string;
  text: string;
  confirm_json: string | null;
  review_json: string | null;
  /** 0017_chat_media.sql — 사진 data URL 배열 JSON (사진 메시지일 때만) */
  images_json?: string | null;
  /** 0017_chat_media.sql — 영상 참조 JSON { id, durationMs, width, height, size, mime } */
  video_json?: string | null;
  created_at: number;
}

export interface ReviewRow {
  id: string;
  room_id: string;
  reviewer_id: string;
  reviewee_id: string;
  tags: string;
  delta: number;
  note: string | null;
  message_id: string | null;
  created_at: number;
}

export interface SeekerPostRow {
  id: string;
  user_id: string;
  process: string;
  role: string;
  title: string;
  body: string;
  pay_type: string;
  pay_amount: number;
  available: string;
  created_at: number;
}

export interface NoticeRow {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string;
  /** 알림을 눌러 열 앱 화면 경로 (migrations/0031 · 지연 보강) */
  link?: string | null;
  read: number;
  created_at: number;
}
