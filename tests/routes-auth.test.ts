import { describe, expect, it } from "vitest";
import { POST as checkPost } from "../src/app/api/monitor/check/route";
import { GET as statusGet } from "../src/app/api/monitor/status/route";
import { POST as statusReportPost } from "../src/app/api/monitor/status-report/route";
import { POST as togglePost } from "../src/app/api/monitor/toggle/route";
import { POST as testNotifPost } from "../src/app/api/monitor/test-notification/route";

describe("Protected administrative API routes", () => {
  it("rejects unauthenticated requests across all monitor control routes", async () => {
    const resStatus = await statusGet(new Request("http://localhost/api/monitor/status"));
    expect(resStatus.status).toBe(401);

    const resCheck = await checkPost(
      new Request("http://localhost/api/monitor/check", { method: "POST" })
    );
    expect(resCheck.status).toBe(401);

    const resToggle = await togglePost(
      new Request("http://localhost/api/monitor/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      })
    );
    expect(resToggle.status).toBe(401);

    const resTestNotif = await testNotifPost(
      new Request("http://localhost/api/monitor/test-notification", {
        method: "POST",
      })
    );
    expect(resTestNotif.status).toBe(401);

    const resStatusReport = await statusReportPost(
      new Request("http://localhost/api/monitor/status-report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "arm" }),
      })
    );
    expect(resStatusReport.status).toBe(401);
  });
});
