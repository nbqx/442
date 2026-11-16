use tauri::Manager;

mod files;
mod fonts;
mod frame;
mod fullscreen;
#[cfg(target_os = "macos")]
mod menu;
#[cfg(feature = "selftest")]
mod selftest;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .manage(files::FileTable::default())
    .manage(fonts::FontTable::default())
    .manage(fullscreen::Fullscreen::default())
    .manage(frame::BeforeFullscreen::default())
    .setup(|app| {
      // The window starts hidden so it does not show at the default frame and then jump.
      if let Some(window) = app.get_webview_window("main") {
        if remembers_frame() {
          frame::restore(&window);
        }
        window.show()?;
      }
      let handle = app.handle().clone();
      std::thread::spawn(move || {
        handle.state::<fonts::FontTable>().catalog();
      });
      #[cfg(target_os = "macos")]
      {
        menu::install(app)?;
        if let Some(window) = app.get_webview_window("main") {
          fullscreen::macos::disable_native_fullscreen(&window)?;
        }
      }
      #[cfg(feature = "selftest")]
      if selftest::enabled() {
        selftest::setup(app.handle())?;
      }
      Ok(())
    });

  #[cfg(not(target_os = "macos"))]
  let builder = builder.on_window_event(fullscreen::on_window_event);
  #[cfg(feature = "selftest")]
  let builder = if selftest::enabled() { builder.plugin(selftest::plugin()) } else { builder };

  #[cfg(not(feature = "selftest"))]
  let builder = builder.invoke_handler(tauri::generate_handler![
    files::pick_open,
    files::pick_save,
    files::read_file,
    files::write_file_atomic,
    fonts::list_fonts,
    fonts::read_font_face,
    fullscreen::is_sheet_fullscreen,
    fullscreen::set_sheet_fullscreen,
  ]);
  #[cfg(feature = "selftest")]
  let builder = builder.invoke_handler(tauri::generate_handler![
    files::pick_open,
    files::pick_save,
    files::read_file,
    files::write_file_atomic,
    fonts::list_fonts,
    fonts::read_font_face,
    fullscreen::is_sheet_fullscreen,
    fullscreen::set_sheet_fullscreen,
    selftest::selftest_report,
    selftest::selftest_finish,
    selftest::selftest_register_temp,
    selftest::selftest_font_sources,
    selftest::selftest_font_bytes,
    selftest::selftest_window_probe,
  ]);

  builder
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| match event {
      tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { .. }, .. } if label == "main" => save_frame(app),
      tauri::RunEvent::Exit => save_frame(app),
      _ => {}
    });
}

/// The self-test leaves the user's saved frame alone.
fn remembers_frame() -> bool {
  #[cfg(feature = "selftest")]
  return !selftest::enabled();
  #[cfg(not(feature = "selftest"))]
  true
}

fn save_frame<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
  if let Some(window) = app.get_webview_window("main").filter(|_| remembers_frame()) {
    frame::save(&window);
  }
}
