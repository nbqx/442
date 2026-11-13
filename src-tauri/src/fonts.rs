use std::collections::BTreeMap;
use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

/// The most one face may cost the page.
pub const MAX_FACE_BYTES: u64 = 64 * 1024 * 1024;

/// A family is offered only if its face has a glyph for one of these: the sheet sets Japanese and
/// Latin, and a face with neither would draw everything in the fallback.
const COVERAGE: &[char] = &['あ', '永', 'A'];

/// Opaque to the WebView: a row in the [`FontTable`] that Rust filled from its own scan.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct FaceId(u32);

/// One family as the page sees it. `family` is the name CSS is given and `label` the one shown,
/// its Japanese name when it has one. A family WebKit draws by name carries no id, so the page has
/// nothing to ask for; one it does not draw by name is reachable only through its id.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FontEntry {
  ByName { family: String, label: String },
  FromFile { family: String, label: String, id: FaceId },
}

/// The face chosen to stand for a family: the file and, for a collection, which face in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FaceFile {
  pub path: PathBuf,
  pub index: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reach {
  ByName,
  FromFile,
}

/// One installed family, before ids are given out.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Family {
  pub family: String,
  pub label: String,
  pub file: FaceFile,
  pub reach: Reach,
}

/// What one scan found. Rows are never added or removed after the scan, so an id stays valid for
/// the life of the process.
#[derive(Debug, Default)]
pub struct Catalog {
  entries: Vec<FontEntry>,
  files: BTreeMap<FaceId, FaceFile>,
}

impl Catalog {
  pub fn from_families(families: impl IntoIterator<Item = Family>) -> Catalog {
    let mut catalog = Catalog::default();
    for Family { family, label, file, reach } in families {
      match reach {
        Reach::ByName => catalog.entries.push(FontEntry::ByName { family, label }),
        Reach::FromFile => {
          let Ok(row) = u32::try_from(catalog.files.len()) else { continue };
          let id = FaceId(row);
          catalog.files.insert(id, file);
          catalog.entries.push(FontEntry::FromFile { family, label, id });
        }
      }
    }
    catalog
  }

  pub fn entries(&self) -> &[FontEntry] {
    &self.entries
  }

  pub fn file(&self, id: FaceId) -> Result<&FaceFile, FontError> {
    self.files.get(&id).ok_or(FontError::UnknownId)
  }
}

#[derive(Debug, thiserror::Error)]
pub enum FontError {
  #[error("no face is listed under this id")]
  UnknownId,
  #[error("the face is {0} bytes, more than the {MAX_FACE_BYTES} a face may cost")]
  TooLarge(u64),
  #[error("the font file has become a symbolic link since it was listed, so it was left alone")]
  BecameLink,
  #[error("the font file is not a regular file")]
  NotAFile,
  #[error("the font file is malformed: {0}")]
  Malformed(&'static str),
  #[error("the font scan failed: {0}")]
  Scan(String),
  #[error("{0}")]
  Io(#[from] std::io::Error),
}

impl Serialize for FontError {
  fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&self.to_string())
  }
}

/// Filled once, by a scan started at launch, so the typeface list never waits for it.
#[derive(Default)]
pub struct FontTable {
  catalog: OnceLock<Catalog>,
}

impl FontTable {
  pub fn catalog(&self) -> &Catalog {
    self.catalog.get_or_init(|| Catalog::from_families(families(&system_fonts())))
  }
}

pub fn system_fonts() -> fontdb::Database {
  let mut db = fontdb::Database::new();
  db.load_system_fonts();
  db
}

/// Where WebKit on macOS draws a family by name: only from the system's own font folder. Faces in
/// `/Library/Fonts`, `~/Library/Fonts` and the downloadable assets under `/System/Library/AssetsV2`
/// are user-installed to WebKit, which refuses them to web content.
#[cfg(target_os = "macos")]
pub fn reach_of(path: &Path) -> Reach {
  if path.starts_with("/System/Library/Fonts") {
    Reach::ByName
  } else {
    Reach::FromFile
  }
}

/// WebKitGTK draws every fontconfig family by name.
#[cfg(not(target_os = "macos"))]
pub fn reach_of(_path: &Path) -> Reach {
  Reach::ByName
}

pub fn face_file(face: &fontdb::FaceInfo) -> Option<FaceFile> {
  match &face.source {
    fontdb::Source::File(path) | fontdb::Source::SharedFile(path, _) => Some(FaceFile { path: path.clone(), index: face.index }),
    fontdb::Source::Binary(_) => None,
  }
}

/// How far a face is from the upright regular the sheet sets: style first, then weight, then width.
fn distance_from_regular(face: &fontdb::FaceInfo) -> (bool, u16, u16) {
  (face.style != fontdb::Style::Normal, face.weight.0.abs_diff(400), face.stretch.to_number().abs_diff(5))
}

