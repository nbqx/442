//! Compiled only with `--features selftest`, and inert unless `MEMO_SELFTEST=1` is set at launch.

use std::time::Duration;

use tauri::ipc::CapabilityBuilder;
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime, State};

use crate::files::{FileEntry, FileError, FileTable};

const PREFIX: &str = "MEMO_SELFTEST";
const DEADLINE: Duration = Duration::from_secs(150);
const PROBE_DUMP_AFTER: Duration = Duration::from_secs(15);
const COMMANDS: &[&str] = &["selftest_report", "selftest_finish", "selftest_register_temp"];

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

