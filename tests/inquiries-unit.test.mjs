// 실행: /workspace/.tools/node/bin/node --test tests/inquiries-unit.test.mjs
// 1:1 문의함 순수 함수(functions/_lib/inquiries.ts) 단위 테스트 (2026-12-30)
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INQUIRY_BODY_MAX,
  INQUIRY_CATEGORIES,
  INQUIRY_REPLY_MAX,
  INQUIRY_STATUSES,
  INQUIRY_STATUS_LABEL,
  INQUIRY_TITLE_MAX,
  cleanInquiryText,
  inquiryStatusLabel,
  isInquiryCategory,
  isInquiryStatus,
  newInquiryId,
  toAdminInquiryDto,
  toInquiryDto,
} from '../functions/_lib/inquiries.ts';

test('상수: 유형 4종 · 상태 3종 · 상태 글자', () => {
  assert.deepEqual([...INQUIRY_CATEGORIES], ['계정/로그인', '공고/지원', '오류/버그', '제안/기타']);
  assert.deepEqual([...INQUIRY_STATUSES], ['open', 'answered', 'closed']);
  assert.equal(INQUIRY_STATUS_LABEL.open, '답변 대기');
  assert.equal(INQUIRY_STATUS_LABEL.answered, '답변 완료');
  assert.equal(INQUIRY_STATUS_LABEL.closed, '종료');
  assert.equal(INQUIRY_TITLE_MAX, 100);
  assert.equal(INQUIRY_BODY_MAX, 2000);
  assert.equal(INQUIRY_REPLY_MAX, 3000);
});

test('유형 · 상태 판별', () => {
  assert.equal(isInquiryCategory('계정/로그인'), true);
  assert.equal(isInquiryCategory('제안/기타'), true);
  assert.equal(isInquiryCategory('기타'), false);
  assert.equal(isInquiryCategory(''), false);
  assert.equal(isInquiryCategory(null), false);
  assert.equal(isInquiryStatus('open'), true);
  assert.equal(isInquiryStatus('closed'), true);
  assert.equal(isInquiryStatus('접수'), false);
  assert.equal(isInquiryStatus(undefined), false);
  assert.equal(inquiryStatusLabel('open'), '답변 대기');
  assert.equal(inquiryStatusLabel('answered'), '답변 완료');
  assert.equal(inquiryStatusLabel('closed'), '종료');
  assert.equal(inquiryStatusLabel('weird'), 'weird');
});

test('문의 id — inq_ + 16자리 hex · 매번 다르다', () => {
  const a = newInquiryId();
  const b = newInquiryId();
  assert.match(a, /^inq_[0-9a-f]{16}$/);
  assert.match(b, /^inq_[0-9a-f]{16}$/);
  assert.notEqual(a, b);
});

test('입력 정리 — \\r\\n → \\n · 앞뒤 공백 제거 · 문자열 아니면 빈 값', () => {
  assert.equal(cleanInquiryText('  제목  '), '제목');
  assert.equal(cleanInquiryText('첫 줄\r\n둘째 줄\r셋째'), '첫 줄\n둘째 줄\n셋째');
  assert.equal(cleanInquiryText(''), '');
  assert.equal(cleanInquiryText('   '), '');
  assert.equal(cleanInquiryText(undefined), '');
  assert.equal(cleanInquiryText(null), '');
  assert.equal(cleanInquiryText(123), '');
  assert.equal(cleanInquiryText({ a: 1 }), '');
});

const ROW = {
  id: 'inq_0123456789abcdef',
  user_id: 'u_secret_user',
  category: '계정/로그인',
  title: '로그인이 안 돼요',
  body: '다시 들어갈 수 있나요?',
  contact_note: '오후 6시 이후',
  status: 'open',
  admin_reply: '',
  replied_at: null,
  created_at: 1000,
  updated_at: 1000,
};

test('사용자 DTO — 회원 id · 연락처 메모는 빠지고 상태 글자가 붙는다', () => {
  const dto = toInquiryDto(ROW);
  assert.equal(dto.id, ROW.id);
  assert.equal(dto.category, '계정/로그인');
  assert.equal(dto.title, '로그인이 안 돼요');
  assert.equal(dto.body, '다시 들어갈 수 있나요?');
  assert.equal(dto.status, 'open');
  assert.equal(dto.statusLabel, '답변 대기');
  assert.equal(dto.answered, false);
  assert.equal(dto.adminReply, '');
  assert.equal(dto.repliedAt, null);
  assert.equal(dto.createdAt, 1000);
  assert.equal(dto.updatedAt, 1000);
  assert.equal('userId' in dto, false);
  assert.equal('user_id' in dto, false);
  assert.equal('contactNote' in dto, false);
  assert.equal('contact_note' in dto, false);
});

test('사용자 DTO — 답변 완료 · 종료 문의', () => {
  const answered = toInquiryDto({
    ...ROW,
    status: 'answered',
    admin_reply: '이렇게 하시면 돼요.',
    replied_at: 2000,
    updated_at: 2000,
  });
  assert.equal(answered.answered, true);
  assert.equal(answered.statusLabel, '답변 완료');
  assert.equal(answered.adminReply, '이렇게 하시면 돼요.');
  assert.equal(answered.repliedAt, 2000);

  const closed = toInquiryDto({ ...ROW, status: 'closed', admin_reply: '완료', replied_at: 2000 });
  assert.equal(closed.answered, false);
  assert.equal(closed.statusLabel, '종료');
  assert.equal(closed.adminReply, '완료');
});

test('관리자 DTO — 회원 이름 · 전화 · 연락처 메모 포함', () => {
  const dto = toAdminInquiryDto({ ...ROW, user_name: '강경민', user_phone: '01094978540' });
  assert.equal(dto.userId, 'u_secret_user');
  assert.equal(dto.userName, '강경민');
  assert.equal(dto.userPhone, '01094978540');
  assert.equal(dto.contactNote, '오후 6시 이후');
  assert.equal(dto.statusLabel, '답변 대기');
  assert.equal(dto.adminReply, '');
  assert.equal(dto.repliedAt, null);

  const gone = toAdminInquiryDto({ ...ROW, user_name: null, user_phone: null, contact_note: null });
  assert.equal(gone.userName, '(탈퇴 회원)');
  assert.equal(gone.userPhone, '');
  assert.equal(gone.contactNote, '');
});