fn name_in<'a>(face: &'a fontdb::FaceInfo, language: &str) -> Option<&'a str> {
  face.families.iter().find(|(_, l)| l.primary_language() == language).map(|(n, _)| n.as_str())
}

fn covers_the_sheet(db: &fontdb::Database, id: fontdb::ID) -> bool {
  db.with_face_data(id, |data, index| {
    ttf_parser::Face::parse(data, index).is_ok_and(|face| COVERAGE.iter().any(|&c| face.glyph_index(c).is_some()))
  })
  .unwrap_or(false)
}

struct Candidate {
  label: String,
  reach: Reach,
  rank: (bool, u16, u16),
  face: fontdb::ID,
  file: FaceFile,
}

/// One row per family, sorted by the name CSS is given: the English family name, which WebKit
/// resolves, where the localised names mostly are not. A family with any face WebKit draws by name
/// is drawn by name; otherwise it is served from its face closest to the upright regular. A face
/// whose name starts with a dot is one of the system's private faces (for example `.SF NS`, shown
/// in Japanese as システムフォント), and is never offered under any of its names.
pub fn families(db: &fontdb::Database) -> Vec<Family> {
  let mut best: BTreeMap<String, Candidate> = BTreeMap::new();
  for face in db.faces() {
    let Some(file) = face_file(face) else { continue };
    let Some(family) = name_in(face, "English").or_else(|| face.families.first().map(|(n, _)| n.as_str())) else { continue };
    if family.is_empty() || face.families.iter().any(|(n, _)| n.starts_with('.')) {
      continue;
    }
    let reach = reach_of(&file.path);
    let rank = distance_from_regular(face);
    let better = match best.get(family) {
      None => true,
      Some(held) => (reach == Reach::ByName && held.reach == Reach::FromFile) || (reach == held.reach && rank < held.rank),
    };
    if better {
      let label = name_in(face, "Japanese").unwrap_or(family).to_owned();
      best.insert(family.to_owned(), Candidate { label, reach, rank, face: face.id, file });
    }
  }
  best
    .into_iter()
    .filter(|(_, c)| covers_the_sheet(db, c.face))
    .map(|(family, c)| Family { family, label: c.label, file: c.file, reach: c.reach })
    .collect()
}

fn link_refused(e: rustix::io::Errno) -> FontError {
  if e == rustix::io::Errno::LOOP {
    FontError::BecameLink
  } else {
    FontError::Io(e.into())
  }
}

fn open_listed(path: &Path) -> Result<(File, u64), FontError> {
  use rustix::fs::{Mode, OFlags};
  let fd = rustix::fs::open(path, OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC, Mode::empty()).map_err(link_refused)?;
  let file = File::from(fd);
  let meta = file.metadata()?;
  if !meta.is_file() {
    return Err(FontError::NotAFile);
  }
  Ok((file, meta.len()))
}

fn read_at(file: &File, offset: u64, len: u64, limit: u64) -> Result<Vec<u8>, FontError> {
  if len > limit {
    return Err(FontError::TooLarge(len));
  }
  let size = usize::try_from(len).map_err(|_| FontError::TooLarge(len))?;
  let mut buf = vec![0; size];
  file.read_exact_at(&mut buf, offset).map_err(|e| match e.kind() {
    std::io::ErrorKind::UnexpectedEof => FontError::Malformed("a table runs past the end of the file"),
    _ => FontError::Io(e),
  })?;
  Ok(buf)
}

fn be_u16(b: &[u8], at: usize) -> Result<u16, FontError> {
  b.get(at..at + 2).and_then(|s| s.try_into().ok()).map(u16::from_be_bytes).ok_or(FontError::Malformed("short header"))
}

fn be_u32(b: &[u8], at: usize) -> Result<u32, FontError> {
  b.get(at..at + 4).and_then(|s| s.try_into().ok()).map(u32::from_be_bytes).ok_or(FontError::Malformed("short header"))
}

const COLLECTION_TAG: &[u8; 4] = b"ttcf";
const COLLECTION_HEADER: u64 = 12;
const SFNT_HEADER: usize = 12;
const TABLE_RECORD: usize = 16;

