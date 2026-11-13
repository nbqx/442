use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const FILE_ID_HEADER: &str = "memo-file-id";
const TEXT_EXTENSIONS: &[&str] = &["txt", "text", "md"];
static TEMP_SEQ: AtomicU32 = AtomicU32::new(0);

/// Opaque to the WebView: it names a row in [`FileTable`], never a path.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct FileId(u32);

#[derive(Debug, Serialize)]
pub struct FileEntry {
  id: FileId,
  name: String,
}

#[derive(Debug, thiserror::Error)]
pub enum FileError {
  #[error("no file is registered under this id")]
  UnknownId,
  #[error("the request carries no valid {FILE_ID_HEADER} header")]
  MissingId,
  #[error("the request body is not raw bytes")]
  NotBytes,
  #[error("the chosen path has no file name")]
  NoFileName,
  #[error("the chosen file has become a symbolic link since it was chosen, so it was left alone")]
  BecameLink,
  #[error("the file table is full")]
  TableFull,
  #[error("the dialog failed: {0}")]
  Dialog(String),
  #[error("{0}")]
  Io(#[from] std::io::Error),
}

impl Serialize for FileError {
  fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&self.to_string())
  }
}

/// The only owner of chosen paths. Rows are added by a dialog (or the self-test) and never removed,
/// so an id stays valid for the life of the process and the next id is the row count plus one.
#[derive(Default)]
pub struct FileTable {
  paths: Mutex<HashMap<FileId, PathBuf>>,
}

impl FileTable {
  /// Resolves the chosen path once, here: a link the user picked stands for the file it points to
  /// now, and later writes never resolve it again.
  pub fn register(&self, chosen: PathBuf) -> Result<FileEntry, FileError> {
    let name = chosen.file_name().ok_or(FileError::NoFileName)?.to_string_lossy().into_owned();
    let path = resolve_chosen(&chosen)?;
    let mut paths = self.lock();
    let id = FileId(u32::try_from(paths.len() + 1).map_err(|_| FileError::TableFull)?);
    paths.insert(id, path);
    Ok(FileEntry { id, name })
  }

  fn path(&self, id: FileId) -> Result<PathBuf, FileError> {
    self.lock().get(&id).cloned().ok_or(FileError::UnknownId)
  }

  fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<FileId, PathBuf>> {
    self.paths.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
  }
}

#[cfg(not(unix))]
compile_error!("the file handles rely on openat and renameat, so memo builds for unix platforms only");

const TEMP_ATTEMPTS: usize = 16;

fn resolve_chosen(chosen: &Path) -> Result<PathBuf, FileError> {
  match fs::canonicalize(chosen) {
    Ok(resolved) => Ok(resolved),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
      let name = chosen.file_name().ok_or(FileError::NoFileName)?;
      let parent = chosen.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
      Ok(fs::canonicalize(parent)?.join(name))
    }
    Err(e) => Err(e.into()),
  }
}

fn random_temp_names(target_name: &str) -> impl Iterator<Item = String> + '_ {
  std::iter::repeat_with(move || {
    let nonce = getrandom::u64().unwrap_or_else(|_| u64::from(std::process::id()) << 32 | u64::from(TEMP_SEQ.fetch_add(1, Ordering::Relaxed)));
    format!(".{target_name}.{nonce:016x}.memo-tmp")
  })
}

fn split(path: &Path) -> Result<(&Path, &std::ffi::OsStr), FileError> {
  let name = path.file_name().ok_or(FileError::NoFileName)?;
  let dir = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
  Ok((dir, name))
}

fn link_refused(e: rustix::io::Errno) -> FileError {
  if e == rustix::io::Errno::LOOP {
    FileError::BecameLink
  } else {
    FileError::Io(e.into())
  }
}

/// Reads the stored path without following a link at its last component.
fn read_stored(path: &Path) -> Result<Vec<u8>, FileError> {
  use rustix::fs::{Mode, OFlags};
  let fd = rustix::fs::open(path, OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::empty()).map_err(link_refused)?;
  let mut bytes = Vec::new();
  std::io::Read::read_to_end(&mut File::from(fd), &mut bytes)?;
  Ok(bytes)
}

/// Creates the file exclusively in `dir`: an existing file or symbolic link at the name is never
/// opened, followed or truncated, and the next name is tried instead.
fn create_temp(dir: &rustix::fd::OwnedFd, names: impl Iterator<Item = String>) -> Result<(String, File), FileError> {
  use rustix::fs::{Mode, OFlags};
  for name in names.take(TEMP_ATTEMPTS) {
    let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    match rustix::fs::openat(dir, name.as_str(), flags, Mode::from_bits_truncate(0o600)) {
      Ok(fd) => return Ok((name, File::from(fd))),
      Err(rustix::io::Errno::EXIST) => {}
      Err(e) => return Err(FileError::Io(e.into())),
    }
  }
  Err(FileError::Io(std::io::Error::new(std::io::ErrorKind::AlreadyExists, "no free temporary file name")))
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), FileError> {
  let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
  write_atomic_with(target, bytes, random_temp_names(&name))
}

