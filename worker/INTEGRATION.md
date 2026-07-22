# blog-study Worker → community-manager 통합 계획서

> 상태: **계획서 (미구현)** · 대상: `~/study/blog-study/worker` → `~/study/community-manager`
> 결정 사항: **역할 보유자 조회는 역할 ID 방식**(community-manager의 `ROLE_TEAM_CONFIG` 관행에 맞춤, `findRoleId` 제거)

---

## 1. 결론

**통합은 가능하고, 별도 Worker를 새로 띄우는 것보다 낫다.** community-manager가 이미
`scheduled()` Cron 핸들러를 가진 Cloudflare Worker이고, blog-study worker와 **같은 봇 토큰·같은
길드·같은 Discord REST v10 관례**를 쓰기 때문이다. blog-study의 주간 출석 잡은 기존 `scheduled()`에
**cron 패턴 분기**로 얹으면 된다.

## 2. 현재 스냅샷

| | community-manager | blog-study/worker |
| --- | --- | --- |
| 런타임 | Cloudflare Worker | Cloudflare Worker (스캐폴드) |
| 엔트리 | `src/index.ts` (`fetch` + `scheduled`) | `src/index.ts` (`scheduled`만) |
| Cron | `*/20 * * * *` (포럼 가입 처리) | `0 0 * * MON` (주간 출석) |
| Discord 인증 | `Bot ${DISCORD_TOKEN}` + 인터랙션(Ed25519) | `Bot ${DISCORD_TOKEN}` (인터랙션 없음) |
| 길드 | `DISCORD_GUILD_ID` (secret) | `TARGET_GUILD_ID` |
| 테스트 | vitest | vitest |
| REST 헬퍼 | `assignRole`, `getForumPosts`, `replyToMessage`, `addReaction`, `verifySignature` | `collectFirstPostTimes`, `listRoleMembers`, `postMessage`, `snowflakeToMs` (+ `findRoleId` — **제거 예정**) |

두 헬퍼 집합은 **이름·역할이 전부 다르므로 병합 시 충돌이 없다.**

## 3. 통합 아키텍처 — 한 Worker, 두 Cron

Cloudflare는 `triggers.crons` 배열에 여러 패턴을 넣을 수 있고, `scheduled()` 핸들러는
발화한 패턴을 `event.cron`으로 받는다. 이걸로 분기한다.

```ts
// src/index.ts
async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
  if (event.cron === "0 0 * * MON") {
    ctx.waitUntil(handleWeeklyAttendance(env, event.scheduledTime)); // 신규
  } else {
    ctx.waitUntil(handleChannelJoin(env));                            // 기존 (*/20)
  }
}
```

> 현재는 `_event`를 무시하고 있으므로 `event`로 바꿔 `event.cron` / `event.scheduledTime`을 읽도록
> 시그니처만 손보면 된다. 기존 20분 잡의 동작은 그대로다.

## 4. 역할 조회 방식 — 역할 ID (결정됨)

blog-study 원본은 역할을 **이름("blog")으로** 찾았다(`findRoleId` → `GET /guilds/{id}/roles`).
community-manager는 `ROLE_TEAM_CONFIG`에 **역할 ID**를 담아 쓰므로 그 관행에 맞춘다.

**변경 요지**
- `discord.ts`의 **`findRoleId` 이식하지 않음(제거)** — 관행상 불필요.
- `env.TARGET_ROLE_NAME` 대신 **`BLOG_STUDY_ROLE_ID`** 를 직접 `listRoleMembers(guildId, roleId, token)`에 전달.
- 리포트 문구의 표시용 라벨은 **모듈 상수 `const ROLE_LABEL = "blog"`** 로 고정한다.
  (역할명 조회 API 호출을 없애고, 불필요한 환경 변수도 추가하지 않기 위함 — 팀 컨벤션 준수.)

이 결정으로 `scheduled()` 로직이 한 단계 짧아진다(역할 존재 여부 사전 조회 불필요, ID 유효성은
`listRoleMembers` 결과로 자연히 드러남).

## 5. 파일별 변경 계획

### 5.1 신규 파일

| 새 파일 | 출처 | 비고 |
| --- | --- | --- |
| `src/attendance.ts` | `worker/src/time.ts` **그대로** | 순수 함수(`computeWeekWindow`/`classify`/`buildWeekLabel`), 의존성 0 |
| `src/attendance.test.ts` | `worker/src/time.test.ts` | import 경로만 `./time` → `./attendance` |

### 5.2 `src/discord.ts` — 함수 추가 (기존 유지 + 아래 append)

