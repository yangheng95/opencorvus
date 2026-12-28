mod editor;
pub(crate) use editor::{open_project_editor, ProjectEditor};

use std::path::Path;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

pub(crate) fn clipboard_read_text<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    app.clipboard()
        .read_text()
        .map_err(|error| format!("cannot read system clipboard text: {error}"))
}

pub(crate) fn clipboard_write_text<R: Runtime>(
    app: AppHandle<R>,
    text: String,
) -> Result<(), String> {
    app.clipboard()
        .write_text(text)
        .map_err(|error| format!("cannot write system clipboard text: {error}"))
}

fn expand_home_path(raw: &str, home: Option<&Path>) -> Result<String, String> {
    let Some(home) = home else {
        return Ok(raw.to_owned());
    };
    let mut resolved = home.to_path_buf();
    if raw != "~" {
        let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) else {
            return Ok(raw.to_owned());
        };
        resolved.extend(
            rest.split(['/', '\\'])
                .filter(|segment| !segment.is_empty()),
        );
    }
    resolved
        .into_os_string()
        .into_string()
        .map_err(|_| "[unsupported_path_encoding] expanded path is not valid UTF-8".to_string())
}

mod downloads;
pub(crate) use downloads::{handle_download, save_file};

pub(crate) fn open_path<R: Runtime>(app: AppHandle<R>, path: String) -> Result<bool, String> {
    if path.trim_matches(crate::paths::path_space).is_empty() {
        return Ok(false);
    }
    let home = app.path().home_dir().ok();
    let resolved = expand_home_path(&path, home.as_deref())?;

    app.opener()
        .open_path(resolved, None::<&str>)
        .map(|_| true)
        .map_err(|err| err.to_string())
}

pub(crate) fn validate_external_open_url(raw: &str) -> Result<tauri::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("An external URL is required".to_string());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "Not a valid URL".to_string())?;
    use crate::contracts::{validate_http_destination, HttpDestinationError};
    validate_http_destination(&parsed).map_err(|error| match error {
        HttpDestinationError::Protocol => format!(
            "Only http(s) URLs can be opened externally; got {}",
            parsed.scheme()
        ),
        HttpDestinationError::Credentials => {
            "URLs with embedded credentials cannot be opened externally".to_string()
        }
        HttpDestinationError::ZeroPort => "External URL port must be positive".to_string(),
    })?;
    Ok(parsed)
}

pub(crate) fn open_url<R: Runtime>(app: AppHandle<R>, url: String) -> Result<bool, String> {
    let validated = validate_external_open_url(&url)?;
    app.opener()
        .open_url(validated.as_str(), None::<&str>)
        .map(|_| true)
        .map_err(|err| err.to_string())
}

fn picker_start(start: Option<String>) -> Option<String> {
    start.filter(|path| !path.trim_matches(crate::paths::path_space).is_empty())
}

pub(crate) async fn pick_dir<R: Runtime>(
    app: AppHandle<R>,
    start: Option<String>,
) -> Result<Option<String>, String> {
    let dialog = if let Some(dir) = picker_start(start) {
        app.dialog().file().set_directory(dir)
    } else {
        app.dialog().file()
    };

    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .map_err(|error| format!("[folder_dialog_failed] {error}"))?;
    picked
        .map(|item| {
            let path = item
                .into_path()
                .map_err(|_| "picked directory is not a filesystem path".to_string())?;
            picked_directory_text(&path)
        })
        .transpose()
}

