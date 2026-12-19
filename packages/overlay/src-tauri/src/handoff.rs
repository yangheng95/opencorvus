use crate::window::show_window;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

const EXPERT_SQUAD_INSTALL_HANDOFF_EVENT: &str = "opencorvus:expert-squad-install";

#[derive(Default)]
pub(crate) struct PendingExpertSquadInstallHandoff(Mutex<Option<String>>);

impl PendingExpertSquadInstallHandoff {
    fn replace(&self, raw: String) {
        *self.0.lock().unwrap() = Some(raw);
    }

    pub(crate) fn current(&self) -> Option<String> {
        self.0.lock().unwrap().clone()
    }

    pub(crate) fn acknowledge(&self, expected: &str) -> bool {
        let mut pending = self.0.lock().unwrap();
        if pending.as_deref() != Some(expected) {
            return false;
        }
        *pending = None;
        true
    }
}

pub(crate) fn accept_expert_squad_install_handoff<R: Runtime>(app: &AppHandle<R>, raw: &str) {
    let parsed = match tauri::Url::parse(raw) {
        Ok(value)
            if value.scheme() == "opencorvus"
                && value.host_str() == Some("expert-squad")
                && value.path() == "/install" =>
        {
            value
        }
        _ => return,
    };
    let raw = parsed.to_string();
    app.state::<PendingExpertSquadInstallHandoff>()
        .replace(raw.clone());
    let _ = app.emit_to("main", EXPERT_SQUAD_INSTALL_HANDOFF_EVENT, raw);
    if let Some(window) = app.get_webview_window("main") {
        show_window(&window);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expert_squad_install_handoff_acknowledges_the_exact_current_receipt() {
        let pending = PendingExpertSquadInstallHandoff::default();
        pending.replace("opencorvus://expert-squad/install?receipt=first".to_string());

        assert_eq!(
            pending.current().as_deref(),
            Some("opencorvus://expert-squad/install?receipt=first")
        );

        pending.replace("opencorvus://expert-squad/install?receipt=second".to_string());
        assert!(!pending.acknowledge("opencorvus://expert-squad/install?receipt=first"));
        assert_eq!(
            pending.current().as_deref(),
            Some("opencorvus://expert-squad/install?receipt=second")
        );
        assert!(pending.acknowledge("opencorvus://expert-squad/install?receipt=second"));
        assert_eq!(pending.current(), None);
    }
}