/// Writes a temp file beside the target, flushes it, then renames it over the target, so a crash
/// leaves the old file or the new one, never a torn mix. Every step is relative to one opened
/// handle on the parent directory, so the directory cannot be swapped between the check and the
/// rename. A target that has become a symbolic link is refused; were one swapped in after the
/// check, the rename replaces the link itself and its target is still untouched.
fn write_atomic_with(target: &Path, bytes: &[u8], names: impl Iterator<Item = String>) -> Result<(), FileError> {
  use rustix::fs::{AtFlags, FileType, Mode, OFlags, RawMode};
  let (dir_path, name) = split(target)?;
  let dir = rustix::fs::open(dir_path, OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::empty()).map_err(link_refused)?;
  let existing = match rustix::fs::statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW) {
    Ok(stat) => Some(RawMode::from(stat.st_mode)),
    Err(rustix::io::Errno::NOENT) => None,
    Err(e) => return Err(FileError::Io(e.into())),
  };
  if existing.is_some_and(|mode| FileType::from_raw_mode(mode) == FileType::Symlink) {
    return Err(FileError::BecameLink);
  }
  let (temp, mut file) = create_temp(&dir, names)?;
  let result = (|| -> std::io::Result<()> {
    if let Some(mode) = existing {
      rustix::fs::fchmod(&file, Mode::from_raw_mode(mode & 0o7777))?;
    }
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    rustix::fs::renameat(&dir, temp.as_str(), &dir, name)?;
    rustix::fs::fsync(&dir)?;
    Ok(())
  })();
  if result.is_err() {
    let _ = rustix::fs::unlinkat(&dir, temp.as_str(), AtFlags::empty());
  }
  Ok(result?)
}

fn file_id_from(request: &Request<'_>) -> Result<FileId, FileError> {
  request
    .headers()
    .get(FILE_ID_HEADER)
    .and_then(|v| v.to_str().ok())
    .and_then(|v| v.parse::<u32>().ok())
    .map(FileId)
    .ok_or(FileError::MissingId)
}

fn suggested_file_name(suggested: &str) -> String {
  Path::new(suggested)
    .file_name()
    .map(|n| n.to_string_lossy().into_owned())
    .filter(|n| !n.is_empty())
    .unwrap_or_else(|| "memo.txt".to_owned())
}

async fn run_dialog<F>(f: F) -> Result<Option<PathBuf>, FileError>
where
  F: FnOnce() -> Option<tauri_plugin_dialog::FilePath> + Send + 'static,
{
  let chosen = tauri::async_runtime::spawn_blocking(f).await.map_err(|e| FileError::Dialog(e.to_string()))?;
  chosen.map(|p| p.into_path().map_err(|e| FileError::Dialog(e.to_string()))).transpose()
}

#[tauri::command]
pub async fn pick_open(app: AppHandle, window: WebviewWindow) -> Result<Option<FileEntry>, FileError> {
  let dialog = app.dialog().file().set_parent(&window).add_filter("テキスト", TEXT_EXTENSIONS);
  let chosen = run_dialog(move || dialog.blocking_pick_file()).await?;
  chosen.map(|path| app.state::<FileTable>().register(path)).transpose()
}

#[tauri::command]
pub async fn pick_save(app: AppHandle, window: WebviewWindow, suggested_name: String) -> Result<Option<FileEntry>, FileError> {
  let dialog = app
    .dialog()
    .file()
    .set_parent(&window)
    .add_filter("テキスト", TEXT_EXTENSIONS)
    .set_file_name(suggested_file_name(&suggested_name));
  let chosen = run_dialog(move || dialog.blocking_save_file()).await?;
  chosen.map(|path| app.state::<FileTable>().register(path)).transpose()
}