/// Copies face `index` of a collection out as a standalone font: its table directory with offsets
/// rewritten, then each table at a four-byte boundary. Only the tables that face lists are read.
fn extract_from_collection(file: &File, index: u32, limit: u64) -> Result<Vec<u8>, FontError> {
  let count = be_u32(&read_at(file, 8, 4, limit)?, 0)?;
  if index >= count {
    return Err(FontError::Malformed("the face index is past the collection's face count"));
  }
  let directory_at = u64::from(be_u32(&read_at(file, COLLECTION_HEADER + 4 * u64::from(index), 4, limit)?, 0)?);
  let head = read_at(file, directory_at, SFNT_HEADER as u64, limit)?;
  let tables = usize::from(be_u16(&head, 4)?);
  let directory_len = SFNT_HEADER + tables * TABLE_RECORD;
  let records = read_at(file, directory_at + SFNT_HEADER as u64, (tables * TABLE_RECORD) as u64, limit)?;

  let mut out = Vec::with_capacity(directory_len);
  out.extend_from_slice(&head);
  let mut placed = directory_len as u64;
  let mut bodies = Vec::with_capacity(tables);
  for record in records.chunks_exact(TABLE_RECORD) {
    let (offset, length) = (u64::from(be_u32(record, 8)?), u64::from(be_u32(record, 12)?));
    let padded = length.next_multiple_of(4);
    if placed + padded > limit {
      return Err(FontError::TooLarge(placed + padded));
    }
    out.extend_from_slice(&record[..8]);
    out.extend_from_slice(&u32::try_from(placed).map_err(|_| FontError::TooLarge(placed))?.to_be_bytes());
    out.extend_from_slice(&record[12..]);
    bodies.push((offset, length));
    placed += padded;
  }
  for (offset, length) in bodies {
    out.extend(read_at(file, offset, length, limit)?);
    out.resize(out.len().next_multiple_of(4), 0);
  }
  Ok(out)
}

/// The bytes of one face, read without following a link at the file's last component. A face in a
/// collection is cut out of it, because `FontFace` draws only a collection's first face.
pub fn read_face(face: &FaceFile, limit: u64) -> Result<Vec<u8>, FontError> {
  let (file, len) = open_listed(&face.path)?;
  if len >= 4 && read_at(&file, 0, 4, limit)?.as_slice() == COLLECTION_TAG {
    extract_from_collection(&file, face.index, limit)
  } else {
    read_at(&file, 0, len, limit)
  }
}

fn join_failed(e: impl std::fmt::Display) -> FontError {
  FontError::Scan(e.to_string())
}

#[tauri::command]
pub async fn list_fonts(app: AppHandle) -> Result<Vec<FontEntry>, FontError> {
  tauri::async_runtime::spawn_blocking(move || app.state::<FontTable>().catalog().entries().to_vec())
    .await
    .map_err(join_failed)
}

