use crate::window::show_window;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

const EXPERT_SQUAD_INSTALL_HANDOFF_EVENT: &str = "opencorvus:expert-squad-install";

#[derive(Default)]
pub(crate) struct PendingExpertSquadInstallHandoff(Mutex<Option<String>>);

impl PendingExpertSquadInstallHandoff {
    fn replace(&self, raw: &str) -> Result<Option<String>, String> {
        let Some(receipt) = parse_handoff(raw) else {
            return Ok(None);
        };
        *crate::lock_state(&self.0, "install handoff")? = Some(receipt.clone());
        Ok(Some(receipt))
    }

    pub(crate) fn current(&self) -> Result<Option<String>, String> {
        Ok(crate::lock_state(&self.0, "install handoff")?.clone())
    }

    pub(crate) fn acknowledge(&self, expected: &str) -> Result<bool, String> {
        let mut pending = crate::lock_state(&self.0, "install handoff")?;
        if pending.as_deref() != Some(expected) {
            return Ok(false);
        }
        *pending = None;
        Ok(true)
    }
}

pub(crate) fn unicode_arguments(
    arguments: impl IntoIterator<Item = std::ffi::OsString>,
) -> impl Iterator<Item = String> {
    arguments
        .into_iter()
        .filter_map(|arg| arg.into_string().ok())
}

fn identity_segment(value: &str, version: bool) -> bool {
    let alphanumeric = |byte: u8| {
        byte.is_ascii_digit() || byte.is_ascii_lowercase() || (version && byte.is_ascii_uppercase())
    };
    (1..=128).contains(&value.len())
        && alphanumeric(value.as_bytes()[0])
        && alphanumeric(value.as_bytes()[value.len() - 1])
        && value
            .bytes()
            .all(|byte| alphanumeric(byte) || b"._-".contains(&byte) || (version && byte == b'+'))
}

fn archive_url(value: &str) -> bool {
    let Ok(url) = tauri::Url::parse(value) else {
        return false;
    };
    let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    crate::contracts::validate_http_destination(&url).is_ok()
        && (url.scheme() == "https" || local)
        && url.fragment().is_none()
}

fn parse_handoff(raw: &str) -> Option<String> {
    const MAX_ARCHIVE_BYTES: u64 = 18 * 1024 * 1024;
    if raw.encode_utf16().count() > 4096 {
        return None;
    }
    let url = tauri::Url::parse(raw).ok()?;
    if url.scheme() != "opencorvus"
        || url.host_str() != Some("expert-squad")
        || url.path() != "/install"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.as_str().encode_utf16().count() > 4096
    {
        return None;
    }
    let mut seen = std::collections::HashSet::new();
    for (name, value) in url.query_pairs() {
        let valid = match name.as_ref() {
            "namespace" | "id" => identity_segment(&value, false),
            "version" => identity_segment(&value, true),
            "packageDigest" | "archiveSha256" => {
                value.len() == 64
                    && value
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            }
            "archiveBytes" => {
                value.bytes().all(|byte| byte.is_ascii_digit())
                    && value
                        .parse::<u64>()
                        .is_ok_and(|size| (1..=MAX_ARCHIVE_BYTES).contains(&size))
            }
            "archiveUrl" => archive_url(&value),
            _ => false,
        };
        if !valid || !seen.insert(name) {
            return None;
        }
    }
    (seen.len() == 7).then(|| url.to_string())
}

