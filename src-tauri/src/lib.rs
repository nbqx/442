use tauri::Manager;

mod files;
mod fonts;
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
    .setup(|app| {
      let handle = app.handle().clone();
      std::thread::spawn(move || {
        handle.state::<fonts::FontTable>().catalog();
      });
      #[cfg(target_os = "macos")]
      menu::install(app)?;
      #[cfg(feature = "selftest")]
      if selftest::enabled() {
        selftest::setup(app.handle())?;
      }
      Ok(())
    });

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
  ]);
  #[cfg(feature = "selftest")]
  let builder = builder.invoke_handler(tauri::generate_handler![
    files::pick_open,
    files::pick_save,
    files::read_file,
    files::write_file_atomic,
    fonts::list_fonts,
    fonts::read_font_face,
    selftest::selftest_report,
    selftest::selftest_finish,
    selftest::selftest_register_temp,
    selftest::selftest_font_sources,
    selftest::selftest_font_bytes,
  ]);

  builder.run(tauri::generate_context!()).expect("error while running tauri application");
}
