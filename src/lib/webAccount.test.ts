// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getWebAccountSession,
  loginWebAccount,
  registerWebAccount,
} from "./webAccount";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  vi.stubEnv("DEV", true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe("web accounts", () => {
  it("never silently creates a local account in production", async () => {
    vi.stubEnv("DEV", false);
    await expect(registerWebAccount("account", "Fixture-123")).rejects.toThrow(
      "offline",
    );
    expect(localStorage.getItem("tepub-web-local-users")).toBeNull();
  });

  it("development accounts store salted hashes and still support normal login", async () => {
    await registerWebAccount("account", "Fixture-123");
    const raw = localStorage.getItem("tepub-web-local-users")!;
    expect(raw).not.toContain("Fixture-123");
    expect(JSON.parse(raw).account.passwordHash).toHaveLength(64);
    await expect(loginWebAccount("ACCOUNT", "wrong")).rejects.toThrow();
    await loginWebAccount("ACCOUNT", "Fixture-123");
    expect(getWebAccountSession()?.localOnly).toBe(true);
  });

  it("migrates a successful legacy local login without losing its settings", async () => {
    localStorage.setItem(
      "tepub-web-local-users",
      JSON.stringify({
        account: { password: "Fixture-123", settings: { theme: "dark" } },
      }),
    );
    const result = await loginWebAccount("account", "Fixture-123");
    expect(result.settings).toEqual({ theme: "dark" });
    const raw = localStorage.getItem("tepub-web-local-users")!;
    expect(raw).not.toContain("Fixture-123");
    expect(JSON.parse(raw).account.password).toBeUndefined();
  });

  it("keeps real server authentication and never falls back after an HTTP error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            username: "account",
            token: "server-token",
            settings: { theme: "dark" },
          }),
        ),
      ),
    );
    await loginWebAccount("account", "Fixture-123");
    expect(getWebAccountSession()?.localOnly).toBe(false);
    expect(getWebAccountSession()?.token).toBe("server-token");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response('{"error":"unauthorized"}', { status: 401 }),
        ),
    );
    await expect(loginWebAccount("account", "wrong")).rejects.toThrow(
      "unauthorized",
    );
    expect(localStorage.getItem("tepub-web-local-users")).toBeNull();
  });
});
