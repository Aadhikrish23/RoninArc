import { test, expect } from "@playwright/test";
import { checkedCloudUrl, LIVE_CLOUD_HOST } from "../../env";

// E2E_CLOUD_URL points the suite at a cloud somewhere else; it must never be the live one, and only known test hosts without an explicit say-so.
const LOCAL = "http://localhost:5056";

test.describe("E2E_CLOUD_URL guard (env.ts)", () => {
  test("unset or blank means the suite's own cloud; known test hosts pass @positive", () => {
    expect(checkedCloudUrl(undefined, undefined, LOCAL)).toBe(LOCAL);
    expect(checkedCloudUrl("  ", undefined, LOCAL)).toBe(LOCAL);
    expect(checkedCloudUrl("https://roninarc-cloud-rehearsal.onrender.com/", undefined, LOCAL)).toBe("https://roninarc-cloud-rehearsal.onrender.com");
    expect(checkedCloudUrl("http://localhost:6000", undefined, LOCAL)).toBe("http://localhost:6000");
    expect(checkedCloudUrl("http://127.0.0.1:6000/", undefined, LOCAL)).toBe("http://127.0.0.1:6000");
  });

  test("the live cloud is refused, however it is spelled, even with the second variable @negative", () => {
    for (const url of [`https://${LIVE_CLOUD_HOST}`, `https://${LIVE_CLOUD_HOST}/`, `HTTPS://RoninArc-Cloud.OnRender.com/api`, `https://${LIVE_CLOUD_HOST}.`, `https://user@${LIVE_CLOUD_HOST}:443`]) {
      expect(() => checkedCloudUrl(url, undefined, LOCAL), url).toThrow(/LIVE RoninArc Cloud/);
      expect(() => checkedCloudUrl(url, "1", LOCAL), url).toThrow(/LIVE RoninArc Cloud/);
    }
    // the rehearsal host is a different name and is not caught by the live-host rule
    expect(() => checkedCloudUrl("https://roninarc-cloud-rehearsal.onrender.com", undefined, LOCAL)).not.toThrow();
  });

  test("any other host needs E2E_ALLOW_REMOTE_CLOUD=1; a bad URL fails fast @negative", () => {
    expect(() => checkedCloudUrl("https://my-test-cloud.example.test", undefined, LOCAL)).toThrow(/not an allowed test cloud/);
    expect(() => checkedCloudUrl("https://my-test-cloud.example.test", "yes", LOCAL)).toThrow(/E2E_ALLOW_REMOTE_CLOUD=1/);
    expect(checkedCloudUrl("https://my-test-cloud.example.test/", "1", LOCAL)).toBe("https://my-test-cloud.example.test");
    expect(() => checkedCloudUrl("not a url", "1", LOCAL)).toThrow(/not a valid URL/);
    // a look-alike that merely contains the allowed name is not the allowed host
    expect(() => checkedCloudUrl("https://localhost.evil.example.test", undefined, LOCAL)).toThrow(/not an allowed/);
  });
});