- `collectFirstPostTimes(guildId, forumChannelId, token, lastMonday9Ms, thisMonday9Ms)` — 그대로 (`snowflakeToMs` 포함)
- `listRoleMembers(guildId, roleId, token)` — 그대로 ⚠️ GUILD_MEMBERS 필요
- `postMessage(channelId, content, token)` — 그대로
- ~~`findRoleId`~~ — **이식하지 않음**

> `API` 상수(`https://discord.com/api/v10`)와 `authHeaders`/`ensureOk` 헬퍼는 community-manager
> `discord.ts`에 이미 유사 패턴이 있는지 확인 후, 중복되면 기존 것을 재사용하고 없으면 함께 추가한다.

### 5.3 `src/index.ts` — 핸들러 추가

blog-study `scheduled()` 본문을 `handleWeeklyAttendance(env, referenceMs)`로 옮기고,
역할 ID 방식으로 수정한다.

```ts
const ROLE_LABEL = "blog"; // 리포트 표시용

async function handleWeeklyAttendance(env: Env, referenceMs: number): Promise<void> {
  const token = env.DISCORD_TOKEN;
  const guildId = env.DISCORD_GUILD_ID;              // ← 기존 secret 재사용
  const channelId = env.BLOG_STUDY_CHANNEL_ID;       // ← 신규 var (리포트/안내 게시)
  const forumChannelId = env.BLOG_STUDY_FORUM_ID;    // ← 신규 var (블로그글-공유 포럼)
  const roleId = env.BLOG_STUDY_ROLE_ID;             // ← 신규 var (findRoleId 대체)
  const w = computeWeekWindow(referenceMs);

  const firstTimes = await collectFirstPostTimes(guildId, forumChannelId, token, w.lastMonday9Utc, w.thisMonday9Utc);
  const memberIds = await listRoleMembers(guildId, roleId, token);
  const warn: string[] = [], late: string[] = [];
  for (const id of memberIds) {
    const s = classify(firstTimes.get(id), w);
    if (s === "late") late.push(id);
    else if (s === "warn") warn.push(id);
  }
  await postMessage(channelId, buildReport(forumChannelId, warn, late), token);

  // 새 주 시작 안내는 항상 게시
  await postMessage(channelId, `${buildWeekLabel(referenceMs)}\n이번 주 블로그 글은 <#${forumChannelId}> 포럼에 새 게시글로 올려주세요!`, token);
}
```

`buildReport`는 blog-study 문구를 그대로 옮기되 `roleName` 파라미터를 상수 `ROLE_LABEL`로 대체
(`forumChannelId` 파라미터는 유지): `` `... **${ROLE_LABEL}** 역할 대상자 중 <#${forumChannelId}> 포럼에 ...` ``

### 5.4 `src/types.ts` — `Env` 확장

```ts
export interface Env {
  // ...기존 필드...
  BLOG_STUDY_CHANNEL_ID: string; // 리포트/주간 안내를 올릴 블로그-스터디 채널
  BLOG_STUDY_FORUM_ID: string;   // 블로그 글을 게시하는 블로그글-공유 포럼
  BLOG_STUDY_ROLE_ID: string;    // 출석 대상 'blog' 역할 ID
}
```

### 5.5 `wrangler.jsonc`

```jsonc
"triggers": {
  "crons": ["*/20 * * * *", "0 0 * * MON"] // 월 00:00 UTC = 09:00 KST
},
"vars": {
  "GITHUB_ORG": "DaleStudy",
  "ROLE_TEAM_CONFIG": "[...]",
  "BLOG_STUDY_CHANNEL_ID": "<블로그 스터디 채널 ID>", // 비밀 아님
  "BLOG_STUDY_FORUM_ID": "<블로그글-공유 포럼 ID>",   // 비밀 아님
  "BLOG_STUDY_ROLE_ID": "<blog 역할 ID>"              // 비밀 아님
}
```

## 6. 설정값 정리 (필요한 것만 추가)

| 키 | 종류 | 출처 | 신규? |
| --- | --- | --- | --- |
| `DISCORD_TOKEN` | secret | 기존 재사용 | — |
| `DISCORD_GUILD_ID` | secret | 기존 재사용 | — |
| `BLOG_STUDY_CHANNEL_ID` | var | 블로그 스터디 채널 | ✅ |
| `BLOG_STUDY_FORUM_ID` | var | 블로그글-공유 포럼 | ✅ |
| `BLOG_STUDY_ROLE_ID` | var | `blog` 역할 ID | ✅ |

