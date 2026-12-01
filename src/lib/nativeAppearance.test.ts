// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("$lib/webAccount", () => ({ isTauriRuntime: mocks.isTauri }));

beforeEach(() => {
  vi.resetModules();
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.isTauri.mockReturnValue(true);
  vi.useFakeTimers();
});

afterEach(() => {
  delete (window as Window & { TepubAndroid?: unknown }).TepubAndroid;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("native appearance synchronization", () => {
  it("does not call native APIs in the web app", async () => {
    mocks.isTauri.mockReturnValue(false);
    const { syncNativeAppearance, showWindowAfterAppearance } =
      await import("./nativeAppearance");
    await syncNativeAppearance("dark", "classic");
    await showWindowAfterAppearance();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("serializes slow IPC and keeps the last rapid preference change", async () => {
    let finish!: () => void;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { syncNativeAppearance } = await import("./nativeAppearance");
    const first = syncNativeAppearance("light", "classic");
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));
    syncNativeAppearance("dark", "classic");
    syncNativeAppearance("system", "warm");
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(mocks.invoke.mock.calls).toEqual([
      [
        "sync_window_appearance",
        { appearance: { uiTheme: "light", uiPalette: "classic" } },
      ],
      [
        "sync_window_appearance",
        { appearance: { uiTheme: "system", uiPalette: "warm" } },
      ],
    ]);
  });

  it("reveals main after native synchronization even when hidden rAF is suspended", async () => {
    let finish!: () => void;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    const { syncNativeAppearance, showWindowAfterAppearance } =
      await import("./nativeAppearance");
    syncNativeAppearance("dark", "classic");
    const show = showWindowAfterAppearance();
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(150);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(150);
    await show;
    expect(mocks.invoke).toHaveBeenLastCalledWith("show_main_window");
  });

  it("still reveals the error UI when native persistence fails", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("config directory read-only"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { syncNativeAppearance, showWindowAfterAppearance } =
      await import("./nativeAppearance");
    await syncNativeAppearance("dark", "warm");
    const show = showWindowAfterAppearance();
    await vi.advanceTimersByTimeAsync(150);
    await show;
    expect(mocks.invoke).toHaveBeenLastCalledWith("show_main_window");
  });

  it("passes the preference and palette to Android instead of a resolved dark boolean", async () => {
    const setAppearance = vi.fn();
    (window as Window & { TepubAndroid?: unknown }).TepubAndroid = {
      setAppearance,
    };
    const { syncNativeAppearance } = await import("./nativeAppearance");
    await syncNativeAppearance("system", "classic");
    expect(setAppearance).toHaveBeenCalledWith("system", "classic");
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("a late Android bridge receives only the latest preference", async () => {
    const { syncNativeAppearance } = await import("./nativeAppearance");
    await syncNativeAppearance("light", "warm");
    await syncNativeAppearance("dark", "classic");
    const setAppearance = vi.fn();
    (window as Window & { TepubAndroid?: unknown }).TepubAndroid = {
      setAppearance,
    };
    await vi.advanceTimersByTimeAsync(250);
    expect(setAppearance).toHaveBeenCalledTimes(1);
    expect(setAppearance).toHaveBeenCalledWith("dark", "classic");
  });
});
