const COMMANDS: &[&str] = &["pick_open", "pick_save", "read_file", "write_file_atomic", "list_fonts", "read_font_face"];
const WITH_SELFTEST: &[&str] = &[
  "pick_open",
  "pick_save",
  "read_file",
  "write_file_atomic",
  "list_fonts",
  "read_font_face",
  "selftest_report",
  "selftest_finish",
  "selftest_register_temp",
  "selftest_font_sources",
  "selftest_font_bytes",
];

fn main() {
  let commands = if std::env::var_os("CARGO_FEATURE_SELFTEST").is_some() { WITH_SELFTEST } else { COMMANDS };
  tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(commands)))
    .expect("failed to run tauri-build");
}
