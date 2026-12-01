//! Native startup appearance. Only these two non-sensitive preferences are mirrored.
use serde::{Deserialize, Serialize};
#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
use std::path::Path;
use std::{fs, sync::Mutex};
use tauri::{utils::config::Color, Manager};

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemePreference {
    Light,
    Dark,
    #[default]
    System,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Palette {
    #[default]
    Warm,
    Classic,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Appearance {
    pub ui_theme: ThemePreference,
    pub ui_palette: Palette,
}

impl Appearance {
    fn native_theme(self) -> Option<tauri::Theme> {
        match self.ui_theme {
            ThemePreference::Light => Some(tauri::Theme::Light),
            ThemePreference::Dark => Some(tauri::Theme::Dark),
            ThemePreference::System => None,
        }
    }

    fn color(self, system_dark: bool) -> Color {
        let dark = match self.ui_theme {
            ThemePreference::Light => false,
            ThemePreference::Dark => true,
            ThemePreference::System => system_dark,
        };
        // Keep in sync with PALETTE_CANVAS_COLORS and Android Appearance.kt.
        match (self.ui_palette, dark) {
            (Palette::Warm, false) => Color(0xf4, 0xf2, 0xef, 255),
            (Palette::Warm, true) => Color(0x1b, 0x1a, 0x18, 255),
            (Palette::Classic, false) => Color(0xee, 0xf4, 0xf8, 255),
            (Palette::Classic, true) => Color(0x19, 0x1e, 0x26, 255),
        }
    }
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
fn read(path: &Path) -> Appearance {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn load(app: &tauri::AppHandle) -> Appearance {
    app.path()
        .app_config_dir()
        .map(|dir| read(&dir.join("appearance.json")))
        .unwrap_or_default()
}

pub fn apply(window: &tauri::WebviewWindow, appearance: Appearance) -> tauri::Result<()> {
    // None preserves OS tracking. Pinning the resolved light/dark here would
    // prevent matchMedia from seeing future system changes in WebView2.
    window.set_theme(appearance.native_theme())?;
    let dark = window
        .theme()
        .map(|t| t == tauri::Theme::Dark)
        .unwrap_or(false);
    window.set_background_color(Some(appearance.color(dark)))
}

static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[tauri::command]
pub fn sync_window_appearance(
    window: tauri::WebviewWindow,
    appearance: Appearance,
) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().map_err(|e| e.to_string())?;
    // Sync the window even if persistence fails (for example a read-only config dir).
    apply(&window, appearance).map_err(|e| e.to_string())?;
    let dir = window
        .app_handle()
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?;
    let path = dir.join("appearance.json");
    // Mounts, storage events and system theme changes needn't rewrite the file.
    if fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Appearance>(&bytes).ok())
        == Some(appearance)
    {
        return Ok(());
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&appearance).map_err(|e| e.to_string())?;
    crate::fs_utils::atomic_write(&path, &bytes)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod desktop {
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::Manager;

    #[derive(Default)]
    pub struct StartupWindow(pub AtomicBool);

    pub fn show(window: &tauri::WebviewWindow) -> tauri::Result<()> {
        if window.label() == "main"
            && !window
                .state::<StartupWindow>()
                .0
                .swap(true, Ordering::SeqCst)
        {
            window.show()?;
        }
        Ok(())
    }

    pub fn prepare(window: &tauri::WebviewWindow) {
        window
            .state::<StartupWindow>()
            .0
            .store(false, Ordering::SeqCst);
        let _ = super::apply(window, super::load(window.app_handle()));
        // If frontend loading fails, expose the window with the mirrored color
        // so users can see the error instead of leaving an invisible process.
        let window = window.clone();
        tauri::async_runtime::spawn(async move {
            // Use a standard worker: no Tokio timer dependency in this crate.
            tauri::async_runtime::spawn_blocking(move || {
                std::thread::sleep(std::time::Duration::from_secs(8));
                let _ = show(&window);
            })
            .await
            .ok();
        });
    }
}

#[tauri::command]
pub fn show_main_window(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    desktop::show(&window).map_err(|e| e.to_string())?;
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = window;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_theme_overrides_system_and_palette_selects_canvas() {
        for (palette, light, dark) in [
            (
                Palette::Warm,
                Color(244, 242, 239, 255),
                Color(27, 26, 24, 255),
            ),
            (
                Palette::Classic,
                Color(238, 244, 248, 255),
                Color(25, 30, 38, 255),
            ),
        ] {
            for system_dark in [false, true] {
                assert_eq!(
                    Appearance {
                        ui_palette: palette,
                        ui_theme: ThemePreference::Light
                    }
                    .color(system_dark),
                    light
                );
                assert_eq!(
                    Appearance {
                        ui_palette: palette,
                        ui_theme: ThemePreference::Dark
                    }
                    .color(system_dark),
                    dark
                );
            }
            let system = Appearance {
                ui_palette: palette,
                ui_theme: ThemePreference::System,
            };
            assert_eq!(system.native_theme(), None);
            assert_eq!(system.color(false), light);
            assert_eq!(system.color(true), dark);
        }
    }

    #[test]
    fn mirror_survives_restart_and_invalid_files_fall_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("appearance.json");
        assert_eq!(read(&path), Appearance::default());
        let saved = Appearance {
            ui_theme: ThemePreference::Dark,
            ui_palette: Palette::Classic,
        };
        crate::fs_utils::atomic_write(&path, &serde_json::to_vec(&saved).unwrap()).unwrap();
        assert_eq!(read(&path), saved);
        for bytes in [
            b"{broken".as_slice(),
            br#"{"uiTheme":"invalid"}"#,
            br#"{"uiPalette":"invalid"}"#,
        ] {
            fs::write(&path, bytes).unwrap();
            assert_eq!(read(&path), Appearance::default());
        }
        assert!(serde_json::from_str::<Appearance>(r#"{"apiKey":"secret"}"#).is_err());
    }
}
