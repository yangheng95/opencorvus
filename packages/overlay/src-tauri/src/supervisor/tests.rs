use super::{
    admission::with_prepared_server,
    health::{acknowledged, wait_for_server_health},
    observation::{
        managed_backend_terminal_failure, observe_server_process, observe_server_process_with,
        ManagedBackendProcessObservation,
    },
    spawn::{ensure_sidecar_cwd_dir, sidecar_stdio_targets},
    state::{server_info_with_pid_and_log, Server, ServerState, StartupWorker},
    stop::{stop_with_timeout, StopPolicy},
};
use crate::{
    contracts::{
        ManagedServerOutcome, OverlayServerInfo, RootExit, StopReceipt, LOCAL_SERVER_HOST,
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
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::Duration,
};

#[test]
fn startup_worker_executes_each_concurrent_request_in_order() {
    let worker = Arc::new(StartupWorker::default());
    let observations = Arc::new(Mutex::new(Vec::new()));
    let (first_entered_tx, first_entered_rx) = std::sync::mpsc::channel();
    let (release_first_tx, release_first_rx) = std::sync::mpsc::channel();

    let first_worker = Arc::clone(&worker);
    let first_observations = Arc::clone(&observations);
    let first = thread::spawn(move || {
        let _worker = first_worker.acquire().unwrap();
        first_observations.lock().unwrap().push("first-started");
        first_entered_tx.send(()).unwrap();
        release_first_rx.recv().unwrap();
        first_observations.lock().unwrap().push("first-finished");
    });
    first_entered_rx.recv().unwrap();

    let second_worker = Arc::clone(&worker);
    let second_observations = Arc::clone(&observations);
    let second = thread::spawn(move || {
        let _worker = second_worker.acquire().unwrap();
        second_observations.lock().unwrap().push("second-finished");
    });

    release_first_tx.send(()).unwrap();
    first.join().unwrap();
    second.join().unwrap();

    assert_eq!(
        observations.lock().unwrap().as_slice(),
        ["first-started", "first-finished", "second-finished"]
    );
}

#[test]
fn cold_payload_preparation_releases_native_server_operation_scope() {
    let server = Arc::new(Server::default());
    let (preparation_entered_tx, preparation_entered_rx) = std::sync::mpsc::channel();
    let (release_preparation_tx, release_preparation_rx) = std::sync::mpsc::channel();

    let startup_server = Arc::clone(&server);
    let startup = thread::spawn(move || {
        let mut context = ();
        with_prepared_server(
            &startup_server,
            &mut context,
            |_| {
                preparation_entered_tx.send(()).unwrap();
                release_preparation_rx.recv().unwrap();
                Ok::<_, String>("prepared-payload")
            },
            |_, prepared| Ok::<_, String>(prepared),
        )
    });
    preparation_entered_rx.recv().unwrap();

    let native_operation = {
        let _operation = server.operation().unwrap();
        "native-operation-completed"
    };
    release_preparation_tx.send(()).unwrap();

    assert_eq!(native_operation, "native-operation-completed");
    assert_eq!(startup.join().unwrap().unwrap(), "prepared-payload");
}

#[test]
fn ensure_sidecar_cwd_dir_rejects_file_path() {
    let root = unique_sidecar_test_dir("oc-sidecar-cwd-file");
    std::fs::create_dir_all(&root).expect("test root should be created");
    let file = root.join("data");
    std::fs::write(&file, b"not a directory").expect("test file should be written");

    let error = ensure_sidecar_cwd_dir(&file).expect_err("file path must not be accepted as cwd");

    assert!(
        error.contains("failed to create sidecar cwd"),
        "unexpected error: {error}"
    );
    assert!(
        error.contains(&file.to_string_lossy().to_string()),
        "error should include target path: {error}"
    );
    std::fs::remove_dir_all(&root).expect("test root should be removed");
}

#[test]
fn sidecar_stdio_targets_reject_file_log_directory() {
    let root = unique_sidecar_test_dir("oc-sidecar-log-file");
    std::fs::create_dir_all(&root).expect("test root should be created");
    let file = root.join("log");
    std::fs::write(&file, b"not a directory").expect("test file should be written");

    let error = sidecar_stdio_targets(&file.join("sidecar-test.log"))
        .expect_err("a file path must not be accepted as the sidecar log directory");

    assert!(
        error.contains("cannot create sidecar log directory"),
        "unexpected error: {error}"
    );
    assert!(
        error.contains(&file.to_string_lossy().to_string()),
        "error should include target path: {error}"
    );
    std::fs::remove_dir_all(&root).expect("test root should be removed");
}

#[test]
fn server_info_preserves_sidecar_log_path() {
    let path = PathBuf::from("C:/opencorvus/log/sidecar-test.log");
    let info = server_info_with_pid_and_log(7878, 123, "launch-A", Some(path.clone()));

    assert_eq!(info.port, 7878);
    assert_eq!(info.pid, 123);
    assert_eq!(info.occurrence_id, "launch-A");
    assert_eq!(
        info.sidecar_log_path,
        Some(path.to_string_lossy().to_string())
    );
}

#[test]
fn managed_backend_terminal_failure_preserves_complete_startup_evidence() {
    let root = unique_sidecar_test_dir("oc-sidecar-terminal-evidence");
    std::fs::create_dir_all(&root).expect("test root should be created");
    let log_path = root.join("sidecar.log");
    let captured_output = "backend startup failed after database initialization\n";
    std::fs::write(&log_path, captured_output).expect("captured startup output should be written");

    let failure = managed_backend_terminal_failure(
        "managed backend exited: exit code: 1".to_string(),
        Some(log_path.clone()),
    );

    assert_eq!(failure.sidecar_log_path, Some(log_path));
    assert_eq!(
        failure.message,
        format!(
            "managed backend exited: exit code: 1\nmanaged backend captured output:\n{}",
            captured_output.trim()
        )
    );
    std::fs::remove_dir_all(&root).expect("test root should be removed");
}

#[test]
fn logs_and_predecessors_are_bound_to_each_managed_launch() {
    let root = tempfile::tempdir().unwrap();
    let prepare = || {
        prepare_managed_process_occurrence(root.path(), 7878, Path::new("server"), root.path())
            .unwrap()
    };
    let first = prepare();
    let first_log = sidecar_stdio_targets(&first.sidecar_log_path).unwrap();
    publish_managed_process_occurrence_locator(&first).unwrap();
    let second = prepare();
    let second_log = sidecar_stdio_targets(&second.sidecar_log_path).unwrap();
    assert_eq!(second.predecessor_id.as_ref(), Some(&first.id));
    for launch in [&first, &second] {
        assert_eq!(
            launch.sidecar_log_path,
            root.path().join(format!("sidecar-{}.log", launch.id))
        );
    }
    drop((first_log, second_log));
}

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
    let (stdout, stderr) = sidecar_stdio_targets(&occurrence.sidecar_log_path).unwrap();
    // sort waits for end of input, giving the test a real owned process without a timer.
    let mut command = Command::new("sort");

    let mut child =
        Sidecar::spawn(command.stdin(Stdio::piped()).stdout(stdout).stderr(stderr)).unwrap();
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

#[test]
fn unknown_observation_retains_the_live_owner_and_running_evidence() {
    with_live_child(7878, |server, info, occurrence| {
        let observation =
            observe_server_process_with(server, |_| Err(std::io::Error::other("probe failed")));
        assert_eq!(
            observation.current_server_info().unwrap_err(),
            format!(
                "managed backend process {} observation failed: probe failed\nsidecar log: {}",
                info.pid,
                occurrence.sidecar_log_path.display()
            )
        );
        let current = observe_server_process(server)
            .current_server_info()
            .unwrap()
            .unwrap();
        assert_eq!(
            (current.pid, current.port, current.sidecar_log_path),
            (info.pid, info.port, info.sidecar_log_path)
        );
        let state = server.state.lock().unwrap();
        assert_eq!(state.process_occurrence.as_ref().unwrap().id, occurrence.id);
        assert!(state.payload_lease.is_some());

        assert_eq!(state.sidecar.as_ref().unwrap().child.id(), info.pid);
        let evidence: serde_json::Value =
            serde_json::from_slice(&fs::read(&occurrence.path).unwrap()).unwrap();
        assert_eq!(evidence["state"], "running");
        assert_eq!(evidence["process_occurrence_id"], occurrence.id);
    });
}

#[test]
fn same_port_replacement_reports_the_superseded_launch() {
    with_live_child(7878, |server, mut expected, _| {
        expected.occurrence_id = "previous".into();
        assert_eq!(
            wait_for_server_health(server, expected, Duration::ZERO).unwrap_err(),
            format!(
                "managed backend was replaced during health readiness\nsidecar log: {}",
                server
                    .owner()
                    .unwrap()
                    .sidecar_log_path
                    .as_ref()
                    .unwrap()
                    .display()
            )
        );
    });
}

#[test]
fn readiness_timeout_preserves_database_details_and_the_launch_log() {
    let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(
        listener.local_addr().unwrap().port(),
        |server, info, occurrence| {
            let worker = respond_once(
                listener,
                http_response(
                    "200 OK",
                    r#"{"healthy":false,"databaseUnavailable":{"code":"SQLITE_IOERR_VNODE","message":"disk I/O error"}}"#,
                ),
            );
            let error = wait_for_server_health(server, info, Duration::ZERO).unwrap_err();
            worker.join().unwrap();
            assert_eq!(error, format!(
                "managed backend did not become healthy within 0 seconds: database unavailable: SQLITE_IOERR_VNODE: disk I/O error\nsidecar log: {}",
                occurrence.sidecar_log_path.display()
            ));
        },
    );
}

#[test]
fn managed_backend_process_observation_returns_terminal_exit_evidence() {
    let root = unique_sidecar_test_dir("oc-sidecar-terminal-observation");
    std::fs::create_dir_all(&root).expect("test root should be created");
    let log_path = root.join("sidecar.log");
    std::fs::write(&log_path, "backend startup failure detail\n")
        .expect("captured startup output should be written");

    let mut child = Sidecar::spawn(
        Command::new(std::env::current_exe().unwrap())
            .arg("--help")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null()),
    )
    .unwrap();
    child.start().unwrap();
    let status = child.child.wait().unwrap();
    assert!(status.success());

    let server = Server::default();
    {
        let mut state = server.state.lock().expect("server state should lock");
        state.sidecar = Some(child);
        state.port = Some(7879);
        state.sidecar_log_path = Some(log_path.clone());
    }

    let failure = match observe_server_process(&server) {
        ManagedBackendProcessObservation::Terminal(failure) => failure,
        ManagedBackendProcessObservation::Unknown(failure) => panic!("{}", failure.message),
        ManagedBackendProcessObservation::Running(info) => {
            panic!("expected terminal observation, received running process {info:?}")
        }
        ManagedBackendProcessObservation::Inactive => {
            panic!("expected terminal observation, received inactive process")
        }
    };

    assert_eq!(failure.sidecar_log_path, Some(log_path));
    assert!(failure.message.starts_with("managed backend exited:"));
    assert!(failure.message.ends_with("backend startup failure detail"));
    std::fs::remove_dir_all(&root).expect("test root should be removed");
}

