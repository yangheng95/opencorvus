use super::*;

#[test]
fn managed_backend_process_observation_returns_terminal_exit_evidence() {
    let root = unique_sidecar_test_dir("oc-sidecar-terminal-observation");
    std::fs::create_dir_all(&root).expect("test root should be created");
    let log_path = root.join("sidecar.log");
    std::fs::write(&log_path, "backend startup failure detail\n")
        .expect("captured startup output should be written");

    let mut child = Sidecar::spawn(
        Command::new(std::env::current_exe().unwrap()).arg("--help"),
        None,
        false,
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
        ManagedBackendProcessObservation::Launching(info)
        | ManagedBackendProcessObservation::Running(info) => {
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
                    (&terminal.execution_id, &terminal.stage),
                    (&launch.id, &StartupStage::Health)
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
        (
            "401 Unauthorized",
            r#"{"name":"UnauthorizedError","data":{"message":"private diagnostic"}}"#,
            StopReceipt::Refused {
                status: 401,
                detail: "shutdown refused: HTTP 401: unauthorized".into(),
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
            let expected_error = match &expected {
                StopReceipt::Refused { detail, .. } => detail.as_str(),
                _ => "Managed backend shutdown deadline expired",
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
fn late_exit_is_settled_after_the_replacement_deadline() {
    let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(listener.local_addr().unwrap().port(), |server, _, _| {
        let input = server
            .owner()
            .unwrap()
            .sidecar
            .as_mut()
            .unwrap()
            .child
            .stdin
            .take()
            .unwrap();
        let worker = respond_once(listener, http_response("200 OK", r#"{"ok":true}"#));
        let exit = thread::spawn(move || {
            worker.join().unwrap();
            thread::sleep(Duration::from_millis(60));
            drop(input);
        });
        let receipt = stop_with_timeout(server, StopPolicy::Replacement, Duration::from_millis(10));
        exit.join().unwrap();
        assert_eq!(receipt, Ok(StopReceipt::DeadlineExpired));
        exit_live_child(server);
        let settled = stop_with_timeout(server, StopPolicy::Replacement, Duration::ZERO).unwrap();
        assert!(matches!(settled, StopReceipt::Settled {
            root: RootExit::AlreadyExited, status, descendants_forced: false
        } if status.success()));
    });
}

#[test]
fn admitted_stop_requires_a_settled_application_receipt_and_successful_exit() {
    for (bind, host) in [(LOCAL_SERVER_HOST, "127.0.0.1"), ("::1", "[::1]")] {
        let listener = TcpListener::bind((bind, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        with_live_child(0, |server, info, launch| {
            server.owner().unwrap().port = None;
            write_managed_process_occurrence(launch, "launching", None, None, None, None, None)
                .unwrap();
            let url = format!("http://{host}:{}", address.port());
            let receipt = serde_json::json!({
                "schemaVersion": 1, "occurrenceID": launch.id, "outcome": "listening",
                "pid": info.pid, "url": url
            });
            fs::write(launch.startup_receipt_path(), receipt.to_string()).unwrap();
            let health = respond_once(
                listener.try_clone().unwrap(),
                http_response("200 OK", r#"{"healthy":true}"#),
            );
            let ready = wait_for_server_health(server, info, Duration::from_secs(3)).unwrap();
            health.join().unwrap();
            assert_eq!(ready.url, url);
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
        });
    }
}

#[test]
fn malformed_shutdown_retains_only_evidence_and_retries_original_exit() {
    with_live_child(43317, |server, _, launch| {
        fs::write(&launch.shutdown_request_path, "{").unwrap();
        exit_live_child(server);
        let ManagedBackendProcessObservation::Terminal(failure) = observe_server_process(server)
        else {
            panic!("expected terminal observation")
        };
        assert!(failure.message.contains("terminal_evidence_pending"));
        let lease_path = launch
            .sidecar_log_path
            .parent()
            .unwrap()
            .join(".opencorvus-sidecar-leases/sidecar-test.lock");
        let lease = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(lease_path)
            .unwrap();
        lease
            .try_lock()
            .expect("retired payload admits an exclusive lease");
        fs::remove_file(&launch.shutdown_request_path).unwrap();
        assert!(matches!(
            observe_server_process(server),
            ManagedBackendProcessObservation::Inactive
        ));
        let receipt: serde_json::Value =
            serde_json::from_slice(&fs::read(&launch.path).unwrap()).unwrap();
        assert_eq!(receipt["state"], "early_exit");
    })
}

#[test]
fn clean_prepublication_exit_preserves_v2_shutdown_evidence_without_a_listener() {
    with_live_child(0, |server, _, launch| {
        server.owner().unwrap().port = None;
        write_managed_process_occurrence(launch, "launching", None, None, None, None, None)
            .unwrap();
        let settlement = serde_json::json!({
            "schema_version": 1, "process_occurrence_id": launch.id,
            "source": "managed-parent-watchdog", "reason": "parent exited",
            "requested_at_ms": launch.started_at_ms, "phase": "settled",
        });
        fs::write(&launch.shutdown_request_path, settlement.to_string()).unwrap();
        exit_live_child(server);
        assert!(matches!(
            observe_server_process(server),
            ManagedBackendProcessObservation::Terminal(_)
        ));
        let evidence: serde_json::Value =
            serde_json::from_slice(&fs::read(&launch.path).unwrap()).unwrap();
        assert_eq!(evidence["schema_version"], 2);
        assert_eq!(evidence["state"], "shutdown_failed");
        assert_eq!(evidence["port"], serde_json::Value::Null);
        assert_eq!(evidence["exit_code"], 0);
        assert_eq!(evidence["shutdown_source"], "managed-parent-watchdog");
        assert_eq!(evidence["shutdown_reason"], "parent exited");
        assert!(evidence["terminal_at_ms"].as_u64().unwrap() > 0);
    });
}

#[test]
fn failed_prebind_launch_retires_only_its_owned_tree() {
    with_live_child(0, |server, _, launch| {
        server.owner().unwrap().port = None;
        assert!(matches!(
            observe_server_process(server),
            ManagedBackendProcessObservation::Launching(_)
        ));
        assert_eq!(
            server.rollback_startup("other").unwrap_err(),
            "Managed backend changed before startup rollback"
        );
        assert!(matches!(
            server.rollback_startup(&launch.id).unwrap(),
            StopReceipt::Settled {
                root: RootExit::Forced,
                ..
            }
        ));
        let evidence: serde_json::Value =
            serde_json::from_slice(&fs::read(&launch.path).unwrap()).unwrap();
        assert_eq!(evidence["state"], "forced_exit");
        assert_eq!(evidence["port"], serde_json::Value::Null);
        assert_eq!(evidence["process_occurrence_id"], launch.id);
    });
}
