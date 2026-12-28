/**
 * POST /api/admin/splat/server — 3D 스캔 GPU 서버 끄기 (관리자 전용)
 *
 *  · 기존 자동 끄기 로직(stopServerIfIdle → SaladCloud POST …/stop)을 그대로 쓴다.
 *  · 진행 중인 잡이 있으면 끄지 않는다 (409 job_active) — 먼저 작업을 취소해야 한다.
 *  · 이미 꺼져 있으면 그대로 { ok: true, alreadyStopped: true } 로 답한다.
 */
import { ensureAdminSchema, logAdminAction, requireAdmin } from '../../../_lib/admin';
import { ApiError, conflict, json } from '../../../_lib/http';
import { splatConfig } from '../../../_lib/splat';
import { ensureSplatSchema, getServerView, stopServerIfIdle } from '../../../_lib/splatPower';
import type { PagesContext } from '../../../_lib/types';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  await ensureSplatSchema(env.DB);
  const cfg = splatConfig(env);
  if (!cfg) {
    throw new ApiError(503, 'splat_not_configured', '3D 서버 설정이 없어요.');
  }

  const view = await getServerView(env, cfg);
  if (view.activeJobId) {
    throw conflict(`진행 중인 작업(${view.activeJobId})이 있어 GPU를 끌 수 없어요. 작업을 먼저 취소해 주세요.`, 'job_active');
  }
  if (view.state === 'stopped') {
    return json({ ok: true, alreadyStopped: true, state: 'stopped' });
  }
  if (view.state === 'unavailable') {
    throw new ApiError(503, 'splat_power_unavailable', '3D 서버 자동 전원 설정이 없어 꺼울 수 없어요.');
  }

  const res = await stopServerIfIdle(env, cfg, 'admin_stop');
  if (!res.ok) {
    if (res.reason === 'job_active') {
      throw conflict(`진행 중인 작업(${res.activeJobId ?? ''})이 있어 GPU를 끌 수 없어요. 작업을 먼저 취소해 주세요.`, 'job_active');
    }
    if (res.reason === 'no_power') {
      throw new ApiError(503, 'splat_power_unavailable', '3D 서버 자동 전원 설정이 없어 꺼울 수 없어요.');
    }
    throw new ApiError(502, 'splat_stop_failed', '3D 서버를 끄지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  await logAdminAction(env.DB, admin, {
    action: 'splat.server_stop',
    targetType: 'splat_server',
    targetId: 'laim-splat-gpu',
    detail: `3D GPU 서버 끄기 (관리자 요청 · 이전 상태 ${view.state})`,
  });

  return json({ ok: true, stopping: true, state: 'stopping' });
};
