import { describe, expect, it } from "vitest";
import {
  describeHostGrantRefusal,
  mayAnswerLater,
} from "../src/core/host-grant-refusal";

const describeOnSite = (status: number | null, appId?: string) =>
  describeHostGrantRefusal({
    endpoint: "https://airjam.io/api/airjam/host-grant",
    appId,
    pageOrigin: "https://my-game.example",
    status,
  });

describe("a refused host grant", () => {
  it("names the site to allow and where, for a refusal and an unreadable answer", () => {
    for (const status of [403, null]) {
      const reason = describeOnSite(status, "aj_app_mine");
      expect(reason).toContain("https://my-game.example");
      expect(reason).toContain("Allowed origins");
      expect(reason).toContain("https://airjam.io/studio");
    }
  });

  it("asks for the App ID when the game has none", () => {
    expect(describeOnSite(403)).toContain("VITE_AIR_JAM_APP_ID");
  });

  it("blames no setting for a busy or broken service", () => {
    for (const status of [429, 503])
      expect(describeOnSite(status, "aj_app_mine")).not.toContain("origins");
  });

  it("says it tries again exactly when the page does", () => {
    for (const status of [null, 200, 400, 403, 429, 503])
      expect(
        describeOnSite(status, "aj_app_mine").includes("Trying again"),
      ).toBe(mayAnswerLater(status));
  });
});
