import type { D1Database, Env } from './types';

let ensured = false;

export async function ensurePushTokensTable(db: D1Database): Promise<void> {
  if (ensured) return;
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS push_tokens (
          token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          platform TEXT NOT NULL DEFAULT 'ios',
          updated_at INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )`,
      )
      .run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id)').run();
    ensured = true;
  } catch {
    // 다음 요청에서 다시 시도
  }
}

export function isValidExpoPushToken(token: string): boolean {
  return /^(Exponent|Expo)PushToken\[[A-Za-z0-9._:-]{10,200}\]$/.test(token);
}

export async function savePushToken(
  db: D1Database,
  userId: string,
  token: string,
  platform: string,
): Promise<void> {
  await ensurePushTokensTable(db);
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO push_tokens (token, user_id, platform, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(token) DO UPDATE SET
         user_id = excluded.user_id,
         platform = excluded.platform,
         updated_at = excluded.updated_at`,
    )
    .bind(token, userId, platform, now)
    .run();
}

export async function deletePushToken(db: D1Database, userId: string, token?: string): Promise<void> {
  await ensurePushTokensTable(db);
  if (token) {
    await db.prepare('DELETE FROM push_tokens WHERE token = ? AND user_id = ?').bind(token, userId).run();
  } else {
    await db.prepare('DELETE FROM push_tokens WHERE user_id = ?').bind(userId).run();
  }
}

export interface PushPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

/** best-effort Expo Push API 발송 (실패해도 본 요청을 막지 않음) */
export async function sendPushToUser(env: Env, userId: string, payload: PushPayload): Promise<void> {
  try {
    await ensurePushTokensTable(env.DB);
    const { results } = await env.DB.prepare('SELECT token FROM push_tokens WHERE user_id = ?')
      .bind(userId)
      .all<{ token: string }>();
    const tokens = (results ?? []).map((r) => r.token).filter(isValidExpoPushToken);
    if (tokens.length === 0) return;

    const messages = tokens.map((to) => ({
      to,
      sound: 'default',
      title: payload.title,
      body: payload.body,
      data: payload.data ?? {},
    }));

    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip, deflate',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(messages),
    });
    if (!res.ok) return;

    const out = (await res.json().catch(() => null)) as {
      data?: { status?: string; details?: { error?: string } }[];
    } | null;
    if (out?.data && Array.isArray(out.data)) {
      const dead: string[] = [];
      out.data.forEach((ticket, i) => {
        if (ticket?.status === 'error' && ticket.details?.error === 'DeviceNotRegistered') {
          dead.push(tokens[i]);
        }
      });
      if (dead.length > 0) {
        await env.DB.batch(dead.map((t) => env.DB.prepare('DELETE FROM push_tokens WHERE token = ?').bind(t)));
      }
    }
  } catch {
    // 푸시 실패는 본 API 응답에 영향 주지 않음
  }
}