#[test]
fn receipt_binds_launch_pid_and_origin_before_probing() {
    with_live_child(7878, |_, info, launch| {
        assert_eq!(acknowledged(launch, &info), Ok(true));
        for (id, pid, url) in [
            (String::from("other"), info.pid, info.url.clone()),
            (launch.id.clone(), 1, info.url.clone()),
            (launch.id.clone(), info.pid, "http://127.0.0.1:1".into()),
        ] {
            let receipt = serde_json::json!({
                "schemaVersion": 1, "occurrenceID": id,
                "outcome": "listening", "pid": pid, "url": url
            });
            fs::write(launch.startup_receipt_path(), receipt.to_string()).unwrap();
            let detail = acknowledged(launch, &info).unwrap_err();
            assert!(detail.contains(&launch.id));
        }
    })
}

#[test]
fn poisoned_owner_reports_the_same_failure_to_observation_cleanup_and_retry() {
    let server = Arc::new(Server::default());
    let other = Arc::clone(&server);
    let worker = thread::spawn(move || {
        let _owner = other.owner().unwrap();
        panic!("controlled owner failure");
    });
    assert!(worker.join().is_err());
    let error = "[state_poisoned] managed backend owner".to_string();
    assert_eq!(server.current_outcome(), Err(error.clone()));
    assert_eq!(
        stop_with_timeout(&server, StopPolicy::Replacement, Duration::ZERO),
        Err(error.clone())
    );
    assert_eq!(
        observe_server_process(&server).current_server_info(),
        Err(error.clone())
    );
    assert_eq!(
        server.record_attempt(&ManagedServerOutcome::External),
        Err(error)
    );
}

