use crate::{
    contracts::{ManagedServerOutcome, OverlayServerInfo, LOCAL_SERVER_HOST},
    occurrence::ManagedProcessOccurrence,
    payload::EmbeddedPayloadLease,
    platform::Sidecar,
};
use std::{path::PathBuf, sync::Mutex};
#[derive(Default)]
pub(super) struct ServerState {
    // Admission belongs to this physical owner. Settling it retires the receipt
    // together with the child, occurrence and payload lease.
    pub(super) current: Option<ManagedServerOutcome>,
    pub(super) sidecar: Option<Sidecar>,
    pub(super) port: Option<u16>,
    pub(super) sidecar_log_path: Option<PathBuf>,
    pub(super) payload_lease: Option<EmbeddedPayloadLease>,
    pub(super) process_occurrence: Option<ManagedProcessOccurrence>,
}

pub(crate) struct Server {
    pub(super) state: Mutex<ServerState>,
    operation: Mutex<()>,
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
pub(crate) struct StartupWorker(Mutex<()>);

impl StartupWorker {
    pub(crate) fn acquire(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        crate::lock_state(&self.0, "managed startup worker")
    }
}

impl Server {
    pub(super) fn owner(&self) -> Result<std::sync::MutexGuard<'_, ServerState>, String> {
        crate::lock_state(&self.state, "managed backend owner")
    }

    pub(crate) fn operation(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        crate::lock_state(&self.operation, "managed backend operation")
    }

    pub(crate) fn record_attempt(&self, attempt: &ManagedServerOutcome) -> Result<(), String> {
        let mut owner = self.owner()?;
        // A refused replacement, preparation error or timeout has not settled
        // the admitted child. Only a successful stop can retire its authority.
        match attempt {
            ManagedServerOutcome::Failed(_)
                if matches!(owner.current, Some(ManagedServerOutcome::Ready(_))) =>
            {
                return Ok(())
            }
            ManagedServerOutcome::Ready(info) => {
                let owned = owner.process_occurrence.as_ref().is_some_and(|launch| {
                    launch.id == info.occurrence_id
                        && launch.pid == Some(info.pid)
                        && launch.port == info.port
                });
                if !owned
                    || owner.sidecar.as_ref().map(|sidecar| sidecar.child.id()) != Some(info.pid)
                {
                    return Err("Managed backend changed before admission".into());
                }
            }
            ManagedServerOutcome::External if owner.sidecar.is_some() => {
                return Err("Managed backend has not settled before external transition".into());
            }
            _ => (),
        }
        owner.current = Some(attempt.clone());
        Ok(())
    }
}
pub(super) fn server_info_with_pid_and_log(
    port: u16,
    pid: u32,
    occurrence_id: &str,
    sidecar_log_path: Option<PathBuf>,
) -> OverlayServerInfo {
    OverlayServerInfo {
        port,
        url: format!("http://{LOCAL_SERVER_HOST}:{port}"),
        pid,
        occurrence_id: occurrence_id.to_owned(),
        sidecar_log_path: sidecar_log_path.map(|path| path.to_string_lossy().to_string()),
    }
}
