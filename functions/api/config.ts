import { getThemeSkin } from '../_lib/admin';
import { json } from '../_lib/http';
import type { PagesContext } from '../_lib/types';

/** GET /api/config — 공개 설정 (현재 스킨 · 채팅 영상 업로드 가능 여부). 로그인 없이 부른다 */
export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const themeSkin = await getThemeSkin(env.DB);
  // chatVideo: R2(CHAT_MEDIA) 바인딩이 켜져 있을 때만 true — 앱은 false 면 영상 버튼을 숨긴다
  return json({ ok: true, themeSkin, chatVideo: !!env.CHAT_MEDIA });
};