#[tauri::command]
pub async fn read_font_face(app: AppHandle, id: FaceId) -> Result<Response, FontError> {
  let bytes = tauri::async_runtime::spawn_blocking(move || {
    let table = app.state::<FontTable>();
    read_face(table.catalog().file(id)?, MAX_FACE_BYTES)
  })
  .await
  .map_err(join_failed)??;
  Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::fs;

  fn catalog_with(path: &Path) -> (Catalog, FaceId) {
    let family = |name: &str, path: &Path, reach| Family { family: name.to_owned(), label: name.to_owned(), file: FaceFile { path: path.to_path_buf(), index: 0 }, reach };
    let catalog = Catalog::from_families([
      family("Hiragino Mincho ProN", Path::new("/System/Library/Fonts/x.ttc"), Reach::ByName),
      family("Mine", path, Reach::FromFile),
    ]);
    let Some(FontEntry::FromFile { id, .. }) = catalog.entries().get(1).cloned() else { panic!("the second family is served from its file") };
    (catalog, id)
  }

  fn u32_of(n: usize) -> [u8; 4] {
    u32::try_from(n).expect("small").to_be_bytes()
  }

  type Face<'a> = &'a [(&'a [u8; 4], &'a [u8])];

  /// A collection whose faces' directories all come before every table.
  fn collection(faces: &[Face<'_>]) -> Vec<u8> {
    let header_len = 12 + 4 * faces.len();
    let directory_len = |f: Face<'_>| SFNT_HEADER + f.len() * TABLE_RECORD;
    let mut table_at = header_len + faces.iter().map(|f| directory_len(f)).sum::<usize>();
    let mut out = b"ttcf\x00\x01\x00\x00".to_vec();
    out.extend_from_slice(&u32_of(faces.len()));
    let mut directory_at = header_len;
    for face in faces {
      out.extend_from_slice(&u32_of(directory_at));
      directory_at += directory_len(face);
    }
    let mut bodies = Vec::new();
    for face in faces {
      out.extend_from_slice(&[0, 1, 0, 0]);
      out.extend_from_slice(&u16::try_from(face.len()).expect("few").to_be_bytes());
      out.extend_from_slice(&[0; 6]);
      for (tag, body) in face.iter() {
        out.extend_from_slice(*tag);
        out.extend_from_slice(&[0; 4]);
        out.extend_from_slice(&u32_of(table_at));
        out.extend_from_slice(&u32_of(body.len()));
        bodies.extend_from_slice(body);
        table_at += body.len();
      }
    }
    out.extend(bodies);
    out
  }

  #[test]
  fn an_id_the_list_never_gave_is_refused() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (catalog, id) = catalog_with(&dir.path().join("mine.otf"));
    assert!(catalog.file(id).is_ok());
    assert!(matches!(catalog.file(FaceId(id.0 + 1)), Err(FontError::UnknownId)));
  }

  #[test]
  fn a_family_drawn_by_name_has_no_id_to_ask_for() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (catalog, _) = catalog_with(&dir.path().join("mine.otf"));
    assert_eq!(catalog.entries()[0], FontEntry::ByName { family: "Hiragino Mincho ProN".to_owned(), label: "Hiragino Mincho ProN".to_owned() });
    assert_eq!(catalog.files.len(), 1);
  }

  #[test]
  fn a_face_over_the_limit_is_refused() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("big.otf");
    fs::write(&path, vec![0_u8; 4096]).expect("seed");
    let face = FaceFile { path, index: 0 };
    assert!(matches!(read_face(&face, 1024), Err(FontError::TooLarge(4096))));
    assert_eq!(read_face(&face, 4096).expect("fits").len(), 4096);
  }

  #[test]
  fn a_font_file_that_became_a_link_is_refused() {
    let dir = tempfile::tempdir().expect("temp dir");
    let listed = dir.path().join("listed.otf");
    let elsewhere = dir.path().join("secret.txt");
    fs::write(&listed, b"OTTO").expect("seed");
    fs::write(&elsewhere, b"not a font").expect("seed");
    let (catalog, id) = catalog_with(&listed);
    fs::remove_file(&listed).expect("remove");
    std::os::unix::fs::symlink(&elsewhere, &listed).expect("link");
    assert!(matches!(read_face(catalog.file(id).expect("listed"), MAX_FACE_BYTES), Err(FontError::BecameLink)));
  }

  #[test]
  fn a_directory_in_place_of_the_font_is_refused() {
    let dir = tempfile::tempdir().expect("temp dir");
    let face = FaceFile { path: dir.path().to_path_buf(), index: 0 };
    assert!(matches!(read_face(&face, MAX_FACE_BYTES), Err(FontError::NotAFile)));
  }

  #[test]
  fn a_collection_face_is_cut_out_as_a_standalone_font() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("pair.ttc");
    fs::write(&path, collection(&[&[(b"cmap", b"AAAA"), (b"name", b"first")], &[(b"cmap", b"BB"), (b"name", b"second!")]])).expect("seed");
    let second = read_face(&FaceFile { path: path.clone(), index: 1 }, MAX_FACE_BYTES).expect("second face");
    assert_eq!(&second[..4], &[0, 1, 0, 0]);
    assert_eq!(be_u16(&second, 4).expect("count"), 2);
    let table = |t: usize| -> (Vec<u8>, Vec<u8>) {
      let r = SFNT_HEADER + t * TABLE_RECORD;
      let at = be_u32(&second, r + 8).expect("offset") as usize;
      let len = be_u32(&second, r + 12).expect("length") as usize;
      assert_eq!(at % 4, 0);
      (second[r..r + 4].to_vec(), second[at..at + len].to_vec())
    };
    assert_eq!(table(0), (b"cmap".to_vec(), b"BB".to_vec()));
    assert_eq!(table(1), (b"name".to_vec(), b"second!".to_vec()));
    assert!(matches!(read_face(&FaceFile { path, index: 2 }, MAX_FACE_BYTES), Err(FontError::Malformed(_))));
  }

  #[test]
  fn a_collection_whose_tables_exceed_the_limit_is_refused() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("big.ttc");
    let body = vec![7_u8; 2048];
    fs::write(&path, collection(&[&[(b"glyf", &body)]])).expect("seed");
    assert!(matches!(read_face(&FaceFile { path, index: 0 }, 1024), Err(FontError::TooLarge(_))));
  }

  #[cfg(target_os = "macos")]
  #[test]
  fn only_the_systems_own_font_folder_is_drawn_by_name() {
    assert_eq!(reach_of(Path::new("/System/Library/Fonts/ヒラギノ明朝 ProN.ttc")), Reach::ByName);
    assert_eq!(reach_of(Path::new("/System/Library/AssetsV2/com_apple_MobileAsset_Font8/a.asset/AssetData/YuMincho.ttc")), Reach::FromFile);
    assert_eq!(reach_of(Path::new("/Users/someone/Library/Fonts/A.otf")), Reach::FromFile);
    assert_eq!(reach_of(Path::new("/Library/Fonts/Arial Unicode.ttf")), Reach::FromFile);
  }
}
