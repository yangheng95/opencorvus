use crate::{
    contracts::{ManagedServerOutcome, OverlayServerInfo},
    occurrence::{ManagedProcessOccurrence, TerminalEvidence},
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

#[derive(Default)]
pub(crate) struct OperationState {
    shutdown_requested: bool,
}

pub(crate) struct Server {
    pub(super) state: Mutex<ServerState>,
    pending: Mutex<Vec<(TerminalEvidence, String)>>,
    // Never reset with ServerState: a settled child does not reopen application admission.
    operation: Mutex<OperationState>,
    pub(crate) worker: StartupWorker,
}

impl Default for Server {
    fn default() -> Self {
        Self {
            state: Mutex::new(ServerState::default()),
            pending: Mutex::default(),
            operation: Mutex::default(),
            worker: StartupWorker::default(),
        }
    }
}

#[derive(Default)]
pub(crate) struct StartupWorker(Mutex<()>);

impl StartupWorker {
    #[cfg(test)]
    pub(super) fn try_acquire(&self) -> std::sync::TryLockResult<std::sync::MutexGuard<'_, ()>> {
        self.0.try_lock()
    }

    pub(crate) fn acquire(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        crate::lock_state(&self.0, "managed startup worker")
    }
}

impl Server {
    pub(super) fn owner(&self) -> Result<std::sync::MutexGuard<'_, ServerState>, String> {
        let owner = crate::lock_state(&self.state, "managed backend owner")?;
        // Historical write failures never block a new physical owner.
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain_mut(|(item, error)| {
                if let Err(detail) = item.publish() {
                    *error = detail;
                    true
                } else {
                    false
                }
            });
        Ok(owner)
    }

    pub(crate) fn launch_identity(&self) -> Result<Option<String>, String> {
        Ok(self
            .owner()?
            .process_occurrence
            .as_ref()
            .map(|launch| launch.id.clone()))
    }

    pub(super) fn retire_settled(
        &self,
        owner: &mut ServerState,
        observed_state: &'static str,
        shutdown_source: Option<&'static str>,
        settlement: crate::platform::TreeSettlement,
    ) -> Result<&'static str, String> {
        let observed_at = std::time::SystemTime::now();
        let occurrence = owner.process_occurrence.take();
        *owner = ServerState::default();
        let Some(occurrence) = occurrence else {
            return Ok(observed_state);
        };
        let item = TerminalEvidence {
            occurrence,
            observed_state,
            shutdown_source,
            settlement,
            observed_at,
        };
        item.publish().map_err(|detail| {
            let error = format!("terminal_evidence_pending {}: {detail}", item.occurrence.id);
            self.pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push((item, detail));
            error
        })
    }

    pub(crate) fn operation(&self) -> Result<std::sync::MutexGuard<'_, OperationState>, String> {
        let guard = crate::lock_state(&self.operation, "managed backend operation")?;
        if guard.shutdown_requested {
            return Err("[startup_retired] application exit".into());
        }
        Ok(guard)
    }

    pub(crate) fn shutdown_requested(&self) -> bool {
        self.operation
            .lock()
            .is_ok_and(|state| state.shutdown_requested)
    }

    pub(super) fn shutdown_operation(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, OperationState>, String> {
        let mut guard = crate::lock_state(&self.operation, "managed backend operation")?;
        guard.shutdown_requested = true;
        Ok(guard)
    }

    #[cfg(test)]
    pub(crate) fn admit_test_replacement(
        &self,
        replacement: &Server,
        ready: &ManagedServerOutcome,
    ) -> Result<(), String> {
        // Transfer the fixture child, occurrence and lease together. The old
        // owner's pending evidence and startup worker remain on this server.
        {
            let mut owner = self.owner()?;
            assert!(owner.sidecar.is_none() && owner.process_occurrence.is_none());
            *owner = std::mem::take(&mut *replacement.owner()?);
        }
        self.record_attempt(ready)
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
                        && info.port != 0
                        && owner.port == Some(info.port)
                        && launch.port == owner.port
                        && launch.url() == info.url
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
impl ManagedProcessOccurrence {
    pub(super) fn url(&self) -> String {
        self.port
            .map(|port| format!("http://{}:{port}", self.host))
            .unwrap_or_default()
    }

    pub(super) fn info(&self, pid: u32, log: Option<PathBuf>) -> OverlayServerInfo {
        OverlayServerInfo {
            // The lifecycle passes the launch identity into wait_for_startup.
            // Only a bound occurrence can pass record_attempt's Ready check.
            port: self.port.unwrap_or_default(),
            url: self.url(),
            pid,
            occurrence_id: self.id.clone(),
            sidecar_log_path: log.map(|path| path.to_string_lossy().into_owned()),
        }
    }
}

#[cfg(test)]
pub(super) fn server_info_with_pid_and_log(
    port: u16,
    pid: u32,
    occurrence_id: &str,
    sidecar_log_path: Option<PathBuf>,
) -> OverlayServerInfo {
    OverlayServerInfo {
        port,
        url: if port == 0 {
            String::new()
        } else {
            format!("http://{}:{port}", crate::contracts::LOCAL_SERVER_HOST)
        },
        pid,
        occurrence_id: occurrence_id.to_owned(),
        sidecar_log_path: sidecar_log_path.map(|path| path.to_string_lossy().to_string()),
    }
}
