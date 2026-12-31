/** 앱(laim-app)의 도메인 규칙을 서버에서도 똑같이 계산한다 */

export const PROCESSES = [
  '목공', '전기', '타일', '도배', '설비', '철거', '필름', '페인트',
  '마루', '장판', '가구', '창호', '금속', '방수', '미장', '에어컨', '양중', '청소', '폐기물', '보양', '유리', '설계', '디자인', '기타',
] as const;

export const ROLES = ['반장/팀', '기공', '준기공', '조공', '인부'] as const;
export const ACCOUNT_TYPES = ['작업자', '인테리어 업체', '건축업체', '건축가·설계자', '디자이너', '발주자', '기타'] as const;
/** 작업자가 아닌 회원의 역할 — 회원 유형에서 '작업자'를 뺀 것 */
export const MEMBER_ROLES = ACCOUNT_TYPES.filter((t) => t !== '작업자') as Exclude<(typeof ACCOUNT_TYPES)[number], '작업자'>[];
/** 앱이 아는 모든 역할 — 현장 역할 5종 + 회원 유형 6종 (앱의 domain/roles.ts 목록과 같다) */
export const ALL_ROLES = [...ROLES, ...MEMBER_ROLES] as const;
export const PAY_TYPES = ['일당', '도급', '팀', '협의'] as const;

export const REVIEW_TAGS = [
  '시간 약속을 잘 지켜요',
  '마감이 깔끔해요',
  '현장 소통이 빨라요',
  '뒷정리가 좋아요',
  '다시 부르고 싶어요',
] as const;
export const REHIRE_TAG = '다시 부르고 싶어요';

export const COMPLETE_DELTA = 1.0;
export const TEMP_START = 36.5;
export const TEMP_MAX = 99.9;

export const DONG_LIST: ReadonlyArray<{ id: string; name: string; fullName: string; lat: number; lng: number }> = [
  { id: 'jamsil', name: '잠실동', fullName: '송파구 잠실동', lat: 37.5133, lng: 127.1 },
  { id: 'garak', name: '가락동', fullName: '송파구 가락동', lat: 37.4954, lng: 127.1189 },
  { id: 'cheonho', name: '천호동', fullName: '강동구 천호동', lat: 37.5385, lng: 127.1235 },
  { id: 'seongnae', name: '성내동', fullName: '강동구 성내동', lat: 37.53, lng: 127.125 },
  { id: 'samsung', name: '삼성동', fullName: '강남구 삼성동', lat: 37.5088, lng: 127.0631 },
  { id: 'daechi', name: '대치동', fullName: '강남구 대치동', lat: 37.4945, lng: 127.0627 },
  { id: 'apgujeong', name: '압구정동', fullName: '강남구 압구정동', lat: 37.5273, lng: 127.029 },
  { id: 'yeoksam', name: '역삼동', fullName: '강남구 역삼동', lat: 37.5006, lng: 127.0366 },
  { id: 'banpo', name: '반포동', fullName: '서초구 반포동', lat: 37.504, lng: 127.004 },
  { id: 'sadang', name: '사당동', fullName: '동작구 사당동', lat: 37.4766, lng: 126.9816 },
  { id: 'hannam', name: '한남동', fullName: '용산구 한남동', lat: 37.5345, lng: 127.0037 },
  { id: 'hangangno', name: '한강로동', fullName: '용산구 한강로동', lat: 37.5295, lng: 126.9648 },
  { id: 'gongdeok', name: '공덕동', fullName: '마포구 공덕동', lat: 37.5445, lng: 126.9514 },
  { id: 'seogyo', name: '서교동', fullName: '마포구 서교동', lat: 37.5559, lng: 126.9237 },
  { id: 'yeouido', name: '여의도동', fullName: '영등포구 여의도동', lat: 37.5216, lng: 126.9241 },
  { id: 'gwancheol', name: '관철동', fullName: '종로구 관철동', lat: 37.571, lng: 126.985 },
  { id: 'seongsu', name: '성수동', fullName: '성동구 성수동', lat: 37.5445, lng: 127.056 },
  { id: 'gireum', name: '길음동', fullName: '성북구 길음동', lat: 37.603, lng: 127.025 },
  { id: 'sanggye', name: '상계동', fullName: '노원구 상계동', lat: 37.66, lng: 127.073 },
  { id: 'magok', name: '마곡동', fullName: '강서구 마곡동', lat: 37.5601, lng: 126.8294 },
  { id: 'bongcheon', name: '봉천동', fullName: '관악구 봉천동', lat: 37.4822, lng: 126.9418 },
  { id: 'jeongja', name: '정자동', fullName: '성남시 분당구 정자동', lat: 37.366, lng: 127.108 },
  // 2026-12-31 서울 전역·수도권으로 동네를 넓힘 (구인·구직 글의 동네가 한쪽에만 몰리지 않게)
  { id: 'jayang', name: '자양동', fullName: '광진구 자양동', lat: 37.5345, lng: 127.0825 },
  { id: 'bangbae', name: '방배동', fullName: '서초구 방배동', lat: 37.484, lng: 126.992 },
  { id: 'dangsan', name: '당산동', fullName: '영등포구 당산동', lat: 37.535, lng: 126.902 },
  { id: 'hwagok', name: '화곡동', fullName: '강서구 화곡동', lat: 37.541, lng: 126.84 },
  { id: 'janghang', name: '장항동', fullName: '고양시 일산동구 장항동', lat: 37.66, lng: 126.775 },
  { id: 'yeongtong', name: '영통동', fullName: '수원시 영통구 영통동', lat: 37.252, lng: 127.055 },
  { id: 'jungdong', name: '중동', fullName: '부천시 원미구 중동', lat: 37.503, lng: 126.766 },
  { id: 'songdo', name: '송도동', fullName: '인천 연수구 송도동', lat: 37.382, lng: 126.656 },
  { id: 'pangyo', name: '판교동', fullName: '성남시 분당구 판교동', lat: 37.394, lng: 127.111 },
  { id: 'bupyeong', name: '부평동', fullName: '인천 부평구 부평동', lat: 37.49, lng: 126.723 },
];

