use super::{
    constants::SIDECAR_STARTUP_FAILURE_TAIL_BYTES,
    state::{server_info_with_pid_and_log, Server, ServerState},
};
use crate::{
    contracts::{
        ManagedServerOutcome, ManagedStartupFailure, OverlayServerInfo, StartupRecovery,
        StartupStage,
    },
    occurrence::terminalize_managed_process_occurrence,
};
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::Child,
};
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ProcessDiagnostic {
    pub(super) message: String,
    pub(super) sidecar_log_path: Option<PathBuf>,
}

pub(crate) enum ManagedBackendProcessObservation {
    Running(OverlayServerInfo),
    Inactive,
    Terminal(ProcessDiagnostic),
    Unknown(ProcessDiagnostic),
}

fn sidecar_startup_failure_tail(path: &Path) -> Result<Option<String>, String> {
    let mut file = fs::File::open(path).map_err(|err| {
        format!(
            "cannot open managed backend startup log {}: {err}",
            path.to_string_lossy()
        )
    })?;
    let length = file
        .metadata()
        .map_err(|err| {
            format!(
                "cannot inspect managed backend startup log {}: {err}",
                path.to_string_lossy()
            )
        })?
        .len();
    if length > SIDECAR_STARTUP_FAILURE_TAIL_BYTES {
        file.seek(SeekFrom::Start(length - SIDECAR_STARTUP_FAILURE_TAIL_BYTES))
            .map_err(|err| {
                format!(
                    "cannot seek managed backend startup log {}: {err}",
                    path.to_string_lossy()
                )
            })?;
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|err| {
        format!(
            "cannot read managed backend startup log {}: {err}",
            path.to_string_lossy()
        )
    })?;
    let output = String::from_utf8_lossy(&bytes).trim().to_string();
    Ok((!output.is_empty()).then_some(output))
}

pub(super) fn managed_backend_terminal_failure(
    reason: String,
    sidecar_log_path: Option<PathBuf>,
) -> ProcessDiagnostic {
    let mut message = reason;
    if let Some(path) = sidecar_log_path.as_deref() {
        if let Ok(Some(output)) = sidecar_startup_failure_tail(path) {
            message.push_str("\nmanaged backend captured output:\n");
            message.push_str(&output);
        }
    }
    ProcessDiagnostic {
        message,
        sidecar_log_path,
    }
}

pub(crate) fn observe_server_process(server: &Server) -> ManagedBackendProcessObservation {
    observe_server_process_with(server, Child::try_wait)
}

pub(super) fn observe_server_process_with(
    server: &Server,
    try_wait: impl FnOnce(&mut Child) -> std::io::Result<Option<std::process::ExitStatus>>,
) -> ManagedBackendProcessObservation {
    let mut lock = match server.owner() {
        Ok(owner) => owner,
        Err(message) => {
            return ManagedBackendProcessObservation::Unknown(ProcessDiagnostic {
                message,
                sidecar_log_path: None,
            })
        }
    };
    let sidecar_log_path = lock.sidecar_log_path.clone();
    let port = lock.port;
    let Some(sidecar) = lock.sidecar.as_mut() else {
        return ManagedBackendProcessObservation::Inactive;
    };
    let child = &mut sidecar.child;
    let Some(port) = port else {
        return ManagedBackendProcessObservation::Unknown(ProcessDiagnostic {
            message: format!("managed backend {} has no recorded port", child.id()),
            sidecar_log_path,
        });
    };
    match try_wait(child) {
        Ok(None) => {
            let pid = child.id();
            let Some(launch) = lock
                .process_occurrence
                .as_ref()
                .filter(|launch| launch.pid == Some(pid) && launch.port == port)
            else {
                return ManagedBackendProcessObservation::Unknown(ProcessDiagnostic {
                    message: format!("managed backend {pid} has no matching occurrence"),
                    sidecar_log_path,
                });
            };
            ManagedBackendProcessObservation::Running(server_info_with_pid_and_log(
                port,
                pid,
                &launch.id,
                sidecar_log_path,
            ))
        }
        Err(err) => ManagedBackendProcessObservation::Unknown(ProcessDiagnostic {
            message: format!(
                "managed backend process {} observation failed: {err}",
                child.id()
            ),
            sidecar_log_path,
        }),
        Ok(Some(status)) => {
            let settlement = match sidecar.settle() {
                Ok(settlement) => settlement,
                Err(message) => {
                    return ManagedBackendProcessObservation::Unknown(ProcessDiagnostic {
                        message,
                        sidecar_log_path,
                    })
                }
            };
            let mut reason = format!("managed backend exited: {status}");
            if let Some(occurrence) = lock.process_occurrence.as_ref() {
                if let Err(err) = terminalize_managed_process_occurrence(
                    occurrence,
                    "early_exit",
                    Some("health-observer"),
                    Some(settlement),
                ) {
                    reason.push_str(&format!("; supervisor evidence persistence failed: {err}"));
                    return ManagedBackendProcessObservation::Unknown(ProcessDiagnostic {
                        message: reason,
                        sidecar_log_path,
                    });
                }
            }
            *lock = ServerState::default();
            ManagedBackendProcessObservation::Terminal(managed_backend_terminal_failure(
                reason,
                sidecar_log_path,
            ))
        }
    }
}

impl ProcessDiagnostic {
    pub(super) fn diagnostic(self) -> String {
        match self.sidecar_log_path {
            Some(path) => format!("{}\nsidecar log: {}", self.message, path.display()),
            None => self.message,
        }
    }
}

impl ManagedBackendProcessObservation {
    pub(crate) fn current_server_info(self) -> Result<Option<OverlayServerInfo>, String> {
        match self {
            Self::Running(info) => Ok(Some(info)),
            Self::Inactive | Self::Terminal(_) => Ok(None),
            Self::Unknown(failure) => Err(failure.diagnostic()),
        }
    }
}

impl Server {
    pub(crate) fn current_outcome(&self) -> Result<ManagedServerOutcome, String> {
        let _worker = self.worker.acquire()?;
        let _operation = self.operation()?;
        let outcome = self
            .owner()?
            .current
            .clone()
            .ok_or("managed startup has not completed")?;
        let ManagedServerOutcome::Ready(ref expected) = outcome else {
            return Ok(outcome);
        };
        match observe_server_process(self) {
            ManagedBackendProcessObservation::Running(info) if &info == expected => Ok(outcome),
            ManagedBackendProcessObservation::Running(_) => {
                Err("Managed backend launch was replaced".into())
            }
            ManagedBackendProcessObservation::Inactive => Err("Managed backend is inactive".into()),
            ManagedBackendProcessObservation::Unknown(error) => Err(error.diagnostic()),
            ManagedBackendProcessObservation::Terminal(error) => {
                let terminal = ManagedServerOutcome::Failed(ManagedStartupFailure {
                    execution_id: expected.occurrence_id.clone(),
                    stage: StartupStage::Health,
                    detail: error.message,
                    log_path: expected.sidecar_log_path.clone(),
                    recovery: StartupRecovery::Stopped,
                });
                self.owner()?.current = Some(terminal.clone());
                Ok(terminal)
            }
        }
    }
}
