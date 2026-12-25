#[cfg(windows)]
use crate::platform::CREATE_NO_WINDOW;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};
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

fn expand_home_path(raw: &str, home: Option<&Path>) -> String {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home
            .map(|dir| dir.to_string_lossy().to_string())
            .unwrap_or_else(|| trimmed.to_string());
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(dir) = home {
            let mut resolved = dir.to_path_buf();
            for segment in rest
                .split(['/', '\\'])
                .filter(|segment| !segment.is_empty())
            {
                resolved.push(segment);
            }
            return resolved.to_string_lossy().to_string();
        }
    }
    trimmed.to_string()
}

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
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub(crate) fn sanitize_download_filename(raw: &str) -> String {
    let basename = raw.trim().rsplit(['/', '\\']).next().unwrap_or("").trim();
    let cleaned: String = basename
        .chars()
        .filter(|ch| {
            !ch.is_control() && !matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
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
                || path.try_exists().map_err(|e| e.to_string())?
            {
                continue;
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

pub(crate) fn open_path<R: Runtime>(app: AppHandle<R>, path: String) -> Result<bool, String> {
    if path.trim().is_empty() {
        return Ok(false);
    }
    let home = app.path().home_dir().ok();
    let resolved = expand_home_path(&path, home.as_deref());

    app.opener()
        .open_path(resolved, None::<&str>)
        .map(|_| true)
        .map_err(|err| err.to_string())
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
    tauri::async_runtime::spawn_blocking(move || fs::write(&dest, &bytes))
        .await
        .map_err(|err| format!("save file write task failed: {err}"))?
        .map_err(|err| format!("failed to write file: {err}"))?;
    Ok(true)
}

pub(crate) fn validate_external_open_url(raw: &str) -> Result<tauri::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("An external URL is required".to_string());
    }
    let parsed = tauri::Url::parse(trimmed)
        .map_err(|error| format!("Not a valid URL: {trimmed} ({error})"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(format!(
            "Only http(s) URLs can be opened externally; got {}",
            parsed.scheme()
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URLs with embedded credentials cannot be opened externally".to_string());
    }
    Ok(parsed)
}

pub(crate) fn open_url<R: Runtime>(app: AppHandle<R>, url: String) -> Result<bool, String> {
    let validated = validate_external_open_url(&url)?;
    app.opener()
        .open_url(validated.as_str(), None::<&str>)
        .map(|_| true)
        .map_err(|err| err.to_string())
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ProjectEditor {
    Vscode,
    Pycharm,
    Webstorm,
    Intellij,
    Cursor,
}

impl ProjectEditor {
    fn label(self) -> &'static str {
        match self {
            Self::Vscode => "VS Code",
            Self::Pycharm => "PyCharm",
            Self::Webstorm => "WebStorm",
            Self::Intellij => "IntelliJ IDEA",
            Self::Cursor => "Cursor",
        }
    }

    /// Command-line arguments that open `path` with the caret on a cited line.
    ///
    /// The opener plugin can only hand a path to an application, so a citation
    /// that names a line has to drive the editor's own launcher instead. Each
    /// family spells the location differently.
    fn line_arguments(self, path: &str, line: u32, column: Option<u32>) -> Vec<String> {
        match self {
            Self::Vscode | Self::Cursor => {
                let location = match column {
                    Some(column) => format!("{}:{}:{}", path, line, column),
                    None => format!("{}:{}", path, line),
                };
                vec!["--goto".to_string(), location]
            }
            Self::Pycharm | Self::Webstorm | Self::Intellij => {
                let mut arguments = vec!["--line".to_string(), line.to_string()];
                if let Some(column) = column {
                    arguments.push("--column".to_string());
                    arguments.push(column.to_string());
                }
                arguments.push(path.to_string());
                arguments
            }
        }
    }

    fn opener_application(self) -> &'static str {
        #[cfg(windows)]
        {
            match self {
                Self::Vscode => "code.cmd",
                Self::Pycharm => "pycharm64.exe",
                Self::Webstorm => "webstorm64.exe",
                Self::Intellij => "idea64.exe",
                Self::Cursor => "cursor.cmd",
            }
        }
        #[cfg(target_os = "macos")]
        {
            match self {
                Self::Vscode => "Visual Studio Code",
                Self::Pycharm => "PyCharm",
                Self::Webstorm => "WebStorm",
                Self::Intellij => "IntelliJ IDEA",
                Self::Cursor => "Cursor",
            }
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            self.line_program()
        }
    }

    fn line_program(self) -> &'static str {
        #[cfg(windows)]
        {
            self.opener_application()
        }
        #[cfg(unix)]
        {
            match self {
                Self::Vscode => "code",
                Self::Pycharm => "pycharm",
                Self::Webstorm => "webstorm",
                Self::Intellij => "idea",
                Self::Cursor => "cursor",
            }
        }
    }

    fn line_command(self, path: &str, line: u32, column: Option<u32>) -> Command {
        // Direct batch targets receive Rust's batch-file escaping on Windows.
        // An explicit cmd /C wrapper uses a different argument grammar.
        let mut command = Command::new(self.line_program());
        command
            .args(self.line_arguments(path, line, column))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        command
    }
}

fn validate_editor_location(line: Option<u32>, column: Option<u32>) -> Result<(), String> {
    match (line, column) {
        (Some(0), _) | (_, Some(0)) => {
            Err("editor line and column must be positive u32 values".into())
        }
        (None, Some(_)) => Err("editor column requires a line".into()),
        _ => Ok(()),
    }
}

// A line launcher is an external application. Confirm creation to the caller,
// then keep the child on a dedicated reaper for as long as the launcher runs.
fn launch_editor(
    mut command: Command,
) -> Result<std::thread::JoinHandle<std::io::Result<std::process::ExitStatus>>, String> {
    let (send, receive) = std::sync::mpsc::channel();
    let reaper = std::thread::Builder::new()
        .name("editor-launcher".into())
        .spawn(move || {
            let mut child = command.spawn().inspect_err(|error| {
                if send.send(Err(error.to_string())).is_err() {
                    eprintln!("overlay: [editor_spawn_failed] {error}");
                }
            })?;
            let pid = child.id();
            if send.send(Ok(())).is_err() {
                eprintln!("overlay: [editor_launch_reply_failed] pid={pid}");
            }
            let result = child.wait();
            match &result {
                Ok(status) if !status.success() => {
                    eprintln!("overlay: [editor_launcher_failed] pid={pid} {status}")
                }
                Err(error) => eprintln!("overlay: [editor_wait_failed] pid={pid} {error}"),
                Ok(_) => (),
            }
            result
        })
        .map_err(|error| format!("[editor_reaper_failed] {error}"))?;
    receive
        .recv()
        .map_err(|error| format!("[editor_launch_failed] {error}"))??;
    Ok(reaper)
}

pub(crate) fn open_project_editor<R: Runtime>(
    app: AppHandle<R>,
    editor: ProjectEditor,
    path: String,
    line: Option<u32>,
    column: Option<u32>,
) -> Result<bool, String> {
    validate_editor_location(line, column)?;
    if path.trim().is_empty() {
        return Ok(false);
    }
    let home = app.path().home_dir().ok();
    let path = expand_home_path(&path, home.as_deref());

    if let Some(line) = line {
        let _reaper = launch_editor(editor.line_command(&path, line, column))
            .map_err(|err| format!("{} ({}): {}", editor.label(), editor.line_program(), err))?;
        return Ok(true);
    }

    app.opener()
        .open_path(&path, Some(editor.opener_application()))
        .map(|_| true)
        .map_err(|err| format!("{}: {}", editor.label(), err))
}

pub(crate) async fn pick_dir<R: Runtime>(
    app: AppHandle<R>,
    start: Option<String>,
) -> Result<Option<String>, String> {
    let start_clean = start
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty());
    let dialog = if let Some(ref dir) = start_clean {
        app.dialog().file().set_directory(dir)
    } else {
        app.dialog().file()
    };

    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .map_err(|error| format!("[folder_dialog_failed] {error}"))?;
    let result = match picked {
        Some(item) => Some(
            item.into_path()
                .map_err(|_| "picked directory is not a filesystem path".to_string())?
                .to_string_lossy()
                .to_string(),
        ),
        None => None,
    };

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_launcher_confirms_spawn_and_reaps_the_real_exit() {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.arg("--help").stdout(Stdio::null());
        let reaper = launch_editor(command).unwrap();
        assert_eq!(reaper.join().unwrap().unwrap().code(), Some(0));
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing-editor");
        let expected = Command::new(&missing).spawn().unwrap_err().to_string();
        assert_eq!(launch_editor(Command::new(missing)).unwrap_err(), expected);
    }

    #[test]
    fn project_editors_use_native_opener_application_identifiers() {
        #[cfg(windows)]
        let expected = [
            (ProjectEditor::Vscode, "code.cmd"),
            (ProjectEditor::Pycharm, "pycharm64.exe"),
            (ProjectEditor::Webstorm, "webstorm64.exe"),
            (ProjectEditor::Intellij, "idea64.exe"),
            (ProjectEditor::Cursor, "cursor.cmd"),
        ];
        #[cfg(target_os = "macos")]
        let expected = [
            (ProjectEditor::Vscode, "Visual Studio Code"),
            (ProjectEditor::Pycharm, "PyCharm"),
            (ProjectEditor::Webstorm, "WebStorm"),
            (ProjectEditor::Intellij, "IntelliJ IDEA"),
            (ProjectEditor::Cursor, "Cursor"),
        ];
        #[cfg(all(unix, not(target_os = "macos")))]
        let expected = [
            (ProjectEditor::Vscode, "code"),
            (ProjectEditor::Pycharm, "pycharm"),
            (ProjectEditor::Webstorm, "webstorm"),
            (ProjectEditor::Intellij, "idea"),
            (ProjectEditor::Cursor, "cursor"),
        ];

        for (editor, application) in expected {
            assert_eq!(editor.opener_application(), application);
        }
    }

    #[test]
    fn project_editor_arguments_preserve_literal_paths_and_locations() {
        let path = "C:/repo/ 资料 & reference.md\u{00a0}";
        for editor in [ProjectEditor::Vscode, ProjectEditor::Cursor] {
            assert_eq!(
                editor.line_arguments(path, 3, Some(15)),
                vec!["--goto", &format!("{path}:3:15")]
            );
        }
        for editor in [
            ProjectEditor::Pycharm,
            ProjectEditor::Webstorm,
            ProjectEditor::Intellij,
        ] {
            assert_eq!(
                editor.line_arguments(path, 3, Some(15)),
                vec!["--line", "3", "--column", "15", path]
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn project_editor_missing_launcher_reports_start_error() {
        const SCOPE: &str = "OPENCORVUS_MISSING_EDITOR_TEST_SCOPE";
        if std::env::var(SCOPE).as_deref() == Ok("isolated") {
            let error = match ProjectEditor::Vscode
                .line_command("C:/repo/source.md", 3, Some(15))
                .spawn()
            {
                Err(error) => error,
                Ok(mut child) => {
                    let status = child.wait().expect("join unexpected controlled launcher");
                    panic!("empty launcher directory produced {status}");
                }
            };
            assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
            eprintln!("missing editor launcher: {:?}", error.kind());
            return;
        }
        let root = tempfile::tempdir().expect("empty isolated launcher directory");
        let output = Command::new(std::env::current_exe().expect("current contract checker"))
            .args([
                "--exact",
                "os::tests::project_editor_missing_launcher_reports_start_error",
                "--nocapture",
            ])
            .env(SCOPE, "isolated")
            .env("PATH", root.path())
            .current_dir(root.path())
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .expect("join isolated missing-launcher checker");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[cfg(windows)]
    #[test]
    fn project_editor_launcher_delivers_literal_windows_arguments() {
        let root = tempfile::tempdir().expect("controlled editor directory");
        let source = root.path().join("argument-recorder.rs");
        let program = root.path().join("argument-recorder.exe");
        fs::write(&source, r#"fn main() {
            let output = std::env::var_os("OPENCORVUS_EDITOR_ARGUMENT_RECEIPT").unwrap();
            std::fs::write(output, std::env::args().skip(1).collect::<Vec<_>>().join("\0")).unwrap();
        }"#).expect("write real argv receiver");
        let compiled = Command::new("rustc")
            .arg(&source)
            .arg("-o")
            .arg(&program)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .expect("compile argv receiver");
        assert!(
            compiled.status.success(),
            "{}",
            String::from_utf8_lossy(&compiled.stderr)
        );
        for name in ["code.cmd", "cursor.cmd"] {
            fs::write(
                root.path().join(name),
                "@echo off\r\n\"%~dp0argument-recorder.exe\" %*\r\n",
            )
            .expect("write controlled launcher");
        }
        for name in ["pycharm64.exe", "webstorm64.exe", "idea64.exe"] {
            fs::copy(&program, root.path().join(name)).expect("copy controlled native launcher");
        }
        let search = std::env::join_paths(std::iter::once(root.path().to_path_buf()).chain(
            std::env::split_paths(&std::env::var_os("PATH").expect("toolchain PATH")),
        ))
        .expect("controlled PATH");
        struct RestorePath(Option<std::ffi::OsString>);
        impl Drop for RestorePath {
            fn drop(&mut self) {
                if let Some(value) = &self.0 {
                    std::env::set_var("PATH", value);
                } else {
                    std::env::remove_var("PATH");
                }
            }
        }
        let _restore = RestorePath(std::env::var_os("PATH"));
        // Both parent resolution and the child receive only our editor aliases
        // before the original toolchain PATH. No user's editor can be selected.
        std::env::set_var("PATH", &search);
        for editor in [
            ProjectEditor::Vscode,
            ProjectEditor::Cursor,
            ProjectEditor::Pycharm,
            ProjectEditor::Webstorm,
            ProjectEditor::Intellij,
        ] {
            for (index, path) in [
                "C:/repo/A&B/reference.md",
                "C:/repo/资料.md\u{00a0}",
                "C:/repo/quoted directory/(reference).md",
                "C:/repo/literal%OPENCORVUS_EDITOR_LITERAL%/reference.md",
                "C:/repo/literal!value!/reference.md",
                "C:/repo/literal^value/reference.md",
            ]
            .iter()
            .enumerate()
            {
                let receipt = root
                    .path()
                    .join(format!("{}-receipt-{index}.txt", editor.label()));
                let mut command = editor.line_command(path, 3, Some(15));
                command
                    .current_dir(root.path())
                    .env("PATH", &search)
                    .env("OPENCORVUS_EDITOR_ARGUMENT_RECEIPT", &receipt)
                    .env("OPENCORVUS_EDITOR_LITERAL", "expanded-test-value")
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                let output = command
                    .spawn()
                    .expect("start controlled editor")
                    .wait_with_output()
                    .expect("join controlled editor and output");
                let actual = fs::read_to_string(receipt).expect("read actual argv");
                eprintln!(
                    "editor={} status={:?} argv={:?}",
                    editor.label(),
                    output.status.code(),
                    actual.split('\0').collect::<Vec<_>>()
                );
                assert!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stderr)
                );
                assert_eq!(
                    actual.split('\0').collect::<Vec<_>>(),
                    editor.line_arguments(path, 3, Some(15))
                );
            }
        }
    }

    #[test]
    fn editor_location_validates_both_unsigned_boundaries_and_dependency() {
        assert_eq!(validate_editor_location(Some(1), Some(u32::MAX)), Ok(()));
        assert_eq!(validate_editor_location(Some(u32::MAX), Some(1)), Ok(()));
        assert_eq!(
            validate_editor_location(None, Some(1)),
            Err("editor column requires a line".into())
        );
        for args in [(Some(0), None), (Some(1), Some(0))] {
            assert_eq!(
                validate_editor_location(args.0, args.1),
                Err("editor line and column must be positive u32 values".into())
            );
        }
    }

    #[test]
    fn save_file_filename_sanitization_and_decoding() {
        assert_eq!(
            percent_decode_utf8("Q4%20%E6%8A%A5%E5%91%8A.pdf").unwrap(),
            "Q4 报告.pdf"
        );
        assert_eq!(
            sanitize_download_filename("../dir/Q4 报告.pdf"),
            "Q4 报告.pdf"
        );
        assert_eq!(sanitize_download_filename("a:b*c?.txt"), "abc.txt");
        assert_eq!(sanitize_download_filename(".."), "download");
        assert_eq!(sanitize_download_filename("   "), "download");
        assert_eq!(sanitize_download_filename("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_download_filename("nul"), "_nul");
        assert_eq!(sanitize_download_filename("COM1.log"), "_COM1.log");
        assert_eq!(sanitize_download_filename("LPT9"), "_LPT9");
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
        for blocked in [
            "",
            "   ",
            "file:///C:/Windows/System32/calc.exe",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ms-msdt:/id%20PCWDiagnostic",
            "search-ms:query=passwords",
            "smb://evil.example/share",
            "https://user:secret@example.com/",
            "https://user@example.com/",
        ] {
            assert!(
                validate_external_open_url(blocked).is_err(),
                "expected external open URL to be rejected: {blocked}"
            );
        }
    }

    #[test]
    fn expand_home_path_handles_tilde_prefixes() {
        let home = Path::new("/Users/tester");
        let expected_report = home.join("Desktop").join("report.pdf");
        assert_eq!(expand_home_path("~", Some(home)), "/Users/tester");
        assert_eq!(expand_home_path("~/", Some(home)), "/Users/tester");
        assert_eq!(
            expand_home_path("~/Desktop/report.pdf", Some(home)),
            expected_report.to_string_lossy()
        );
        assert_eq!(
            expand_home_path("~\\Desktop\\report.pdf", Some(home)),
            expected_report.to_string_lossy()
        );
        assert_eq!(
            expand_home_path("~//Desktop/report.pdf", Some(home)),
            expected_report.to_string_lossy()
        );
        assert_eq!(
            expand_home_path("/tmp/report.pdf", Some(home)),
            "/tmp/report.pdf"
        );
    }

    #[test]
    fn timestamp_download_keeps_sanitized_extension_and_pathless_completions_settle() {
        let dir = tempfile::tempdir().unwrap();
        let mut downloads = Downloads::default();
        let path = downloads
            .reserve_from("a", dir.path(), "../export.p?df", 10000)
            .unwrap();
        assert_eq!(path.extension().unwrap(), "pdf");
        downloads.finish("a", None);
        assert_eq!(
            downloads
                .reserve("b", dir.path(), path.file_name().unwrap().to_str().unwrap())
                .unwrap(),
            path
        );
    }

    #[test]
    fn resolve_unique_download_path_avoids_overwriting_existing_files() {
        let dir = tempfile::tempdir().expect("create temp downloads dir");
        let mut downloads = Downloads::default();
        let first = downloads.reserve("a", dir.path(), "report.pdf").unwrap();
        assert_eq!(first, dir.path().join("report.pdf"));
        fs::write(&first, b"one").expect("seed existing file");
        let second = downloads.reserve("a", dir.path(), "report.pdf").unwrap();
        assert_eq!(second, dir.path().join("report (1).pdf"));

        let third = downloads.reserve("a", dir.path(), "report.pdf").unwrap();
        assert_eq!(third, dir.path().join("report (2).pdf"));
        downloads.finish("a", Some(&second));
        assert_eq!(
            downloads.reserve("b", dir.path(), "report.pdf").unwrap(),
            second
        );
    }
}
