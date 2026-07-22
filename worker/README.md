# blog-study-worker

Rust 게이트웨이 봇([`../src/main.rs`](../src/main.rs))을 **Cloudflare Cron Trigger Worker**로 포팅한 버전입니다.
매주 월요일 09:00(KST)에 한 번 실행되어, **블로그글-공유 포럼에 지난 한 주 동안 올라온 게시글**을 기준으로
`blog` 역할 대상자의 출석/지각을 점검하고, 새 주 시작 안내 메시지를 올립니다.

> Rust 원본 및 초기 Worker는 "봇이 매주 스터디 채널에 스레드를 만들고, 그 스레드 안의 메시지 작성자"로
> 출석을 판정했습니다. 스레드에 피드백/잡담이 섞이면 작성자 판별이 어려워지는 문제가 있어,
> **각자 포럼에 글을 게시하는 방식**으로 스터디 운영이 바뀌면서 봇도 포럼 게시글(스레드)의
> `owner_id` + 생성 시각(snowflake) 기준으로 변경했습니다. 메시지는 한 건도 읽지 않습니다.

## 왜 이 구조인가 (Rust 원본과의 매핑)

| Rust 원본 (`serenity` 게이트웨이 봇) | 이 Worker |
| --- | --- |
| `Client`/`EventHandler`/`intents` 상시 WebSocket 연결 | 없음 — 게이트웨이 미사용 |
| `run_weekly_task` 의 무한 루프 + "다음 월요일까지 `sleep`" | Cron Trigger `0 0 * * MON` → `scheduled()` |
| `next_monday_9_kst_as_utc` (직접 스케줄 계산) | 불필요 — Cloudflare가 스케줄링 |
| `reference_utc` (다음 월요일 09:00) | `controller.scheduledTime` |
| 최신 스레드 탐색 + 스레드 메시지 조회 + 주간 스레드 생성 (serenity REST) | 포럼 게시글 메타데이터 조회 + 안내 메시지 게시 (`fetch("https://discord.com/api/v10/...")`) |
| 자격증명: 봇 토큰만 | 동일 (인터랙션 미사용 → PUBLIC_KEY 불필요) |

핵심 판정 로직(`computeWeekWindow` / `classify`)은 [`src/time.ts`](src/time.ts)에 있고,
라이브로 재현하기 어려운 **"지각" 경계**까지 [`src/time.test.ts`](src/time.test.ts)로 검증합니다.

## 셋업

```bash
npm install
cp .dev.vars.example .dev.vars   # DISCORD_TOKEN 채우기
```

`wrangler.jsonc` 의 `vars`(GUILD/CHANNEL/ROLE)는 비밀이 아니라 그대로 두고,
**`DISCORD_TOKEN` 만 비밀**로 다룹니다(로컬은 `.dev.vars`, 운영은 `wrangler secret put`).

> ⚠️ `GET /guilds/{id}/members` 로 역할 보유자를 조회하려면 앱에 **GUILD_MEMBERS(privileged) 인텐트**가
> 켜져 있어야 합니다(개발자 포털 → Bot). 이 Worker는 포럼 게시글(스레드)의 owner/생성시각 메타데이터만 보고
> 메시지는 아예 읽지 않으므로 **MESSAGE_CONTENT 인텐트는 필요 없습니다**(게이트웨이 버전과 달라진 점).

## 로컬 테스트 (Cron 즉시 실행)

게이트웨이 버전의 `RUN_NOW` 트릭에 대응하는 Workers 네이티브 방식입니다.

```bash
npm run dev:cron   # wrangler dev --test-scheduled
# 다른 터미널에서 scheduled 핸들러를 수동 트리거:
curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=0+0+*+*+1"
# (wrangler 버전에 따라 경로가 /__scheduled 일 수 있음)
```

단위 테스트:

```bash
npm test         # vitest
npm run typecheck
```

## 배포

```bash
npx wrangler secret put DISCORD_TOKEN   # 봇 토큰 등록 (한 번)
npm run deploy
```

## 운영 체크리스트

- [ ] `wrangler.jsonc` 의 `TARGET_GUILD_ID` / `TARGET_CHANNEL_ID`(블로그-스터디 채널) /
      `TARGET_FORUM_CHANNEL_ID`(블로그글-공유 포럼) 를 운영 서버 값으로 교체
- [ ] Discord 역할 이름을 `TARGET_ROLE_NAME`(기본 `blog`)과 정확히 일치시키기
- [ ] 앱에 **GUILD_MEMBERS** 인텐트 활성화
- [ ] `wrangler secret put DISCORD_TOKEN`
- [ ] 배포 후 대시보드 → Worker → Settings → Trigger Events 에서 cron 실행 결과 확인
