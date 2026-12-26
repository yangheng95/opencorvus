use std::path::{Path, PathBuf};
use tauri::{AppHandle, Runtime};

pub(crate) fn ensure_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub(crate) fn harden_private_file(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OverlayRuntimePaths {
    pub(crate) root: PathBuf,
    pub(crate) config_dir: PathBuf,
    pub(crate) data_dir: PathBuf,
    pub(crate) log_dir: PathBuf,
    pub(crate) embedded_dir: PathBuf,
    pub(crate) webview_dir: PathBuf,
}

impl OverlayRuntimePaths {
    pub(crate) fn preview_webview_dir(&self) -> PathBuf {
        self.webview_dir.join("preview")
    }

    fn from_root(root: PathBuf) -> Result<Self, String> {
        if root.as_os_str().is_empty() || root.to_str().is_some_and(|value| value.trim().is_empty())
        {
            return Err("OPENCORVUS_HOME must not be blank".to_string());
        }
        if !root.is_absolute() {
            return Err(format!(
                "OPENCORVUS_HOME must be an absolute path: {}",
                root.to_string_lossy()
            ));
        }
        let config_dir = root.join("config");
        let data_dir = root.join("data");
        let log_dir = root.join("log");
        let overlay_dir = root.join("overlay");
        let embedded_dir = overlay_dir.join("embedded");
        let webview_dir = overlay_dir.join("webview");
        Ok(Self {
            root,
            config_dir,
            data_dir,
            log_dir,
            embedded_dir,
            webview_dir,
        })
    }
}

fn default_overlay_runtime_root() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let base = std::env::var_os("LOCALAPPDATA")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("USERPROFILE")
                    .filter(|value| !value.is_empty())
                    .map(|home| PathBuf::from(home).join("AppData").join("Local"))
            })
            .ok_or_else(|| "OpenCorvus cannot resolve LOCALAPPDATA or USERPROFILE".to_string())?;
        return Ok(base.join("opencorvus"));
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| "OpenCorvus cannot resolve HOME".to_string())?;
        return Ok(home
            .join("Library")
            .join("Application Support")
            .join("opencorvus"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(data) = std::env::var_os("XDG_DATA_HOME").filter(|value| !value.is_empty()) {
            return Ok(PathBuf::from(data).join("opencorvus"));
        }
        let home = std::env::var_os("HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| "OpenCorvus cannot resolve XDG_DATA_HOME or HOME".to_string())?;
        return Ok(home.join(".local").join("share").join("opencorvus"));
    }
    #[allow(unreachable_code)]
    Err("OpenCorvus cannot resolve a runtime root on this platform".to_string())
}

pub(crate) fn overlay_runtime_paths<R: Runtime>(
    _app: &AppHandle<R>,
) -> Result<OverlayRuntimePaths, String> {
    if let Some(root) = std::env::var_os("OPENCORVUS_HOME") {
        return OverlayRuntimePaths::from_root(PathBuf::from(root));
    }
    OverlayRuntimePaths::from_root(default_overlay_runtime_root()?)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn overlay_runtime_paths_resolve_one_complete_root_layout() {
        let root = unique_sidecar_test_dir("runtime-root");
        let paths =
            OverlayRuntimePaths::from_root(root.clone()).expect("runtime root should resolve");

        assert_eq!(paths.root, root);
        assert_eq!(paths.config_dir, root.join("config"));
        assert_eq!(paths.data_dir, root.join("data"));
        assert_eq!(paths.log_dir, root.join("log"));
        assert_eq!(paths.embedded_dir, root.join("overlay").join("embedded"));
        assert_eq!(paths.webview_dir, root.join("overlay").join("webview"));
        assert_eq!(
            paths.preview_webview_dir(),
            root.join("overlay").join("webview").join("preview")
        );
    }

    #[test]
    fn overlay_runtime_paths_return_typed_invalid_root_errors() {
        let error = OverlayRuntimePaths::from_root(PathBuf::new())
            .expect_err("empty OPENCORVUS_HOME must be rejected");
        let blank = OverlayRuntimePaths::from_root(PathBuf::from("   "))
            .expect_err("blank OPENCORVUS_HOME must be rejected");
        let relative = OverlayRuntimePaths::from_root(PathBuf::from("relative-home"))
            .expect_err("relative OPENCORVUS_HOME must be rejected");

        assert_eq!(error, "OPENCORVUS_HOME must not be blank");
        assert_eq!(blank, "OPENCORVUS_HOME must not be blank");
        assert!(relative.contains("OPENCORVUS_HOME must be an absolute path"));
    }

    #[test]
    fn private_storage_helpers_create_directory_and_harden_file() {
        let dir = unique_sidecar_test_dir("private-storage");
        ensure_private_dir(&dir).expect("private runtime dir should be created");
        let file = dir.join("secret.json");
        std::fs::write(&file, b"{}").expect("test file should be written");
        harden_private_file(&file).expect("private runtime file should be hardened");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    pub(crate) fn unique_sidecar_test_dir(name: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("system clock should be after unix epoch")
            .as_nanos();
        let runtime_root = std::env::var_os("OPENCORVUS_HOME")
            .map(PathBuf::from)
            .map(OverlayRuntimePaths::from_root)
            .unwrap_or_else(|| {
                default_overlay_runtime_root().and_then(OverlayRuntimePaths::from_root)
            })
            .expect("canonical OpenCorvus test root should resolve")
            .root;
        runtime_root
            .join("tmp")
            .join("tests")
            .join("rust")
            .join(std::process::id().to_string())
            .join(format!("{name}-{stamp}"))
    }
}
