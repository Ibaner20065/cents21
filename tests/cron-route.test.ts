import { beforeEach, describe, expect, it } from "vitest";
import { GET as cronGet } from "../src/app/api/cron/check/route";
import { verifySecretHeader } from "../src/lib/auth";

describe("Scheduler authentication", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = "super-secret-cron-token";
  });

  it("rejects unauthorized cron requests with HTTP 401", async () => {
    const reqNoAuth = new Request("http://localhost/api/cron/check");
    const res1 = await cronGet(reqNoAuth);
    expect(res1.status).toBe(401);

    const reqWrongAuth = new Request("http://localhost/api/cron/check", {
      headers: { Authorization: "Bearer wrong-token" },
    });
    const res2 = await cronGet(reqWrongAuth);
    expect(res2.status).toBe(401);
  });

  it("verifies constant-time cron secret header", () => {
    expect(verifySecretHeader("super-secret-cron-token", "super-secret-cron-token")).toBe(true);
    expect(verifySecretHeader("wrong", "super-secret-cron-token")).toBe(false);
    expect(verifySecretHeader(null, "super-secret-cron-token")).toBe(false);
  });
});
