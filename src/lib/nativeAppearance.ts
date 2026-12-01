import { isTauriRuntime } from "$lib/webAccount";
import type { UiPalette, UiTheme } from "$lib/appSettings";

type Appearance = { uiTheme: UiTheme; uiPalette: UiPalette };
type AndroidAppearanceBridge = {
  setAppearance?: (theme: UiTheme, palette: UiPalette) => void;
  setDarkMode?: (dark: boolean) => void;
};

let latest: Appearance | undefined;
let pending: Appearance | undefined;
let syncing: Promise<void> | undefined;
let androidRetry: ReturnType<typeof setTimeout> | undefined;

function androidBridge() {
  return (window as Window & { TepubAndroid?: AndroidAppearanceBridge })
    .TepubAndroid;
}

function syncAndroid(appearance: Appearance): boolean {
  const bridge = androidBridge();
  if (bridge?.setAppearance) {
    bridge.setAppearance(appearance.uiTheme, appearance.uiPalette);
    return true;
  }
  // Compatibility with older Android shells, including a delayed bridge injection.
  bridge?.setDarkMode?.(
    appearance.uiTheme === "dark" ||
      (appearance.uiTheme === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches),
  );
  return false;
}

/** Serialize native writes so a slow old IPC call cannot overwrite a newer choice. */
export function syncNativeAppearance(uiTheme: UiTheme, uiPalette: UiPalette) {
  if (typeof window === "undefined" || !isTauriRuntime())
    return Promise.resolve();
  latest = { uiTheme, uiPalette };
  if (androidRetry) clearTimeout(androidRetry);
  try {
    if (syncAndroid(latest)) return Promise.resolve();
    androidRetry = setTimeout(() => {
      try {
        if (latest) syncAndroid(latest);
      } catch (error) {
        console.warn("同步 Android 配色失败:", error);
      }
    }, 250);
  } catch (error) {
    console.warn("同步 Android 配色失败:", error);
  }
  pending = latest;
  if (!syncing) {
    syncing = (async () => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        while (pending) {
          const appearance = pending;
          pending = undefined;
          try {
            await invoke("sync_window_appearance", { appearance });
          } catch (error) {
            console.warn("同步原生窗口配色失败:", error);
          }
        }
      } finally {
        syncing = undefined;
      }
    })();
  }
  return syncing;
}

/** Called once by the mounted root layout, after settings and application CSS apply. */
export async function showWindowAfterAppearance() {
  if (!isTauriRuntime()) return;
  try {
    await syncing;
    // Hidden WebViews may suspend animation frames; don't depend on rAF alone.
    await new Promise<void>((resolve) => {
      const timeout = window.setTimeout(resolve, 100);
      requestAnimationFrame(() => {
        window.clearTimeout(timeout);
        resolve();
      });
    });
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("show_main_window");
  } catch (error) {
    console.warn("显示主窗口失败:", error);
  }
}
