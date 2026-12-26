use crate::window::show_window;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

const EXPERT_SQUAD_INSTALL_HANDOFF_EVENT: &str = "opencorvus:expert-squad-install";

#[derive(Default)]
pub(crate) struct PendingExpertSquadInstallHandoff(Mutex<Option<String>>);

impl PendingExpertSquadInstallHandoff {
    fn replace(&self, raw: String) -> Result<(), String> {
        *crate::lock_state(&self.0, "install handoff")? = Some(raw);
        Ok(())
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

fn parse_handoff(raw: &str) -> Option<String> {
    match tauri::Url::parse(raw) {
        Ok(value)
            if value.scheme() == "opencorvus"
                && value.host_str() == Some("expert-squad")
                && value.path() == "/install" =>
        {
            Some(value.to_string())
        }
        _ => None,
    }
}

pub(crate) fn accept_expert_squad_install_handoff<R: Runtime>(app: &AppHandle<R>, raw: &str) {
    let Some(raw) = parse_handoff(raw) else {
        return;
    };
    if let Err(error) = app
        .state::<PendingExpertSquadInstallHandoff>()
        .replace(raw.clone())
    {
        eprintln!("overlay: [install_handoff_failed] {error}");
        return;
    }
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
    use super::*;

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
        let receipt = "opencorvus://expert-squad/install?receipt=valid";
        let accepted: Vec<_> = unicode_arguments([invalid, OsString::from(receipt)])
            .filter_map(|arg| parse_handoff(&arg))
            .collect();
        assert_eq!(accepted, [receipt]);
    }

    #[test]
    fn expert_squad_install_handoff_acknowledges_the_exact_current_receipt() {
        let pending = PendingExpertSquadInstallHandoff::default();
        pending
            .replace("opencorvus://expert-squad/install?receipt=first".to_string())
            .unwrap();

        assert_eq!(
            pending.current().unwrap().as_deref(),
            Some("opencorvus://expert-squad/install?receipt=first")
        );

        pending
            .replace("opencorvus://expert-squad/install?receipt=second".to_string())
            .unwrap();
        assert_eq!(
            pending.acknowledge("opencorvus://expert-squad/install?receipt=first"),
            Ok(false)
        );
        assert_eq!(
            pending.current().unwrap().as_deref(),
            Some("opencorvus://expert-squad/install?receipt=second")
        );
        assert_eq!(
            pending.acknowledge("opencorvus://expert-squad/install?receipt=second"),
            Ok(true)
        );
        assert_eq!(pending.current(), Ok(None));
    }
}
