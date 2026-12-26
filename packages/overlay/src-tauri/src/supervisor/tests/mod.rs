use super::{
    admission::with_prepared_server,
    health::{acknowledged, wait_for_server_health_with_progress},
    observation::{
        managed_backend_terminal_failure, observe_server_process, observe_server_process_with,
        ManagedBackendProcessObservation,
    },
    spawn::{ensure_sidecar_cwd_dir, sidecar_stdio_targets},
    state::{server_info_with_pid_and_log, Server, ServerState, StartupWorker},
    stop::{stop_with_timeout, StopPolicy},
    wait_for_server_health,
};
use crate::{
    contracts::{
        ManagedServerOutcome, NativeLocale, OverlayServerInfo, RootExit, StartupFailureKind,
        StartupProgress, StopReceipt, LOCAL_SERVER_HOST,
    },
    occurrence::{
        prepare_managed_process_occurrence, publish_managed_process_occurrence_locator,
        write_managed_process_occurrence, ManagedProcessOccurrence,
    },
    platform::Sidecar,
};
use crate::{
    paths::tests::unique_sidecar_test_dir,
    payload::acquire_embedded_payload_lease,
    process_http::tests::{http_response, respond_once},
};
use std::sync::Arc;
use std::{
    fs,
    net::TcpListener,
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, Instant},
};

mod readiness;
mod shutdown;
mod worker;

pub(crate) fn exit_live_child(server: &Server) {
    let exit = server
        .owner()
        .unwrap()
        .sidecar
        .as_mut()
        .unwrap()
        .child
        .wait()
        .unwrap();
    assert!(exit.success());
}

pub(crate) fn with_live_child(
    port: u16,
    check: impl FnOnce(&Server, OverlayServerInfo, &ManagedProcessOccurrence),
) {
    let root = tempfile::tempdir().unwrap();
    let mut occurrence =
        prepare_managed_process_occurrence(root.path(), port, Path::new("sort"), root.path())
            .unwrap();
    let log_target = sidecar_stdio_targets(&occurrence.sidecar_log_path).unwrap();
    // sort waits for end of input, giving the test a real owned process without a timer.
    let mut command = Command::new(if cfg!(windows) { "sort.exe" } else { "sort" });

    let mut child = Sidecar::spawn(&mut command, Some(log_target), true).unwrap();
    child.start().unwrap();
    let pid = child.child.id();
    occurrence.pid = Some(pid);
    write_managed_process_occurrence(&occurrence, "running", None, None, None, None, None).unwrap();
    let server = Server::default();
    let log = occurrence.sidecar_log_path.clone();
    fs::write(
        occurrence.startup_receipt_path(),
        serde_json::to_vec(&serde_json::json!({
            "schemaVersion":1,"occurrenceID":occurrence.id,"outcome":"listening","pid":pid,
            "url":format!("http://{LOCAL_SERVER_HOST}:{port}")
        }))
        .unwrap(),
    )
    .unwrap();

    *server.state.lock().unwrap() = ServerState {
        current: None,
        sidecar: Some(child),
        port: Some(port),
        sidecar_log_path: Some(log.clone()),
        payload_lease: Some(acquire_embedded_payload_lease(root.path(), "sidecar-test").unwrap()),
        process_occurrence: Some(occurrence.clone()),
    };
    check(
        &server,
        server_info_with_pid_and_log(port, pid, &occurrence.id, Some(log)),
        &occurrence,
    );
    let mut state = server.state.lock().unwrap();
    if let Some(child) = state.sidecar.as_mut() {
        child.settle().unwrap();
    }
}
