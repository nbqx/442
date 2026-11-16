//! The main window's size and position, kept across launches in `window.json` in the app's config
//! folder. Logical points, so a move between screens of different scale keeps the same size.
//! In full screen the window fills the screen, so the frame saved is the one from before.

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, WebviewWindow};

use crate::fullscreen::Fullscreen;

const FILE: &str = "window.json";
/// How much of the title bar must lie on some screen for the saved position to be used.
const GRIP: f64 = 40.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
  x: f64,
  y: f64,
  width: f64,
  height: f64,
}

/// The frame from just before full screen.
#[derive(Default)]
pub struct BeforeFullscreen(Mutex<Option<Frame>>);

fn path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
  app.path().app_config_dir().ok().map(|dir| dir.join(FILE))
}

fn current<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<Frame> {
  let scale = window.scale_factor()?;
  let position = window.outer_position()?.to_logical::<f64>(scale);
  let size = window.inner_size()?.to_logical::<f64>(scale);
  Ok(Frame { x: position.x, y: position.y, width: size.width, height: size.height })
}

/// Call before the window enters full screen.
pub fn note_before_fullscreen<R: Runtime>(window: &WebviewWindow<R>) {
  if let Ok(frame) = current(window) {
    *window.state::<BeforeFullscreen>().0.lock().unwrap() = Some(frame);
  }
}

fn on_screen<R: Runtime>(window: &WebviewWindow<R>, frame: &Frame) -> bool {
  let Ok(monitors) = window.available_monitors() else { return false };
  monitors.iter().any(|m| {
    let scale = m.scale_factor();
    let origin = m.position().to_logical::<f64>(scale);
    let size = m.size().to_logical::<f64>(scale);
    let (left, top, right, bottom) = (origin.x, origin.y, origin.x + size.width, origin.y + size.height);
    let grip_left = frame.x.max(left);
    let grip_right = (frame.x + frame.width).min(right);
    frame.y >= top && frame.y < bottom && grip_right - grip_left >= GRIP
  })
}

pub fn restore<R: Runtime>(window: &WebviewWindow<R>) {
  let Some(path) = path(window.app_handle()) else { return };
  let Ok(text) = std::fs::read_to_string(path) else { return };
  let Ok(frame) = serde_json::from_str::<Frame>(&text) else { return };
  if frame.width < 1.0 || frame.height < 1.0 {
    return;
  }
  let _ = window.set_size(LogicalSize::new(frame.width, frame.height));
  if on_screen(window, &frame) {
    let _ = window.set_position(LogicalPosition::new(frame.x, frame.y));
  }
}

pub fn save<R: Runtime>(window: &WebviewWindow<R>) {
  let fullscreen = window.state::<Fullscreen>().on.load(Ordering::SeqCst);
  let frame = if fullscreen { *window.state::<BeforeFullscreen>().0.lock().unwrap() } else { current(window).ok() };
  let (Some(frame), Some(path)) = (frame, path(window.app_handle())) else { return };
  if window.is_minimized().unwrap_or(false) {
    return;
  }
  if let Some(dir) = path.parent() {
    let _ = std::fs::create_dir_all(dir);
  }
  if let Ok(text) = serde_json::to_string(&frame) {
    let _ = std::fs::write(path, text);
  }
}