#[tauri::command]
pub async fn read_file(table: State<'_, FileTable>, id: FileId) -> Result<Response, FileError> {
  let path = table.path(id)?;
  let bytes = tauri::async_runtime::spawn_blocking(move || read_stored(&path))
    .await
    .map_err(|e| FileError::Io(std::io::Error::other(e)))??;
  Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn write_file_atomic(table: State<'_, FileTable>, request: Request<'_>) -> Result<(), FileError> {
  let path = table.path(file_id_from(&request)?)?;
  let InvokeBody::Raw(bytes) = request.body() else {
    return Err(FileError::NotBytes);
  };
  let bytes = bytes.clone();
  tauri::async_runtime::spawn_blocking(move || write_atomic(&path, &bytes))
    .await
    .map_err(|e| FileError::Io(std::io::Error::other(e)))??;
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  fn names(list: &[&str]) -> impl Iterator<Item = String> {
    list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>().into_iter()
  }

  fn listing(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir).expect("list").map(|e| e.expect("entry").file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
  }

  #[test]
  fn write_atomic_replaces_contents_and_leaves_no_temp_file() {
    let dir = tempfile::tempdir().expect("temp dir");
    let target = dir.path().join("a.txt");
    fs::write(&target, b"old contents that are longer").expect("seed");
    write_atomic(&target, "新しい".as_bytes()).expect("write");
    assert_eq!(fs::read(&target).expect("read"), "新しい".as_bytes());
    assert_eq!(listing(dir.path()), vec!["a.txt"]);
  }

  #[test]
  fn a_file_already_at_the_temp_name_is_left_alone() {
    let dir = tempfile::tempdir().expect("temp dir");
    let target = dir.path().join("a.txt");
    let squatter = dir.path().join("taken");
    fs::write(&squatter, b"not yours").expect("seed");
    write_atomic_with(&target, b"new", names(&["taken", "free"])).expect("write");
    assert_eq!(fs::read(&squatter).expect("read"), b"not yours");
    assert_eq!(fs::read(&target).expect("read"), b"new");
    assert_eq!(listing(dir.path()), vec!["a.txt", "taken"]);
  }

  #[cfg(unix)]
  #[test]
  fn a_symlink_at_the_temp_name_is_not_followed() {
    let dir = tempfile::tempdir().expect("temp dir");
    let victim = dir.path().join("victim.txt");
    fs::write(&victim, b"precious").expect("seed");
    std::os::unix::fs::symlink(&victim, dir.path().join("taken")).expect("link");
    std::os::unix::fs::symlink(dir.path().join("nowhere"), dir.path().join("dangling")).expect("link");
    write_atomic_with(&dir.path().join("a.txt"), b"new", names(&["taken", "dangling", "free"])).expect("write");
    assert_eq!(fs::read(&victim).expect("read"), b"precious");
    assert!(!dir.path().join("nowhere").exists());
    assert_eq!(fs::read(dir.path().join("a.txt")).expect("read"), b"new");
  }

  #[cfg(unix)]
  #[test]
  fn the_targets_permissions_are_kept() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().expect("temp dir");
    let target = dir.path().join("a.txt");
    fs::write(&target, b"old").expect("seed");
    fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).expect("chmod");
    write_atomic(&target, b"new").expect("write");
    assert_eq!(fs::metadata(&target).expect("meta").permissions().mode() & 0o777, 0o640);
  }

  #[test]
  fn a_failed_write_leaves_no_temp_file() {
    let dir = tempfile::tempdir().expect("temp dir");
    let target = dir.path().join("occupied");
    fs::create_dir(&target).expect("dir");
    fs::write(target.join("inside"), b"x").expect("seed");
    assert!(write_atomic(&target, b"new").is_err());
    assert_eq!(listing(dir.path()), vec!["occupied"]);
  }

  #[test]
  fn registering_a_link_stores_the_file_it_points_to() {
    let dir = tempfile::tempdir().expect("temp dir");
    let real = dir.path().join("real.txt");
    let link = dir.path().join("link.txt");
    fs::write(&real, b"old").expect("seed");
    std::os::unix::fs::symlink(&real, &link).expect("link");
    let table = FileTable::default();
    let entry = table.register(link.clone()).expect("register");
    assert_eq!(entry.name, "link.txt");
    let stored = table.path(entry.id).expect("stored");
    assert_eq!(stored, fs::canonicalize(&real).expect("canonical"));
    write_atomic(&stored, b"new").expect("write");
    assert_eq!(fs::read(&real).expect("read"), b"new");
    assert!(fs::symlink_metadata(&link).expect("meta").file_type().is_symlink());
  }

  #[test]
  fn a_stored_path_that_became_a_link_is_refused_and_its_target_left_alone() {
    let dir = tempfile::tempdir().expect("temp dir");
    let chosen = dir.path().join("chosen.txt");
    let elsewhere = dir.path().join("elsewhere.txt");
    fs::write(&chosen, b"mine").expect("seed");
    fs::write(&elsewhere, b"not mine").expect("seed");
    let table = FileTable::default();
    let entry = table.register(chosen.clone()).expect("register");
    let stored = table.path(entry.id).expect("stored");
    fs::remove_file(&chosen).expect("remove");
    std::os::unix::fs::symlink(&elsewhere, &chosen).expect("link");
    assert!(matches!(write_atomic(&stored, b"redirected"), Err(FileError::BecameLink)));
    assert!(matches!(read_stored(&stored), Err(FileError::BecameLink)));
    assert_eq!(fs::read(&elsewhere).expect("read"), b"not mine");
    assert!(fs::symlink_metadata(&chosen).expect("meta").file_type().is_symlink());
    assert_eq!(listing(dir.path()), vec!["chosen.txt", "elsewhere.txt"]);
  }

  #[test]
  fn unknown_ids_are_refused() {
    let table = FileTable::default();
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = table.register(dir.path().join("x.txt")).expect("register");
    assert_eq!(entry.name, "x.txt");
    assert!(table.path(entry.id).is_ok());
    assert!(matches!(table.path(FileId(entry.id.0 + 1)), Err(FileError::UnknownId)));
  }

  #[test]
  fn a_suggested_name_cannot_carry_a_directory() {
    assert_eq!(suggested_file_name("../../etc/passwd"), "passwd");
    assert_eq!(suggested_file_name(""), "memo.txt");
  }
}