pub(crate) fn accept_expert_squad_install_handoff<R: Runtime>(app: &AppHandle<R>, raw: &str) {
    let raw = match app.state::<PendingExpertSquadInstallHandoff>().replace(raw) {
        Ok(Some(receipt)) => receipt,
        Ok(None) => return,
        Err(error) => {
            eprintln!("overlay: [install_handoff_failed] {error}");
            return;
        }
    };
    // The pending receipt remains readable until the renderer acknowledges it.
    if let Err(error) = app.emit_to("main", EXPERT_SQUAD_INSTALL_HANDOFF_EVENT, raw) {
        eprintln!("overlay: [install_handoff_emit_failed] {error}");
    }
    if let Some(window) = app.get_webview_window("main") {
        show_window(&window);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn archive_destinations_require_secure_transport_or_loopback() {
        for (url, admitted) in [
            ("https://example.org/archive.zip", true),
            ("http://[::1]:8080/archive.zip", true),
            ("http://localhost:0/archive.zip", false),
            ("https://example.org:0/archive.zip", false),
            ("https://user@example.org/a", false),
            ("http://example.org/a", false),
        ] {
            assert_eq!(super::archive_url(url), admitted, "{url}");
        }
    }

    use super::*;

    fn handoff(id: &str) -> String {
        format!(
            "opencorvus://expert-squad/install?namespace=public&id={id}&version=1.0&packageDigest={}&archiveSha256={}&archiveBytes=123&archiveUrl=https%3A%2F%2Fexample.org%2Farchive.zip",
            "a".repeat(64), "b".repeat(64)
        )
    }

    #[test]
    #[cfg(any(unix, windows))]
    fn cold_start_accepts_a_handoff_after_a_non_unicode_argument() {
        use std::ffi::OsString;
        #[cfg(windows)]
        let invalid = {
            use std::os::windows::ffi::OsStringExt;
            OsString::from_wide(&[0xd800])
        };
        #[cfg(unix)]
        let invalid = {
            use std::os::unix::ffi::OsStringExt;
            OsString::from_vec(vec![0xff])
        };
        let receipt = handoff("valid");
        let accepted: Vec<_> = unicode_arguments([invalid, OsString::from(&receipt)])
            .filter_map(|arg| parse_handoff(&arg))
            .collect();
        assert_eq!(accepted, [receipt]);
    }

    #[test]
    fn handoff_limits_both_input_and_serialized_utf16_length() {
        let base = handoff("size");
        let limit = format!("{base}{}", "a".repeat(4096 - base.len()));
        assert_eq!(parse_handoff(&limit), Some(limit.clone()));
        let pending = PendingExpertSquadInstallHandoff::default();
        pending.replace(&base).unwrap();
        for invalid in [
            format!(" {limit}"),
            format!("{}界", &limit[..4095]),
            base.replace("archiveBytes=123", "archiveBytes=%2B10"),
            base.replace("archiveBytes=123", "archiveBytes=1e3"),
            base.replace("archiveBytes=123", "archiveBytes=%2010%20"),
            base.replace("archiveBytes=123", "archiveBytes=0x10"),
        ] {
            pending.replace(&invalid).unwrap();
            assert_eq!(pending.current(), Ok(Some(base.clone())));
        }
    }

    #[test]
    fn expert_squad_install_handoff_acknowledges_the_exact_current_receipt() {
        let pending = PendingExpertSquadInstallHandoff::default();
        let first = handoff("first");
        let second = handoff("second");
        assert_eq!(pending.replace(&first), Ok(Some(first.clone())));
        for invalid in [
            handoff("INVALID"),
            format!("{second}&id=duplicate"),
            format!("{second}&extra=true"),
            second.replace("archiveBytes=123", "archiveBytes=0"),
            second.replace("https%3A", "http%3A"),
            second.replace("archiveSha256=", "archiveSha256=X"),
            second.replace("version=1.0&", ""),
        ] {
            pending.replace(&invalid).unwrap();
            assert_eq!(pending.current(), Ok(Some(first.clone())));
        }
        assert_eq!(pending.replace(&second), Ok(Some(second.clone())));
        assert_eq!(pending.acknowledge(&first), Ok(false));
        assert_eq!(pending.current(), Ok(Some(second.clone())));
        assert_eq!(pending.acknowledge(&second), Ok(true));
        assert_eq!(pending.current(), Ok(None));
    }
}