fn picked_directory_text(path: &Path) -> Result<String, String> {
    path.to_str().map(str::to_owned).ok_or_else(|| {
        "[unsupported_directory_encoding] picked directory has a non-UTF-8 path".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::downloads::sanitize_download_filename;
    use super::*;

    #[test]
    fn picker_preserves_the_exact_nonblank_directory() {
        let path = "repo\u{a0}";
        assert_eq!(picker_start(Some(path.into())).as_deref(), Some(path));
        assert_eq!(picker_start(Some("  \t".into())), None);
    }

    #[test]
    fn directory_selection_preserves_unicode_and_reports_unsupported_encoding() {
        let root = tempfile::tempdir().unwrap();
        for name in ["项目𠮷", "项目𠮷\u{a0}"] {
            std::fs::write(root.path().join(name), name).unwrap();
        }
        for name in ["项目𠮷", "项目𠮷\u{a0}"] {
            let path = expand_home_path(&format!("~/{name}"), Some(root.path())).unwrap();
            assert_eq!(
                std::fs::read_to_string(expand_home_path(&path, None).unwrap()).unwrap(),
                name
            );
        }
        let path = "项目/𠮷";
        assert_eq!(picked_directory_text(Path::new(path)), Ok(path.into()));
        #[cfg(windows)]
        let invalid = {
            use std::os::windows::ffi::OsStringExt;
            std::ffi::OsString::from_wide(&[0xd800])
        };
        #[cfg(unix)]
        let invalid = {
            use std::os::unix::ffi::OsStringExt;
            std::ffi::OsString::from_vec(vec![0xff])
        };
        assert_eq!(
            expand_home_path("~/child", Some(Path::new(&invalid))),
            Err("[unsupported_path_encoding] expanded path is not valid UTF-8".into())
        );
        assert_eq!(
            picked_directory_text(Path::new(&invalid)),
            Err("[unsupported_directory_encoding] picked directory has a non-UTF-8 path".into())
        );
    }

    #[test]
    fn download_names_normalize_windows_aliases_before_device_checks() {
        assert_eq!(sanitize_download_filename("report ."), "report");
        assert_eq!(sanitize_download_filename("CON . ."), "_CON");
    }

    #[test]
    fn validate_external_open_url_enforces_http_https_without_credentials() {
        assert_eq!(
            validate_external_open_url("  https://opencorvus.ai/docs?x=1#top  ")
                .unwrap()
                .as_str(),
            "https://opencorvus.ai/docs?x=1#top"
        );
        assert_eq!(
            validate_external_open_url("http://127.0.0.1:7878/ui/")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:7878/ui/"
        );
        for (blocked, expected) in [
            ("http://[::1]:0/", "External URL port must be positive"),
            ("", "An external URL is required"),
            ("   ", "An external URL is required"),
            ("https://user:secret@[broken", "Not a valid URL"),
            (
                "https://user:secret@example.com/",
                "URLs with embedded credentials cannot be opened externally",
            ),
            (
                "https://user@example.com/",
                "URLs with embedded credentials cannot be opened externally",
            ),
        ] {
            assert_eq!(validate_external_open_url(blocked).unwrap_err(), expected);
        }
        for (blocked, scheme) in [
            ("file:///C:/Windows/System32/calc.exe", "file"),
            ("file:///etc/passwd", "file"),
            ("javascript:alert(1)", "javascript"),
            ("ms-msdt:/id%20PCWDiagnostic", "ms-msdt"),
            ("search-ms:query=passwords", "search-ms"),
            ("smb://evil.example/share", "smb"),
        ] {
            assert_eq!(
                validate_external_open_url(blocked).unwrap_err(),
                format!("Only http(s) URLs can be opened externally; got {scheme}")
            );
        }
    }

    #[test]
    fn expand_home_path_handles_tilde_prefixes() {
        let home = Path::new("/Users/tester");
        let expected_report = home.join("Desktop").join("report.pdf");
        assert_eq!(expand_home_path("~", Some(home)).unwrap(), "/Users/tester");
        assert_eq!(expand_home_path("~/", Some(home)).unwrap(), "/Users/tester");
        assert_eq!(
            expand_home_path("~/Desktop/report.pdf", Some(home)).unwrap(),
            expected_report.to_str().unwrap()
        );
        assert_eq!(
            expand_home_path("~\\Desktop\\report.pdf", Some(home)).unwrap(),
            expected_report.to_str().unwrap()
        );
        assert_eq!(
            expand_home_path("~//Desktop/report.pdf", Some(home)).unwrap(),
            expected_report.to_str().unwrap()
        );
        assert_eq!(
            expand_home_path("/tmp/report.pdf", Some(home)).unwrap(),
            "/tmp/report.pdf"
        );
    }
}
