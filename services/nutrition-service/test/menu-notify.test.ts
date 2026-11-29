import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyFamilyChanged } from "../src/utils/menu-notify";

describe("health change → menu-service family-changed (saved menus follow the family)", () => {
  afterEach(() => { delete process.env.MENU_SERVICE_URL; delete process.env.INTERNAL_API_KEY; });

  it("posts the user to /internal/family-changed with the internal key", async () => {
    process.env.MENU_SERVICE_URL = "http://menu-service:4007/";
    process.env.INTERNAL_API_KEY = "k".repeat(40);
    const fetcher = vi.fn(async () => new Response(null, { status: 202 }));
    await notifyFamilyChanged({ userIds: ["u-1"] }, fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://menu-service:4007/internal/family-changed");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("k".repeat(40));
    expect(JSON.parse(String(init.body))).toEqual({ userIds: ["u-1"] });
  });

  it("never throws (menu-service down) and sends nothing without configuration", async () => {
    const fetcher = vi.fn(async () => { throw new Error("down"); });
    await notifyFamilyChanged({ userIds: ["u-1"] }, fetcher as unknown as typeof fetch);
    expect(fetcher).not.toHaveBeenCalled();
    process.env.MENU_SERVICE_URL = "http://menu-service:4007";
    process.env.INTERNAL_API_KEY = "k".repeat(40);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(notifyFamilyChanged({ userIds: ["u-1"] }, fetcher as unknown as typeof fetch)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
