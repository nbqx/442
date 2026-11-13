//! Compiled only with `--features selftest`, and inert unless `MEMO_SELFTEST=1` is set at launch.

use std::time::Duration;

use tauri::ipc::CapabilityBuilder;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime, State};

use crate::files::{FileEntry, FileError, FileTable};
use crate::fonts::{self, FaceFile, Family, Reach};

const PREFIX: &str = "MEMO_SELFTEST";
const DEADLINE: Duration = Duration::from_secs(150);
const PROBE_DUMP_AFTER: Duration = Duration::from_secs(15);
const COMMANDS: &[&str] = &["selftest_report", "selftest_finish", "selftest_register_temp", "selftest_font_sources", "selftest_font_bytes", "selftest_window_probe"];

pub fn enabled() -> bool {
  std::env::var("MEMO_SELFTEST").as_deref() == Ok("1")
}

fn refuse_unless_enabled() -> Result<(), String> {
  if enabled() {
    Ok(())
  } else {
    Err("the self-test is not enabled".to_owned())
  }
}

/// Defines the flag the page checks before it runs any self-test code, and records what the page
/// cannot see once it is running: CSP violations and console warnings from Tauri's own scripts.
/// IndexedDB is hidden so the self-test's typing never reaches or clears the user's saved draft.
const INIT_SCRIPT: &str = r#"
(() => {
  const probe = { csp: [], warnings: [], errors: [] };
  window.addEventListener("error", (e) => probe.errors.push(`${e.message} ${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => probe.errors.push(`unhandled rejection: ${e.reason}`));
  Object.defineProperty(window, "__MEMO_SELFTEST__", { value: probe });
  Object.defineProperty(window, "indexedDB", { value: undefined });
  document.addEventListener("securitypolicyviolation", (e) => probe.csp.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample}`));
  for (const level of ["warn", "error"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      probe.warnings.push(`${level}: ${args.map(String).join(" ")}`);
      original(...args);
    };
  }
})();
"#;

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
  tauri::plugin::Builder::new("memo-selftest")
    .js_init_script(INIT_SCRIPT.to_owned())
    .on_page_load(|webview, payload| {
      let event = match payload.event() {
        tauri::webview::PageLoadEvent::Started => "started",
        tauri::webview::PageLoadEvent::Finished => "finished",
      };
      let line = serde_json::json!({ "check": "page_load", "event": event, "url": payload.url().as_str(), "label": webview.label() });
      println!("{PREFIX} {line}");
    })
    .on_event(|_app, event| {
      let what = match event {
        tauri::RunEvent::ExitRequested { code, .. } => serde_json::json!({ "check": "exit_requested", "code": code }),
        tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { .. }, .. } => {
          serde_json::json!({ "check": "window_close_requested", "label": label })
        }
        tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } => serde_json::json!({ "check": "window_destroyed", "label": label }),
        _ => return,
      };
      println!("{PREFIX} {what}");
    })
    .build()
}

pub fn setup<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
  let capability = COMMANDS
    .iter()
    .fold(CapabilityBuilder::new("selftest").window("main"), |c, cmd| c.permission(format!("allow-{}", cmd.replace('_', "-"))));
  app.add_capability(capability)?;
  // An occluded WKWebView throttles animation frames and timers, which stalls the frame checks.
  if let Some(window) = app.get_webview_window("main") {
    window.set_always_on_top(true)?;
    window.set_focus()?;
  }
  println!("{PREFIX} {}", serde_json::json!({ "check": "shell", "selftest": true, "pid": std::process::id() }));
  let handle = app.clone();
  std::thread::spawn(move || {
    std::thread::sleep(PROBE_DUMP_AFTER);
    dump_probe(&handle, "probe_early");
    std::thread::sleep(DEADLINE - PROBE_DUMP_AFTER);
    dump_probe(&handle, "probe_at_deadline");
    std::thread::sleep(Duration::from_secs(1));
    println!("{PREFIX} {}", serde_json::json!({ "check": "deadline", "ok": false, "seconds": DEADLINE.as_secs() }));
    handle.exit(2);
  });
  Ok(())
}

