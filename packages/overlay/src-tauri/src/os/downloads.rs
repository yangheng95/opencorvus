use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

fn percent_decode_utf8(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return Err("malformed percent-encoded filename header".to_string());
            }
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3])
                .map_err(|_| "malformed percent-encoded filename header".to_string())?;
            let value = u8::from_str_radix(hex, 16)
                .map_err(|_| "malformed percent-encoded filename header".to_string())?;
            out.push(value);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "filename header is not valid UTF-8".to_string())
}

fn is_windows_reserved_device_name(filename: &str) -> bool {
    let stem = filename.split('.').next().unwrap_or("").trim();
    let upper = stem.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || upper
            .strip_prefix("COM")
            .or_else(|| upper.strip_prefix("LPT"))
            .is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
}

#[test]
fn device_aliases_keep_their_extensions_with_a_safe_prefix() {
    for name in ["COM¹.txt", "LPT².txt", "COM³.txt", "lpt¹.pdf", "com9"] {
        assert_eq!(sanitize_download_filename(name), format!("_{name}"));
    }
    assert_eq!(sanitize_download_filename("COM10.txt"), "COM10.txt");
}

pub(crate) fn sanitize_download_filename(raw: &str) -> String {
    let basename = raw.trim().rsplit(['/', '\\']).next().unwrap_or("").trim();
    let cleaned: String = basename
        .chars()
        .filter(|ch| {
            !ch.is_control() && !matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        "download".to_string()
    } else if is_windows_reserved_device_name(trimmed) {
        format!("_{trimmed}")
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn handle_download<R: Runtime>(
    webview: tauri::Webview<R>,
    event: tauri::webview::DownloadEvent<'_>,
) -> bool {
    use std::sync::{LazyLock, Mutex};
    use tauri::webview::DownloadEvent;
    static ACTIVE: LazyLock<Mutex<Downloads>> = LazyLock::new(Default::default);
    let active = || ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    match event {
        DownloadEvent::Requested {
            url, destination, ..
        } => {
            let suggested = destination
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("download");
            let downloads = match webview.app_handle().path().download_dir() {
                Ok(path) => path,
                Err(error) => {
                    eprintln!("overlay: [download_directory_unavailable] {error}");
                    return false;
                }
            };
            if let Err(error) = fs::create_dir_all(&downloads) {
                eprintln!("overlay: [download_directory_failed] {error}");
                return false;
            }
            match active().reserve(url.as_str(), &downloads, suggested) {
                Ok(path) => *destination = path,
                Err(error) => {
                    eprintln!("overlay: [download_reservation_failed] {error}");
                    return false;
                }
            }
        }
        DownloadEvent::Finished { url, path, .. } => active().finish(url.as_str(), path.as_deref()),
        _ => {}
    }
    true
}

#[derive(Default)]
struct Downloads {
    // Some platforms supply only a URL at completion. Keep all ambiguous
    // paths until the last concurrent transfer of that URL settles.
    active: std::collections::HashMap<String, (usize, Vec<PathBuf>)>,
}

impl Downloads {
    fn reserve(&mut self, url: &str, dir: &Path, filename: &str) -> Result<PathBuf, String> {
        self.reserve_from(url, dir, filename, 0)
    }

    // WebView takes a path, not an open file. Coordinate pending transfers
    // within this process and skip all existing entries (even dangling links).
    // Another process can still claim the path before the WebView opens it.
    // Direct saves publish the complete file with persist_noclobber.
    fn reserve_from(
        &mut self,
        url: &str,
        dir: &Path,
        filename: &str,
        start: u32,
    ) -> Result<PathBuf, String> {
        let safe = sanitize_download_filename(filename);
        let name = Path::new(&safe);
        let stem = name
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("download");
        let ext = name
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| format!(".{s}"))
            .unwrap_or_default();
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        for index in start..=u32::MAX {
            let path = match index {
                0 => dir.join(&safe),
                1..=9999 => dir.join(format!("{stem} ({index}){ext}")),
                _ => dir.join(format!("{stem}-{stamp}-{index}{ext}")),
            };
            if self
                .active
                .values()
                .any(|(_, paths)| paths.iter().any(|p| same_destination(p, &path)))
            {
                continue;
            }
            match fs::symlink_metadata(&path) {
                Ok(_) => continue,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.to_string()),
            }
            let (count, paths) = self.active.entry(url.to_owned()).or_default();
            *count += 1;
            paths.push(path.clone());
            return Ok(path);
        }
        Err("Download destination exhausted".into())
    }

    fn finish(&mut self, url: &str, path: Option<&Path>) {
        if let Some((count, paths)) = self.active.get_mut(url) {
            *count -= 1;
            if *count == 0 {
                self.active.remove(url);
            } else if let Some(path) = path {
                paths.retain(|p| !same_destination(p, path));
            }
        }
    }
}

fn same_destination(left: &Path, right: &Path) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        left.to_string_lossy().to_lowercase() == right.to_string_lossy().to_lowercase()
    } else {
        left == right
    }
}
pub(crate) async fn save_file<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("file.save requires a raw binary IPC payload".to_string());
        }
    };
    let raw_name = request
        .headers()
        .get("x-opencorvus-filename")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("download");
    let decoded_name = percent_decode_utf8(raw_name)?;
    let filename = sanitize_download_filename(&decoded_name);
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_file_name(&filename);
        if let Ok(downloads) = app.path().download_dir() {
            if downloads.is_dir() {
                dialog = dialog.set_directory(downloads);
            }
        }
        dialog.blocking_save_file()
    })
    .await
    .map_err(|err| format!("save file dialog task failed: {err}"))?;
    let Some(file_path) = picked else {
        return Ok(false);
    };
    let dest = file_path
        .into_path()
        .map_err(|_| "selected save destination is not a filesystem path".to_string())?;
    tauri::async_runtime::spawn_blocking(move || save_new_file(&dest, &bytes))
        .await
        .map_err(|err| format!("save file write task failed: {err}"))?
        .map_err(|err| format!("failed to write file: {err}"))?;
    Ok(true)
}

fn save_new_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    publish_new_file(path, |file| file.write_all(bytes))
}

fn publish_new_file(
    path: &Path,
    write: impl FnOnce(&mut fs::File) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let directory = path
        .parent()
        .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    let mut staged = tempfile::NamedTempFile::new_in(directory)?;
    write(staged.as_file_mut())?;
    staged.as_file().sync_all()?;
    // Keep ownership of the temporary name until publication. Dropping the
    // file (including the PersistError's file) removes it on every error.
    staged.persist_noclobber(path).map_err(|err| err.error)?;
    Ok(())
}

#[cfg(test)]
mod tests;
