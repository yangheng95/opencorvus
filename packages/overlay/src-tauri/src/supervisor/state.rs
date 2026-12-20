use crate::{
    contracts::{ManagedServerOutcome, OverlayServerInfo, LOCAL_SERVER_HOST},
    occurrence::ManagedProcessOccurrence,
    payload::EmbeddedPayloadLease,
    platform::Sidecar,
};
use std::{path::PathBuf, sync::Mutex};
#[derive(Default)]
pub(super) struct ServerState {
    pub(super) sidecar: Option<Sidecar>,
    pub(super) port: Option<u16>,
    pub(super) sidecar_log_path: Option<PathBuf>,
    pub(super) payload_lease: Option<EmbeddedPayloadLease>,
    pub(super) process_occurrence: Option<ManagedProcessOccurrence>,
}

pub(crate) struct Server {
    pub(super) state: Mutex<ServerState>,
    pub(crate) operation: Mutex<()>,
    pub(crate) worker: StartupWorker,
}

impl Default for Server {
    fn default() -> Self {
        Self {
            state: Mutex::new(ServerState::default()),
            operation: Mutex::new(()),
            worker: StartupWorker::default(),
        }
    }
}

#[derive(Default)]
pub(crate) struct StartupWorker(Mutex<Option<ManagedServerOutcome>>);

impl StartupWorker {
    pub(crate) fn execute<T>(
        &self,
        operation: impl FnOnce(&mut Option<ManagedServerOutcome>) -> T,
    ) -> T {
        let mut receipt = self.0.lock().unwrap();
        operation(&mut receipt)
    }

    #[cfg(test)]
    pub(crate) fn confirmed(&self) -> Result<ManagedServerOutcome, String> {
        self.0
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "managed startup has not completed".into())
    }
}
pub(super) fn server_info_with_pid_and_log(
    port: u16,
    pid: u32,
    sidecar_log_path: Option<PathBuf>,
) -> OverlayServerInfo {
    OverlayServerInfo {
        port,
        url: format!("http://{LOCAL_SERVER_HOST}:{port}"),
        pid: Some(pid),
        sidecar_log_path: sidecar_log_path.map(|path| path.to_string_lossy().to_string()),
    }
}
