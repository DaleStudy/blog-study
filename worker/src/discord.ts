// Discord REST API v10 헬퍼. 게이트웨이 없이 fetch 만으로 동작한다.
const API = "https://discord.com/api/v10";

/** Discord snowflake epoch (2015-01-01T00:00:00Z, UTC ms) */
const DISCORD_EPOCH_MS = 1420070400000;

/** snowflake ID에 인코딩된 생성 시각 (UTC ms) */
export function snowflakeToMs(id: string): number {
  return Number(BigInt(id) >> 22n) + DISCORD_EPOCH_MS;
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bot ${token}` };
}

async function ensureOk(res: Response, what: string): Promise<void> {
  if (!res.ok && res.status !== 204) {
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = await res.text();
    }
    throw new Error(`${what} 실패 (status=${res.status}): ${JSON.stringify(body)}`);
  }
}

/**
 * 포럼 채널의 게시글(스레드)을 훑어, [lastMonday9, thisMonday9] 창 안에 만들어진
 * 각 사람의 "첫 게시글 생성 시각(ms)"을 수집한다.
 * 생성 시각은 게시글 ID(snowflake)에서 얻으므로 메시지 내용은 전혀 읽지 않는다.
 * 활성 게시글(길드) + 보관된 게시글(채널)을 모두 본다.
 */
export async function collectFirstPostTimes(
  guildId: string,
  forumChannelId: string,
  token: string,
  lastMonday9Ms: number,
  thisMonday9Ms: number,
): Promise<Map<string, number>> {
  const headers = authHeaders(token);
  const firstByUser = new Map<string, number>();
  const consider = (t: any) => {
    if (t.parent_id !== forumChannelId || !t.owner_id) return;
    const ts = snowflakeToMs(t.id);
    if (ts < lastMonday9Ms || ts > thisMonday9Ms) return;
    const prev = firstByUser.get(t.owner_id);
    if (prev === undefined || ts < prev) firstByUser.set(t.owner_id, ts);
  };

  // 활성 게시글
  const activeRes = await fetch(`${API}/guilds/${guildId}/threads/active`, { headers });
  await ensureOk(activeRes, "활성 게시글 조회");
  const active = (await activeRes.json()) as any;
  for (const t of active.threads ?? []) consider(t);

  // 보관된 게시글 (archive_timestamp 기준 페이지네이션)
  let before: string | undefined;
  while (true) {
    const url = new URL(`${API}/channels/${forumChannelId}/threads/archived/public`);
    url.searchParams.set("limit", "100");
    if (before) url.searchParams.set("before", before);
    const res = await fetch(url, { headers });
    await ensureOk(res, "보관 게시글 조회");
    const page = (await res.json()) as any;
    const threads: any[] = page.threads ?? [];
    if (threads.length === 0) break;
    for (const t of threads) consider(t);
    if (!page.has_more) break;
    before = threads[threads.length - 1]?.thread_metadata?.archive_timestamp;
    if (!before) break;
  }

  return firstByUser;
}

/** 이름이 일치하는 역할의 ID (없으면 null) */
export async function findRoleId(
  guildId: string,
  roleName: string,
  token: string,
): Promise<string | null> {
  const res = await fetch(`${API}/guilds/${guildId}/roles`, { headers: authHeaders(token) });
  await ensureOk(res, "역할 목록 조회");
  const roles = (await res.json()) as any[];
  const role = roles.find((r) => r.name === roleName);
  return role ? (role.id as string) : null;
}

/**
 * 특정 역할을 가진 사람(비봇) ID 목록 — 페이지네이션.
 * ⚠️ GET /guilds/{id}/members 는 GUILD_MEMBERS(privileged) 인텐트가 켜져 있어야 동작한다.
 */
export async function listRoleMembers(
  guildId: string,
  roleId: string,
  token: string,
): Promise<string[]> {
  const headers = authHeaders(token);
  const ids: string[] = [];
  let after = "0";

  while (true) {
    const url = new URL(`${API}/guilds/${guildId}/members`);
    url.searchParams.set("limit", "1000");
    url.searchParams.set("after", after);
    const res = await fetch(url, { headers });
    await ensureOk(res, "길드 멤버 조회");
    const members = (await res.json()) as any[];
    if (members.length === 0) break;
    for (const m of members) {
      if (!m.user?.bot && (m.roles ?? []).includes(roleId)) ids.push(m.user.id);
    }
    after = members[members.length - 1].user.id;
    if (members.length < 1000) break;
  }

  return ids;
}

/** 채널에 텍스트 메시지 게시 (멘션 핑 허용) */
export async function postMessage(channelId: string, content: string, token: string): Promise<void> {
  const res = await fetch(`${API}/channels/${channelId}/messages`, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ content, allowed_mentions: { parse: ["users"] } }),
  });
  await ensureOk(res, "메시지 전송");
}