/// Reads the page's probe without IPC, so a page whose invoke is broken still shows what broke it.
fn dump_probe<R: Runtime>(app: &AppHandle<R>, check: &'static str) {
  let Some(window) = app.get_webview_window("main") else {
    println!("{PREFIX} {}", serde_json::json!({ "check": check, "window": null }));
    return;
  };
  let result = window.eval_with_callback("JSON.stringify(window.__MEMO_SELFTEST__ ?? null)", move |raw| {
    let probe = serde_json::from_str::<serde_json::Value>(&raw)
      .ok()
      .and_then(|v| v.as_str().and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok()).or(Some(v)))
      .unwrap_or(serde_json::Value::String(raw));
    println!("{PREFIX} {}", serde_json::json!({ "check": check, "probe": probe }));
  });
  if let Err(e) = result {
    println!("{PREFIX} {}", serde_json::json!({ "check": check, "evalError": e.to_string() }));
  }
}

/// Prints one JSON line. Re-serialising guarantees it is valid JSON on a single line.
#[tauri::command]
pub fn selftest_report(line: String) -> Result<(), String> {
  refuse_unless_enabled()?;
  let value: serde_json::Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
  println!("{PREFIX} {value}");
  Ok(())
}

#[tauri::command]
pub fn selftest_finish<R: Runtime>(app: AppHandle<R>, failed: u32) -> Result<(), String> {
  refuse_unless_enabled()?;
  println!("{PREFIX} {{\"check\":\"done\",\"failed\":{failed}}}");
  app.exit(i32::from(failed != 0));
  Ok(())
}

#[tauri::command]
pub fn selftest_register_temp(table: State<'_, FileTable>) -> Result<FileEntry, String> {
  refuse_unless_enabled()?;
  let path = std::env::temp_dir().join(format!("memo-selftest-{}.txt", std::process::id()));
  std::fs::write(&path, b"").map_err(|e| e.to_string())?;
  table.register(path).map_err(|e: FileError| e.to_string())
}

/// Every offered family with the file behind it, including those drawn by name, so the self-test
/// can compare the rule in `fonts::reach_of` with what the page can draw.
fn font_sources() -> &'static [Family] {
  static SOURCES: std::sync::OnceLock<Vec<Family>> = std::sync::OnceLock::new();
  SOURCES.get_or_init(|| fonts::families(&fonts::system_fonts()))
}

fn place_of(path: &std::path::Path) -> &'static str {
  let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
  if path.starts_with("/System/Library/Fonts") {
    "system"
  } else if path.starts_with("/System/Library/AssetsV2") {
    "asset"
  } else if path.starts_with("/Library/Fonts") {
    "library"
  } else if path.starts_with(home.join("Library/Fonts")) {
    "user"
  } else {
    "other"
  }
}

#[tauri::command]
pub async fn selftest_font_sources() -> Result<serde_json::Value, String> {
  refuse_unless_enabled()?;
  tauri::async_runtime::spawn_blocking(|| {
    let rows: Vec<serde_json::Value> = font_sources()
      .iter()
      .enumerate()
      .map(|(row, f)| {
        let size = std::fs::metadata(&f.file.path).map(|m| m.len()).unwrap_or(0);
        let ext = f.file.path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        serde_json::json!({
          "row": row, "family": f.family, "label": f.label, "place": place_of(&f.file.path), "byName": f.reach == Reach::ByName,
          "ext": ext, "index": f.file.index, "fileBytes": size,
        })
      })
      .collect();
    serde_json::Value::Array(rows)
  })
  .await
  .map_err(|e| e.to_string())
}

/// The bytes of any listed family's file, whole or one face cut out, for the experiment only.
#[tauri::command]
pub async fn selftest_font_bytes(row: usize, whole_file: bool, index: Option<u32>) -> Result<tauri::ipc::Response, String> {
  refuse_unless_enabled()?;
  tauri::async_runtime::spawn_blocking(move || {
    let family = font_sources().get(row).ok_or("no such row")?;
    if whole_file {
      std::fs::read(&family.file.path).map_err(|e| e.to_string())
    } else {
      let face = FaceFile { path: family.file.path.clone(), index: index.unwrap_or(family.file.index) };
      fonts::read_face(&face, fonts::MAX_FACE_BYTES).map_err(|e| e.to_string())
    }
  })
  .await
  .map_err(|e| e.to_string())?
  .map(tauri::ipc::Response::new)
}

