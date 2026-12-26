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
  read: number;
  created_at: number;
}