export const DONG_NAMES = DONG_LIST.map((d) => d.name);

export function findDong(name: string) {
  return DONG_LIST.find((d) => d.name === name) ?? null;
}

export const PROCESS_IMAGE: Record<string, string> = {
  목공: 'sub-mok-kitchen',
  전기: 'sub-elec-light',
  타일: 'sub-tile-bath',
  도배: 'sub-paper-silk',
  설비: 'sub-plumb-faucet',
  철거: 'sub-demo-full',
  필름: 'sub-film-kitchen',
  페인트: 'sub-paper-hapji',
  마루: 'sub-mok-floor',
  장판: 'sub-mok-floor',
  가구: 'sub-mok-door',
  창호: 'sub-film-door',
  금속: 'sub-mok-door',
  방수: 'sub-plumb-leak',
  미장: 'sub-paper-hapji',
  에어컨: 'sub-elec-panel',
  양중: 'sub-demo-waste',
  청소: 'sub-demo-full',
  폐기물: 'sub-demo-waste',
  보양: 'sub-demo-full',
  유리: 'sub-film-door',
  설계: 'sub-mok-kitchen',
  디자인: 'sub-film-kitchen',
};

/* ───────────── 신뢰도 · 등급 ───────────── */

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function clampTemp(n: number): number {
  return Math.min(TEMP_MAX, Math.max(0, round1(n)));
}

export interface LevelMetrics {
  temp: number;
  completedJobs: number;
  rehires: number;
  tagsCount: number;
  noShows?: number;
}

const LEVELS = [
  { key: 'rookie', lv: 1, minTemp: 0, minJobs: 0, minRehires: 0, minTags: 0, strictNoShow: false },
  { key: 'standard', lv: 2, minTemp: 38, minJobs: 2, minRehires: 0, minTags: 0, strictNoShow: false },
  { key: 'pro', lv: 3, minTemp: 55, minJobs: 8, minRehires: 0, minTags: 0, strictNoShow: false },
  { key: 'master', lv: 4, minTemp: 68, minJobs: 15, minRehires: 0, minTags: 0, strictNoShow: true },
  { key: 'grandmaster', lv: 5, minTemp: 80, minJobs: 35, minRehires: 3, minTags: 0, strictNoShow: true },
] as const;

export function levelOf(m: LevelMetrics): 'rookie' | 'standard' | 'pro' | 'master' | 'grandmaster' {
  let key: 'rookie' | 'standard' | 'pro' | 'master' | 'grandmaster' = 'rookie';
  for (const spec of LEVELS) {
    if (m.temp < spec.minTemp) continue;
    if (m.completedJobs < spec.minJobs) continue;
    if (m.rehires < spec.minRehires) continue;
    if (m.tagsCount < spec.minTags) continue;
    if (spec.strictNoShow && (m.noShows ?? 0) > 0) continue;
    key = spec.key;
  }
  return key;
}

export function reviewDelta(tags: readonly string[]): number {
  const unique = Array.from(new Set(tags));
  if (unique.length === 0) return 0;
  let delta = Math.min(1.5, 0.5 * unique.length);
  if (unique.includes(REHIRE_TAG)) delta += 2.0;
  return round1(delta);
}

/* ───────────── 날짜 · 표시 ───────────── */

const KST_OFFSET = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** KST 기준 'YYYY-MM-DD' */
export function kstDateString(ts: number): string {
  return new Date(ts + KST_OFFSET).toISOString().slice(0, 10);
}

/** KST 기준 날짜 번호 (1970-01-01 = 0) */
export function kstDayNumber(ts: number): number {
  return Math.floor((ts + KST_OFFSET) / DAY_MS);
}

export function dateStringDayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

/** start_date('YYYY-MM-DD') → 오늘(KST)로부터 며칠 뒤 */
export function startInDaysFromDate(startDate: string, now = Date.now()): number {
  return dateStringDayNumber(startDate) - kstDayNumber(now);
}

/** 오늘(KST)로부터 days 일 뒤의 날짜 문자열 */
export function dateStringFromToday(days: number, now = Date.now()): string {
  return kstDateString(now + days * DAY_MS);
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;

export function dateLabelFromToday(days: number, now = Date.now()): string {
  const d = new Date(now + days * DAY_MS + KST_OFFSET);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${WEEKDAYS[d.getUTCDay()]})`;
}

export function formatNumber(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatPay(payType: string, amount: number): string {
  if (payType === '협의') return '급여 협의';
  if (payType === '팀') return `팀 일당 ${formatNumber(amount)}원`;
  return `${payType} ${formatNumber(amount)}원`;
}

/** unix ms → KST '오전 10:24' */
export function clockLabel(ts: number): string {
  const d = new Date(ts + KST_OFFSET);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const period = h < 12 ? '오전' : '오후';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${period} ${h12}:${String(m).padStart(2, '0')}`;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
