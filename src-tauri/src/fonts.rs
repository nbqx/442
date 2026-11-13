/// Languages whose family names are offered. A face also lists its name in every language it was
/// localised for, and on macOS WebKit resolves few of those (measured: about 290 refused), while
/// each refused name costs the page's probe about 13 ms.
const NAME_LANGUAGES: &[&str] = &["English", "Japanese"];

/// Installed family names, sorted and deduplicated. Names starting with a dot are the system's
/// private faces (for example `.SF NS`), which cannot be asked for by name.
pub fn family_names(db: &fontdb::Database) -> Vec<String> {
  let mut names: Vec<String> = db
    .faces()
    .flat_map(|face| face.families.iter())
    .filter(|(name, language)| !name.is_empty() && !name.starts_with('.') && NAME_LANGUAGES.contains(&language.primary_language()))
    .map(|(name, _)| name.clone())
    .collect();
  names.sort();
  names.dedup();
  names
}

#[tauri::command]
pub async fn list_font_families() -> Result<Vec<String>, String> {
  tauri::async_runtime::spawn_blocking(|| {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    family_names(&db)
  })
  .await
  .map_err(|e| e.to_string())
}
