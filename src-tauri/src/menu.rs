use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
use tauri::{App, Runtime};

/// Predefined items only. Undo and Redo are left out on purpose: the core owns undo, and a native
/// Undo item would take Cmd+Z before the page sees it.
pub fn install<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
  let handle = app.handle();
  let app_menu = Submenu::with_items(
    handle,
    "memo",
    true,
    &[
      &PredefinedMenuItem::about(handle, None, None)?,
      &PredefinedMenuItem::separator(handle)?,
      &PredefinedMenuItem::hide(handle, None)?,
      &PredefinedMenuItem::separator(handle)?,
      &PredefinedMenuItem::quit(handle, None)?,
    ],
  )?;
  let edit_menu = Submenu::with_items(
    handle,
    "Edit",
    true,
    &[
      &PredefinedMenuItem::cut(handle, None)?,
      &PredefinedMenuItem::copy(handle, None)?,
      &PredefinedMenuItem::paste(handle, None)?,
      &PredefinedMenuItem::select_all(handle, None)?,
    ],
  )?;
  app.set_menu(Menu::with_items(handle, &[&app_menu, &edit_menu])?)?;
  Ok(())
}
