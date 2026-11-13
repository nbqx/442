const COMMANDS: &[&str] = &["pick_open", "pick_save", "read_file", "write_file_atomic", "list_fonts", "read_font_face", "is_sheet_fullscreen", "set_sheet_fullscreen"];
const WITH_SELFTEST: &[&str] = &[
  "pick_open",
  "pick_save",
  "read_file",
  "write_file_atomic",
  "list_fonts",
  "read_font_face",
  "is_sheet_fullscreen",
  "set_sheet_fullscreen",
  "selftest_report",
  "selftest_finish",
  "selftest_register_temp",
  "selftest_font_sources",
  "selftest_font_bytes",
  "selftest_window_probe",
];

fn main() {
  let commands = if std::env::var_os("CARGO_FEATURE_SELFTEST").is_some() { WITH_SELFTEST } else { COMMANDS };
  tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(commands)))
    .expect("failed to run tauri-build");
}
