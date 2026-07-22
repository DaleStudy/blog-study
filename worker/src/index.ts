import { buildWeekLabel, classify, computeWeekWindow } from "./time";
import { collectFirstPostTimes, findRoleId, listRoleMembers, postMessage } from "./discord";

export interface Env {
  /** 봇 토큰 (secret) */
  DISCORD_TOKEN: string;
  /** 출석 체크 대상 길드 ID */
  TARGET_GUILD_ID: string;
  /** 경고/지각 리포트와 주간 안내를 올릴 텍스트 채널 ID (블로그-스터디) */
  TARGET_CHANNEL_ID: string;
  /** 블로그 글을 게시글로 올리는 포럼 채널 ID (블로그글-공유) */
  TARGET_FORUM_CHANNEL_ID: string;
  /** 출석 체크 대상 역할명 (기본 "blog") */
  TARGET_ROLE_NAME?: string;
}

function mentions(ids: string[]): string {
  return ids.map((id) => `<@${id}>`).join(" ");
}

function buildReport(
  roleName: string,
  forumChannelId: string,
  warn: string[],
  late: string[],
): string {
  if (warn.length === 0 && late.length === 0) {
    return `지난주 월요일 09:00부터 이번주 월요일 09:00까지 **${roleName}** 역할 대상자 모두 참여해서, 경고나 지각 대상자가 없습니다!`;
  }

  const parts: string[] = [];
  if (warn.length > 0) {
    parts.push(
      `지난주 월요일 09:00부터 이번주 월요일 09:00까지, **${roleName}** 역할 대상자 중 <#${forumChannelId}> 포럼에 글을 게시하지 않아 **경고 1회**를 받은 사람들:\n${mentions(warn)}`,
    );
  }
  if (late.length > 0) {
    parts.push(
      `이번주 월요일 00:00~09:00 사이에, **${roleName}** 역할 대상자 중 <#${forumChannelId}> 포럼에 처음으로 글을 게시해 **지각 1회**를 받은 사람들:\n${mentions(late)}`,
    );
  }
  return parts.join("\n\n");
}

export default {
  async scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const token = env.DISCORD_TOKEN;
    const guildId = env.TARGET_GUILD_ID;
    const channelId = env.TARGET_CHANNEL_ID;
    const forumChannelId = env.TARGET_FORUM_CHANNEL_ID;
    const roleName = env.TARGET_ROLE_NAME ?? "blog";
    const reference = controller.scheduledTime; // ms (UTC)
    const w = computeWeekWindow(reference);

    console.log(
      `[blog-bot] cron=${controller.cron} reference=${new Date(reference).toISOString()} ` +
        `window=[${new Date(w.lastMonday9Utc).toISOString()} .. ${new Date(w.thisMonday9Utc).toISOString()}]`,
    );

    // 1) 대상 역할
    const roleId = await findRoleId(guildId, roleName, token);
    if (!roleId) {
      console.error(`'${roleName}' 역할을 길드에서 찾을 수 없어 출석 체크를 건너뜁니다.`);
    } else {
      // 2) 포럼 게시글 기준 출석 판정 — 창 안에 만들어진 각자의 첫 게시글 시각
      const firstTimes = await collectFirstPostTimes(
        guildId,
        forumChannelId,
        token,
        w.lastMonday9Utc,
        w.thisMonday9Utc,
      );
      const memberIds = await listRoleMembers(guildId, roleId, token);

      const warn: string[] = [];
      const late: string[] = [];
      for (const id of memberIds) {
        switch (classify(firstTimes.get(id), w)) {
          case "late":
            late.push(id);
            break;
          case "warn":
            warn.push(id);
            break;
          // "normal" → 정상 참여, 아무것도 하지 않음
        }
      }

      await postMessage(channelId, buildReport(roleName, forumChannelId, warn, late), token);
      console.log(`[blog-bot] report 게시 완료 warn=${warn.length} late=${late.length}`);
    }

    // 3) 새 주 시작 안내 (역할 유무와 무관하게 항상 게시)
    const label = buildWeekLabel(reference);
    await postMessage(
      channelId,
      `${label}\n이번 주 블로그 글은 <#${forumChannelId}> 포럼에 새 게시글로 올려주세요!`,
      token,
    );
    console.log(`[blog-bot] 주간 안내 게시 완료 "${label}"`);
  },
} satisfies ExportedHandler<Env>;
