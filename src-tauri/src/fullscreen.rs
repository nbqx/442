//! The sheet's full screen. On macOS it is the window's simple full screen, with the menu bar and
//! the Dock hidden by the app's own presentation options, so the system's menu bar setting has no
//! say. Elsewhere it is the window's ordinary full screen.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

pub const CHANGED: &str = "fullscreen-changed";

/// The state the page was last told. On macOS only `set_sheet_fullscreen` changes it, on the main
/// thread, because native full screen is switched off and simple full screen has no system control.
#[derive(Default)]
pub struct Fullscreen {
  pub(crate) on: AtomicBool,
}

fn publish<R: Runtime>(app: &AppHandle<R>, now: bool) {
  if app.state::<Fullscreen>().on.swap(now, Ordering::SeqCst) != now {
    let _ = app.emit(CHANGED, now);
  }
}

#[tauri::command]
pub fn is_sheet_fullscreen(state: State<'_, Fullscreen>) -> bool {
  state.on.load(Ordering::SeqCst)
}

#[tauri::command]
pub async fn set_sheet_fullscreen<R: Runtime>(window: WebviewWindow<R>, on: bool) -> Result<bool, String> {
  #[cfg(target_os = "macos")]
  return on_main(&window, move |w| macos::set(w, on)).await?;
  #[cfg(not(target_os = "macos"))]
  {
    if on && !window.is_fullscreen().unwrap_or(false) {
      crate::frame::note_before_fullscreen(&window);
    }
    window.set_fullscreen(on).map_err(|e| e.to_string())?;
    let now = window.is_fullscreen().map_err(|e| e.to_string())?;
    publish(window.app_handle(), now);
    Ok(now)
  }
}

/// The window manager can leave full screen by itself, and a resize is how that change arrives.
#[cfg(not(target_os = "macos"))]
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
  if let tauri::WindowEvent::Resized(_) = event {
    if let Ok(now) = window.is_fullscreen() {
      publish(window.app_handle(), now);
    }
  }
}

pub async fn on_main<R: Runtime, T: Send + 'static>(
  window: &WebviewWindow<R>,
  f: impl FnOnce(&WebviewWindow<R>) -> T + Send + 'static,
) -> Result<T, String> {
  let (tx, rx) = std::sync::mpsc::channel();
  let w = window.clone();
  window.run_on_main_thread(move || {
    let _ = tx.send(f(&w));
  })
  .map_err(|e| e.to_string())?;
  tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|e| e.to_string()))
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
pub mod macos {
  use std::sync::atomic::Ordering;

  use dispatch2::{DispatchQueue, MainThreadBound};
  use objc2::rc::Retained;
  use objc2::{sel, MainThreadMarker, Message};
  use objc2_app_kit::{NSApplication, NSApplicationPresentationOptions, NSColor, NSResponder, NSWindow, NSWindowCollectionBehavior};
  use objc2_foundation::{NSObjectProtocol, NSPoint, NSRect, NSSize};
  use tauri::{Manager, Runtime, WebviewWindow};

  use super::Fullscreen;

  /// `HideMenuBar` is only accepted together with `HideDock`.
  const HIDDEN: NSApplicationPresentationOptions =
    NSApplicationPresentationOptions::HideDock.union(NSApplicationPresentationOptions::HideMenuBar);

  /// # Safety
  /// Call on the main thread, while the window is alive.
  pub unsafe fn ns_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<&NSWindow, String> {
    let ptr = window.ns_window().map_err(|e| e.to_string())?;
    unsafe { ptr.cast::<NSWindow>().as_ref() }.ok_or_else(|| "the window has no NSWindow".to_owned())
  }

  /// The green button zooms instead: a second, native full screen would leave the menu bar to the
  /// system setting and could not be told apart from this one.
  pub fn disable_native_fullscreen<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    let ns_window = unsafe { ns_window(window)? };
    let behavior = (ns_window.collectionBehavior() - NSWindowCollectionBehavior::FullScreenPrimary) | NSWindowCollectionBehavior::FullScreenNone;
    ns_window.setCollectionBehavior(behavior);
    Ok(())
  }

  /// The height of the screen's top edge that the camera housing covers, zero on other screens.
  pub fn notch_inset(ns_window: &NSWindow) -> f64 {
    ns_window
      .screen()
      .filter(|screen| screen.respondsToSelector(sel!(safeAreaInsets)))
      .map_or(0.0, |screen| screen.safeAreaInsets().top)
  }

  /// Leaves `top` points of the window above the page, painted the paper's white.
  fn inset_page(ns_window: &NSWindow, top: f64) {
    let Some(content) = ns_window.contentView() else { return };
    let bounds = content.bounds();
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(bounds.size.width, (bounds.size.height - top).max(0.0)));
    for view in content.subviews() {
      view.setFrame(frame);
    }
  }

  /// tao hands the keyboard to its own view each time it changes the window's style, which leaves
  /// the page deaf to every key until it is clicked. Leaving full screen changes the style in a
  /// block tao queues on the main queue, so the keyboard goes back in a block queued behind it.
  fn return_keyboard(ns_window: &NSWindow, to: Option<Retained<NSResponder>>, mtm: MainThreadMarker) {
    let Some(to) = to else { return };
    let held = MainThreadBound::new((ns_window.retain(), to), mtm);
    DispatchQueue::main().exec_async(move || {
      if let Some(mtm) = MainThreadMarker::new() {
        let (ns_window, to) = held.get(mtm);
        ns_window.makeFirstResponder(Some(to));
      }
    });
  }

  pub fn set<R: Runtime>(window: &WebviewWindow<R>, on: bool) -> Result<bool, String> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let state = window.state::<Fullscreen>();
    if state.on.load(Ordering::SeqCst) == on {
      return Ok(on);
    }
    let ns_window = unsafe { ns_window(window)? };
    let app = NSApplication::sharedApplication(mtm);
    let keyboard = ns_window.firstResponder();
    if on {
      crate::frame::note_before_fullscreen(window);
      window.set_simple_fullscreen(true).map_err(|e| e.to_string())?;
      app.setPresentationOptions(HIDDEN);
      ns_window.setBackgroundColor(Some(&NSColor::whiteColor()));
      inset_page(ns_window, notch_inset(ns_window));
    } else {
      inset_page(ns_window, 0.0);
      ns_window.setBackgroundColor(Some(&NSColor::windowBackgroundColor()));
      window.set_simple_fullscreen(false).map_err(|e| e.to_string())?;
    }
    return_keyboard(ns_window, keyboard, mtm);
    super::publish(window.app_handle(), on);
    Ok(on)
  }
}