> 컨벤션 준수: 지금 시점에 `.dev.vars`/`wrangler.jsonc`에 **미리 값을 채워 두지 않는다.**
> 실제 통합·배포 시점에만 채운다. 표시용 라벨은 코드 상수(`ROLE_LABEL`)로 두어 환경 변수를 늘리지 않는다.

## 7. 사전 준비 (코드 아님)

- [ ] **동일 길드 확인** — 블로그 스터디 채널이 community-manager의 `DISCORD_GUILD_ID`(운영 DaleStudy 서버)에 속하는지. 다른 서버면 통합 부적합.
- [ ] **GUILD_MEMBERS(privileged) 인텐트 활성화** — `listRoleMembers`가 `GET /guilds/{id}/members`를 쓰므로 필수. (개발자 포털 → Bot) 역할을 이름이 아닌 ID로 찾더라도 이 요구는 동일.
- [ ] `blog` 역할의 **ID 확보** → `BLOG_STUDY_ROLE_ID`.
- [ ] 블로그 스터디 **채널 ID 확보** → `BLOG_STUDY_CHANNEL_ID`.
- [ ] 블로그글-공유 **포럼 채널 ID 확보** → `BLOG_STUDY_FORUM_ID`.

## 8. 테스트 계획

- 단위: `src/attendance.test.ts`(구 `time.test.ts`) 8케이스 — 창 계산 + `classify`(지각 경계 포함) + 스레드명. community-manager는 이미 vitest 사용.
- 로컬 Cron: `wrangler dev --test-scheduled` 후
  `curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=0+0+*+*+1"` 로 주간 잡만 강제 발화.
  (`cron` 파라미터가 분기를 태우므로 20분 잡과 독립 검증 가능.)
- 타입: `tsc --noEmit`.

## 9. 배포 & 롤백

- 배포: 기존 파이프라인 그대로 `npm run deploy`(= `wrangler deploy`). 시크릿은 이미 등록돼 있으므로
  추가할 건 **var 3개**뿐(코드에 포함되어 배포됨).
- 롤백: `wrangler.jsonc`의 `crons`에서 `"0 0 * * MON"` 한 줄만 제거해 재배포하면 주간 잡이 즉시 비활성화.
  코드(핸들러/헬퍼)는 남아 있어도 발화하지 않는다.

## 10. 리스크 & 고려사항

- **Cron 동시 발화**: 매주 월 00:00 UTC에는 `*/20`과 `0 0 * * MON`이 같은 분에 발화하지만,
  Cloudflare는 **각각 별도 scheduled 호출**로 전달(각자 `event.cron`)하므로 분기에서 독립 처리된다.
- **실행 시간 제한**: scheduled 1회당 최대 15분. 주간 잡은 스레드 메시지·멤버 페이지네이션이라
  통상 규모에선 여유. 멤버 수가 매우 크면 `listRoleMembers` 비용만 주의.
- **compatibility_date**: community-manager는 `2024-01-01`. 이식 코드는 표준 `fetch`/`URL`/`BigInt`/`Date`만
  쓰므로 문제 없음(플래그 추가 불필요). `nodejs_compat`는 켜져 있어도 무해.
- **관심사 결합**: 가입 처리 + 주간 출석이 한 Worker에 공존하지만, 둘 다 "DaleStudy 디스코드 운영"이라
  응집도는 높다. 서로 다른 cron·핸들러로 격리되어 상호 간섭 없음.

## 11. 실행 체크리스트 (통합 착수 시)

1. [ ] `src/attendance.ts` + `src/attendance.test.ts` 추가 (time.* 이식, import 경로 수정)
2. [ ] `src/discord.ts`에 포럼/멤버/메시지 헬퍼 3종 append (`findRoleId` 제외)
3. [ ] `src/index.ts`에 `handleWeeklyAttendance` + `buildReport`(라벨 상수화) 추가, `scheduled()` 분기
4. [ ] `src/types.ts` `Env`에 `BLOG_STUDY_CHANNEL_ID` / `BLOG_STUDY_FORUM_ID` / `BLOG_STUDY_ROLE_ID` 추가
5. [ ] `wrangler.jsonc` crons 확장 + vars 3개 추가
6. [ ] `npm test` / `tsc --noEmit` 통과
7. [ ] GUILD_MEMBERS 인텐트 + 채널/역할 ID 확보 (7절)
8. [ ] `wrangler dev --test-scheduled`로 주간 잡 로컬 검증 → `wrangler deploy`
9. [ ] 통합 완료 후 `blog-study/worker/`(독립 스캐폴드) 정리 여부 결정