#[cfg(target_os = "macos")]
fn presentation_names(options: objc2_app_kit::NSApplicationPresentationOptions) -> Vec<&'static str> {
  use objc2_app_kit::NSApplicationPresentationOptions as O;
  [
    (O::AutoHideDock, "autoHideDock"),
    (O::HideDock, "hideDock"),
    (O::AutoHideMenuBar, "autoHideMenuBar"),
    (O::HideMenuBar, "hideMenuBar"),
    (O::FullScreen, "fullScreen"),
    (O::AutoHideToolbar, "autoHideToolbar"),
    (O::DisableProcessSwitching, "disableProcessSwitching"),
    (O::DisableForceQuit, "disableForceQuit"),
  ]
  .into_iter()
  .filter(|(flag, _)| options.contains(*flag))
  .map(|(_, name)| name)
  .collect()
}

#[cfg(target_os = "macos")]
fn rect(r: objc2_foundation::NSRect) -> serde_json::Value {
  serde_json::json!([r.origin.x, r.origin.y, r.size.width, r.size.height])
}

/// What AppKit and Tauri say about the window and the app, read on the main thread.
#[cfg(target_os = "macos")]
fn window_probe<R: Runtime>(window: &tauri::WebviewWindow<R>) -> Result<serde_json::Value, String> {
  use objc2_app_kit::{NSApplication, NSWindowCollectionBehavior, NSWindowStyleMask};

  let mtm = objc2::MainThreadMarker::new().ok_or("not on the main thread")?;
  let app = NSApplication::sharedApplication(mtm);
  let ns_window = unsafe { crate::fullscreen::macos::ns_window(window)? };
  let screen = ns_window.screen().ok_or("the window is on no screen")?;
  let content = ns_window.contentView().ok_or("the window has no content view")?;
  let page: Vec<serde_json::Value> = content.subviews().iter().map(|v| rect(v.frame())).collect();
  let e = |err: tauri::Error| err.to_string();
  let (outer_pos, outer_size, inner_pos, inner_size) =
    (window.outer_position().map_err(e)?, window.outer_size().map_err(e)?, window.inner_position().map_err(e)?, window.inner_size().map_err(e)?);
  Ok(serde_json::json!({
    "screen": { "frame": rect(screen.frame()), "visibleFrame": rect(screen.visibleFrame()), "notchInset": crate::fullscreen::macos::notch_inset(ns_window) },
    "windowFrame": rect(ns_window.frame()),
    "contentBounds": rect(content.bounds()),
    "pageFrames": page,
    "outer": { "position": [outer_pos.x, outer_pos.y], "size": [outer_size.width, outer_size.height] },
    "inner": { "position": [inner_pos.x, inner_pos.y], "size": [inner_size.width, inner_size.height] },
    "scale": window.scale_factor().map_err(e)?,
    "titled": ns_window.styleMask().contains(NSWindowStyleMask::Titled),
    "nativeFullscreenOff": ns_window.collectionBehavior().contains(NSWindowCollectionBehavior::FullScreenNone),
    "appActive": app.isActive(),
    "appPresentation": presentation_names(app.presentationOptions()),
    "systemPresentation": presentation_names(app.currentSystemPresentationOptions()),
  }))
}

#[tauri::command]
pub async fn selftest_window_probe<R: Runtime>(window: tauri::WebviewWindow<R>) -> Result<serde_json::Value, String> {
  refuse_unless_enabled()?;
  #[cfg(target_os = "macos")]
  return crate::fullscreen::on_main(&window, window_probe).await?;
  #[cfg(not(target_os = "macos"))]
  {
    let e = |err: tauri::Error| err.to_string();
    let (outer_size, inner_size) = (window.outer_size().map_err(e)?, window.inner_size().map_err(e)?);
    Ok(serde_json::json!({ "outer": { "size": [outer_size.width, outer_size.height] }, "inner": { "size": [inner_size.width, inner_size.height] }, "fullscreen": window.is_fullscreen().map_err(e)? }))
  }
}
