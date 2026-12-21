use super::{
    constants::SERVER_HEALTH_RETRY_INTERVAL,
    observation::{observe_server_process, ManagedBackendProcessObservation, ProcessDiagnostic},
    state::Server,
};
use crate::{
    contracts::{OverlayServerInfo, LOCAL_SERVER_HOST},
    occurrence::ManagedProcessOccurrence,
    process_http::{
        probe_server_health, server_shutdown_authorization, ServerHealth,
        SERVER_HEALTH_ATTEMPT_TIMEOUT,
    },
};
use serde::Deserialize;
use std::{
    fs,
    net::ToSocketAddrs,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(tag = "outcome", rename_all = "lowercase")]
enum StartupFact {
    Listening { pid: u32, url: String },
    Failed { error: String },
}
#[derive(Deserialize)]
struct StartupReceipt {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    #[serde(rename = "occurrenceID")]
    occurrence_id: String,
    #[serde(flatten)]
    fact: StartupFact,
}

pub(super) fn acknowledged(
    launch: &ManagedProcessOccurrence,
    expected: &OverlayServerInfo,
) -> Result<bool, String> {
    let bytes = match fs::read(launch.startup_receipt_path()) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(format!("Cannot read startup receipt: {error}")),
    };
    let receipt: StartupReceipt = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Invalid startup receipt: {error}"))?;
    if receipt.schema_version != 1
        || receipt.occurrence_id != launch.id
        || expected.occurrence_id != launch.id
    {
        return Err(format!(
            "Startup receipt occurrence mismatch for {}",
            launch.id
        ));
    }
    match receipt.fact {
        StartupFact::Listening { pid, url }
            if Some(pid) == launch.pid
                && pid == expected.pid
                && url == expected.url
                && expected.port == launch.port =>
        {
            Ok(true)
        }
        StartupFact::Listening { pid, url } => Err(format!(
            "Startup receipt endpoint mismatch for {}: {pid} {url}",
            launch.id
        )),
        StartupFact::Failed { error } => Err(format!("Managed backend startup failed: {error}")),
    }
}
pub(crate) fn wait_for_server_health(
    server: &Server,
    expected: OverlayServerInfo,
    timeout: Duration,
) -> Result<OverlayServerInfo, String> {
    let started = Instant::now();
    let authorization = server_shutdown_authorization();
    let failure = |message: String| {
        ProcessDiagnostic {
            message,
            sidecar_log_path: expected.sidecar_log_path.as_ref().map(PathBuf::from),
        }
        .diagnostic()
    };
    // A concurrent restart may reuse the port. Only the same launch can satisfy this wait.
    let verify_owner = || match observe_server_process(server) {
        ManagedBackendProcessObservation::Running(info) if info == expected => Ok(()),
        ManagedBackendProcessObservation::Running(_) => Err(failure(
            "managed backend was replaced during health readiness".to_string(),
        )),
        ManagedBackendProcessObservation::Terminal(error)
        | ManagedBackendProcessObservation::Unknown(error) => Err(error.diagnostic()),
        ManagedBackendProcessObservation::Inactive => Err(failure(
            "managed backend process is inactive after spawn".to_string(),
        )),
    };
    verify_owner()?;
    let launch = server
        .owner()?
        .process_occurrence
        .clone()
        .ok_or_else(|| failure("managed backend launch occurrence missing".into()))?;
    loop {
        verify_owner()?;
        if acknowledged(&launch, &expected).map_err(&failure)? {
            break;
        }
        let elapsed = started.elapsed();
        if elapsed >= timeout {
            return Err(failure(format!(
                "startup receipt deadline expired for {}",
                launch.id
            )));
        }
        thread::sleep(SERVER_HEALTH_RETRY_INTERVAL.min(timeout - elapsed));
    }
    let address = (LOCAL_SERVER_HOST, expected.port)
        .to_socket_addrs()
        .map_err(|err| {
            failure(format!(
                "failed to resolve managed backend health address: {err}"
            ))
        })?
        .next()
        .ok_or_else(|| failure("managed backend health address did not resolve".into()))?;
    loop {
        verify_owner()?;
        let last_observation = match probe_server_health(
            address,
            SERVER_HEALTH_ATTEMPT_TIMEOUT,
            authorization.as_deref(),
        ) {
            Ok(ServerHealth::Healthy) => {
                verify_owner()?;
                return Ok(expected);
            }
            Ok(ServerHealth::Unhealthy(detail)) | Err(detail) => detail,
        };
        let elapsed = started.elapsed();
        if elapsed >= timeout {
            return Err(failure(format!(
                "managed backend did not become healthy within {} seconds: {last_observation}",
                timeout.as_secs()
            )));
        }
        thread::sleep(SERVER_HEALTH_RETRY_INTERVAL.min(timeout - elapsed));
    }
}
