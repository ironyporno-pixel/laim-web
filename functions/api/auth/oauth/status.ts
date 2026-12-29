import { json } from '../../../_lib/http';
import { oauthServerStatus } from '../../../_lib/oauth';
import type { PagesContext } from '../../../_lib/types';

/**
 * GET /api/auth/oauth/status — 서버가 지금 신원 증명을 검증할 수 있는 소셜 로그인 목록.
 * 앱은 자기 빌드 설정과 함께 이 값으로 버튼의 "준비 중" 표시를 정한다.
 * (예: 구글은 서버에 GOOGLE_IOS_CLIENT_ID 가 없으면 false)
 */
export const onRequestGet = async ({ env }: PagesContext): Promise<Response> =>
  json({ ok: true, providers: oauthServerStatus(env) });
