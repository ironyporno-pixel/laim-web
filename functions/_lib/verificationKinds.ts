/**
 * 인증 서류 종류 — 서버·앱·관리자 콘솔이 함께 쓰는 목록 (2027-01-02 · 4차)
 *
 *  · biz     : 사업자등록증
 *  · license : 자격증
 *  · safety  : 건설기초안전교육 이수증 (2027-01-02 추가)
 *  · DB `verification_requests.kind` 는 CHECK 없는 TEXT 라 표 변경(마이그레이션) 없이 그대로 저장된다.
 */

export const VERIFY_KINDS = ['biz', 'license', 'safety'] as const;
export type VerifyKind = (typeof VERIFY_KINDS)[number];

export const VERIFY_KIND_LABEL: Record<VerifyKind, string> = {
  biz: '사업자등록증',
  license: '자격증',
  safety: '건설기초안전교육 이수증',
};

export const VERIFY_KIND_OPTIONS: { value: VerifyKind; label: string }[] = VERIFY_KINDS.map((k) => ({
  value: k,
  label: VERIFY_KIND_LABEL[k],
}));

export function isVerifyKind(v: unknown): v is VerifyKind {
  return typeof v === 'string' && (VERIFY_KINDS as readonly string[]).includes(v);
}

export function verifyKindLabel(kind: unknown): string {
  return isVerifyKind(kind) ? VERIFY_KIND_LABEL[kind] : String(kind ?? '');
}
