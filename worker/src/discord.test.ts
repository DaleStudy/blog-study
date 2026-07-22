import { describe, expect, it } from "vitest";
import { snowflakeToMs } from "./discord";

describe("snowflakeToMs", () => {
  it("운영 봇 메시지 ID의 생성 시각과 일치한다", () => {
    // DaleStudy 봇의 "블로그 07/13 - 07/19" 메시지 — Discord timestamp: 2026-07-13T00:00:57.267Z
    expect(new Date(snowflakeToMs("1526015542237069445")).toISOString()).toBe(
      "2026-07-13T00:00:57.267Z",
    );
  });
});