#[test]
fn failed_replacement_reports_its_attempt_then_observes_the_original_until_exit() {
    use crate::{contracts::StartupStage, lifecycle::start_configured_server};
    let refusal = "shutdown refused: HTTP 409: live lifecycle occurrence owns the process (occurrenceID=busy)";
    let timeout = "Managed backend shutdown deadline expired";
    for (status, body, expected) in [
        (
            "409 Conflict",
            r#"{"ok":false,"occurrenceID":"busy"}"#,
            refusal,
        ),
        ("200 OK", r#"{"ok":true}"#, timeout),
    ] {
        let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
        with_live_child(
            listener.local_addr().unwrap().port(),
            |server, info, launch| {
                let health = respond_once(
                    listener.try_clone().unwrap(),
                    http_response("200 OK", r#"{"healthy":true}"#),
                );
                let ready = start_configured_server(
                    server,
                    Ok(None),
                    |_| Ok(info.clone()),
                    |_| unreachable!(),
                )
                .unwrap();
                health.join().unwrap();
                assert_eq!(ready, ManagedServerOutcome::Ready(info));
                let shutdown = respond_once(listener, http_response(status, body));
                let attempt = start_configured_server(
                    server,
                    Ok(None),
                    |stage| {
                        *stage = StartupStage::Stop;
                        let _operation = server.operation()?;
                        stop_with_timeout(server, StopPolicy::Replacement, Duration::ZERO)?
                            .require_clean()?;
                        unreachable!()
                    },
                    |_| Ok(launch.sidecar_log_path.clone()),
                )
                .unwrap();
                shutdown.join().unwrap();
                let ManagedServerOutcome::Failed(failure) = attempt else {
                    panic!("restart failure expected")
                };
                assert_eq!(
                    (failure.stage, failure.detail.as_str()),
                    (StartupStage::Stop, expected)
                );
                assert_eq!(server.current_outcome(), Ok(ready));
                exit_live_child(server);
                let ManagedServerOutcome::Failed(terminal) = server.current_outcome().unwrap()
                else {
                    panic!("terminal receipt expected")
                };
                assert_eq!(
                    (&terminal.execution_id, terminal.stage),
                    (&launch.id, StartupStage::Health)
                );
                assert_eq!(
                    server.current_outcome(),
                    Ok(ManagedServerOutcome::Failed(terminal))
                );
                let envelope: serde_json::Value =
                    serde_json::from_slice(&fs::read(&launch.path).unwrap()).unwrap();
                assert_eq!(envelope["process_occurrence_id"], launch.id);
                assert_eq!(envelope["state"], "early_exit");
                assert_eq!(envelope["exit_code"], 0);
            },
        );
    }
}

#[test]
fn current_outcome_reconciles_an_independent_exit() {
    with_live_child(7878, |server, info, launch| {
        server
            .record_attempt(&ManagedServerOutcome::Ready(info.clone()))
            .unwrap();
        assert_eq!(
            server.current_outcome(),
            Ok(ManagedServerOutcome::Ready(info))
        );
        exit_live_child(server);
        let ManagedServerOutcome::Failed(failure) = server.current_outcome().unwrap() else {
            panic!("terminal receipt required")
        };
        assert_eq!(failure.execution_id, launch.id);
        assert_eq!(
            server.current_outcome(),
            Ok(ManagedServerOutcome::Failed(failure))
        );
    });
}

#[test]
fn replacement_retains_refused_and_timed_out_children_until_explicit_teardown() {
    let refusal = "shutdown refused: HTTP 409: live lifecycle occurrence owns the process (occurrenceID=busy)";
    for (status, body, expected) in [
        (
            "409 Conflict",
            r#"{"ok":false,"occurrenceID":"busy"}"#,
            StopReceipt::Refused {
                status: 409,
                detail: refusal.into(),
            },
        ),
        ("200 OK", r#"{"ok":true}"#, StopReceipt::DeadlineExpired),
    ] {
        let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
        with_live_child(listener.local_addr().unwrap().port(), |server, info, _| {
            let worker = respond_once(listener, http_response(status, body));
            let result =
                stop_with_timeout(server, StopPolicy::Replacement, Duration::ZERO).unwrap();
            assert_eq!(result, expected);
            let expected_error = if status == "409 Conflict" {
                refusal
            } else {
                "Managed backend shutdown deadline expired"
            };
            assert_eq!(result.require_clean(), Err(expected_error.into()));
            worker.join().unwrap();
            assert_eq!(
                observe_server_process(server)
                    .current_server_info()
                    .unwrap(),
                Some(info)
            );
            let forced =
                stop_with_timeout(server, StopPolicy::FailedStartup, Duration::ZERO).unwrap();
            assert!(matches!(
                forced,
                StopReceipt::Settled {
                    root: RootExit::Forced,
                    descendants_forced: false,
                    ..
                }
            ));
            assert_eq!(
                forced.require_clean(),
                Err("Managed backend required forced termination".into())
            );
        })
    }
}

#[test]
fn admitted_stop_requires_a_settled_application_receipt_and_successful_exit() {
    let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(
        listener.local_addr().unwrap().port(),
        |server, _, launch| {
            let input = server
                .state
                .lock()
                .unwrap()
                .sidecar
                .as_mut()
                .unwrap()
                .child
                .stdin
                .take()
                .unwrap();
            let launch = launch.clone();
            let worker = respond_once(listener, http_response("200 OK", r#"{"ok":true}"#));
            let exit = thread::spawn(move || {
                worker.join().unwrap();
                let settlement = serde_json::json!({
                    "schema_version": 1,
                    "process_occurrence_id": launch.id,
                    "source": "tauri-supervisor",
                    "reason": "restart",
                    "requested_at_ms": launch.started_at_ms,
                    "phase": "settled",
                });
                fs::write(&launch.shutdown_request_path, settlement.to_string()).unwrap();
                drop(input);
            });
            let receipt =
                stop_with_timeout(server, StopPolicy::Replacement, Duration::from_secs(5)).unwrap();
            assert!(
                matches!(receipt, StopReceipt::Settled { root: RootExit::Graceful, status, descendants_forced: false } if status.success())
            );
            assert_eq!(receipt.require_clean(), Ok(()));
            exit.join().unwrap();
        },
    );
}
