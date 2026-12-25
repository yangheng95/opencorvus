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
    sync::Mutex,
    thread,
    time::{Duration, Instant},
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

fn publish_starting(
    launch: &ManagedProcessOccurrence,
    stage: &str,
    current: Option<u32>,
    updated: u64,
) {
    let mut receipt = serde_json::json!({
        "schemaVersion": 1, "occurrenceID": launch.id, "outcome": "starting",
        "stage": stage, "updatedAtMs": updated
    });
    if let Some(version) = current {
        receipt["fromVersion"] = 20.into();
        receipt["toVersion"] = 26.into();
        receipt["currentVersion"] = version.into();
    }
    fs::write(launch.startup_receipt_path(), receipt.to_string()).unwrap();
}

#[test]
fn migration_heartbeats_extend_readiness_and_report_localized_steps_until_listening() {
    for (locale, backup, upgrade) in [
        (
            NativeLocale::EnUs,
            "Backing up database…",
            "Upgrading database (v20 → v26, applying v21)…",
        ),
        (
            NativeLocale::ZhCn,
            "正在备份数据库…",
            "正在升级数据库（v20 → v26，正在应用 v21）…",
        ),
    ] {
        let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
        with_live_child(
            listener.local_addr().unwrap().port(),
            |server, info, launch| {
                let path = launch.startup_receipt_path();
                let listening = fs::read(&path).unwrap();
                publish_starting(launch, "backing_up", None, 1);
                assert_eq!(acknowledged(launch, &info), Ok(false));
                let worker = respond_once(listener, http_response("200 OK", r#"{"healthy":true}"#));
                let mut events = Vec::new();
                let base = Duration::from_millis(25);
                let started = Instant::now();
                let ready = wait_for_server_health_with_progress(
                    server,
                    info.clone(),
                    base,
                    Duration::from_secs(2),
                    Duration::from_secs(4),
                    locale,
                    4096,
                    &mut |progress| {
                        events.push(progress);
                        // Advance only once the previous receipt has really been observed.
                        match events.len() {
                            1 => publish_starting(launch, "migrating", Some(21), 2),
                            2 => publish_starting(launch, "migrating", Some(22), 2),
                            3 => publish_starting(launch, "migrating", Some(22), 3),
                            _ => fs::write(&path, &listening).unwrap(),
                        }
                    },
                )
                .unwrap();
                worker.join().unwrap();
                assert_eq!(ready, info);
                assert!(started.elapsed() > base);
                assert_eq!(events.len(), 4);
                assert_eq!(
                    events[0],
                    StartupProgress::runtime_stage(4096, "backing_up", backup)
                );
                assert_eq!(
                    serde_json::to_value(&events[1]).unwrap(),
                    serde_json::json!({
                        "phase": "migrating", "completedBytes": 4096, "totalBytes": 4096,
                        "message": upgrade, "fromVersion": 20, "toVersion": 26, "currentVersion": 21
                    })
                );
                assert_eq!(events[2].message, upgrade.replace("v21", "v22"));
                assert_eq!(events[3], events[2]);
            },
        );
    }
}

#[test]
fn configured_startup_forwards_health_progress_in_the_saved_locale() {
    use crate::{
        lifecycle::start_configured_server_with_progress, payload::embedded_payload_total_bytes,
        settings::settings_tests::overlay_test_settings,
    };
    let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(
        listener.local_addr().unwrap().port(),
        |server, info, launch| {
            let mut settings = overlay_test_settings();
            settings.auto_server = true;
            settings.locale = NativeLocale::ZhCn;
            let path = launch.startup_receipt_path();
            let listening = fs::read(&path).unwrap();
            let worker = respond_once(listener, http_response("200 OK", r#"{"healthy":true}"#));
            let mut events = Vec::new();
            let outcome = start_configured_server_with_progress(
                server,
                Ok(Some(settings)),
                |_, report| {
                    report(StartupProgress::starting(
                        embedded_payload_total_bytes(),
                        NativeLocale::ZhCn,
                    ));
                    publish_starting(launch, "preparing_runtime", None, 1);
                    Ok(info.clone())
                },
                |_| Ok(launch.sidecar_log_path.clone()),
                Some(&mut |progress| {
                    if progress.phase == "preparing_runtime" {
                        fs::write(&path, &listening).unwrap();
                    }
                    events.push(serde_json::to_value(progress).unwrap());
                }),
            )
            .unwrap();
            assert_eq!(outcome, ManagedServerOutcome::Ready(info));
            worker.join().unwrap();
            let total = embedded_payload_total_bytes();
            assert_eq!(events[0]["phase"], "starting");
            assert_eq!(
                events[1],
                serde_json::json!({
                    "phase": "preparing_runtime", "message": "正在准备后端服务…",
                    "completedBytes": total, "totalBytes": total
                })
            );
        },
    );
}

#[test]
fn startup_deadlines_bound_idle_stages_and_continuous_progress() {
    let base = Duration::from_millis(40);
    let stage_limit = Duration::from_millis(180);
    let total_limit = Duration::from_millis(360);
    for (stage, active, expected_wait) in [
        ("opening_db", false, base),
        ("preparing_runtime", false, base),
        ("reconciling_schema", false, stage_limit),
        ("verifying", false, stage_limit),
        ("migrating", true, total_limit),
    ] {
        with_live_child(7878, |server, info, launch| {
            publish_starting(launch, stage, None, 1);
            let mut observed = Vec::new();
            let started = Instant::now();
            let error = wait_for_server_health_with_progress(
                server,
                info,
                base,
                stage_limit,
                total_limit,
                NativeLocale::EnUs,
                42,
                &mut |progress| {
                    observed.push(progress.phase);
                    if active && observed.len() <= 8 {
                        publish_starting(launch, stage, None, observed.len() as u64 + 1);
                    }
                },
            )
            .unwrap_err();
            let elapsed = started.elapsed();
            assert_eq!(error.failure_kind, StartupFailureKind::StartupTimeout);
            assert_eq!(
                error.detail,
                format!(
                    "startup receipt deadline expired for {}\nsidecar log: {}",
                    launch.id,
                    launch.sidecar_log_path.display()
                )
            );
            assert!(
                elapsed >= expected_wait && elapsed < expected_wait + Duration::from_millis(400),
                "{stage}: {elapsed:?}"
            );
            if active {
                assert!(observed.len() >= 2);
            } else {
                assert_eq!(observed, [stage]);
            }
        });
    }
}

#[test]
fn failure_during_backup_reports_structured_diagnostics_immediately() {
    with_live_child(7878, |server, info, launch| {
        publish_starting(launch, "backing_up", None, 1);
        let failed = serde_json::json!({
            "schemaVersion": 1, "occurrenceID": launch.id, "outcome": "failed",
            "error": "database is busy", "errorCode": "SQLITE_BUSY",
            "databasePath": "data/history.db", "backupPath": "migration-backups/history.sqlite"
        });
        let started = Instant::now();
        let error = wait_for_server_health_with_progress(
            server,
            info.clone(),
            Duration::from_secs(1),
            Duration::from_secs(5),
            Duration::from_secs(10),
            NativeLocale::ZhCn,
            42,
            &mut |progress| {
                assert_eq!(progress.phase, "backing_up");
                fs::write(launch.startup_receipt_path(), failed.to_string()).unwrap();
            },
        )
        .unwrap_err();
        let expected = concat!(
            "Managed backend startup failed: database is busy\nerrorCode: SQLITE_BUSY",
            "\ndatabasePath: data/history.db\nbackupPath: migration-backups/history.sqlite"
        );
        assert_eq!(error.failure_kind, StartupFailureKind::DatabaseLocked);
        assert_eq!(
            error.detail,
            format!(
                "{expected}\nsidecar log: {}",
                launch.sidecar_log_path.display()
            )
        );
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(acknowledged(launch, &info), Err(expected.into()));
    });
}

#[test]
fn startup_receipts_carry_database_failures_through_outcome_and_terminal_progress() {
    use crate::lifecycle::{start_configured_server, terminal_progress};
    use StartupFailureKind::*;

    for (code, kind, wire_kind) in [
        (
            "SCHEMA_VERSION_AHEAD",
            DatabaseVersionAhead,
            "databaseVersionAhead",
        ),
        ("SQLITE_BUSY", DatabaseLocked, "databaseLocked"),
        (
            "SQLITE_LOCKED_SHAREDCACHE",
            DatabaseLocked,
            "databaseLocked",
        ),
        ("DATABASE_BUSY_LOCKED", DatabaseLocked, "databaseLocked"),
        (
            "SCHEMA_MIGRATION_REQUIRED",
            DatabaseMigrationBlocked,
            "databaseMigrationBlocked",
        ),
        (
            "SCHEMA_BASELINE_REQUIRED",
            DatabaseMigrationBlocked,
            "databaseMigrationBlocked",
        ),
        (
            "SCHEMA_MIGRATION_FAILED",
            DatabaseMigrationBlocked,
            "databaseMigrationBlocked",
        ),
        (
            "DATA_INTEGRITY_ERROR",
            DatabaseMigrationBlocked,
            "databaseMigrationBlocked",
        ),
        (
            "DATA_MIGRATION_REQUIRED",
            DatabaseMigrationBlocked,
            "databaseMigrationBlocked",
        ),
        ("SQLITE_CORRUPT", DatabaseCorrupt, "databaseCorrupt"),
        ("SQLITE_NOTADB", DatabaseCorrupt, "databaseCorrupt"),
        ("SQLITE_IOERR_READ", DatabaseCorrupt, "databaseCorrupt"),
        ("SQLITE_CANTOPEN", DatabaseCorrupt, "databaseCorrupt"),
        ("SQLITE_CANTOPEN_ISDIR", DatabaseCorrupt, "databaseCorrupt"),
        ("SQLITE_READONLY", DatabaseCorrupt, "databaseCorrupt"),
        (
            "SQLITE_READONLY_DBMOVED",
            DatabaseCorrupt,
            "databaseCorrupt",
        ),
        ("SQLITE_FULL", DatabaseCorrupt, "databaseCorrupt"),
        ("UNCLASSIFIED", Other, "other"),
    ] {
        with_live_child(7878, |server, info, launch| {
            let database = "data/opencorvus.db";
            let backup = "data/migration-backups/opencorvus.db.v20-to-v26.sqlite";
            let receipt = serde_json::json!({
                "schemaVersion": 1, "occurrenceID": launch.id, "outcome": "failed",
                "error": "startup failed", "errorCode": code,
                "databasePath": database, "backupPath": backup,
            });
            fs::write(launch.startup_receipt_path(), receipt.to_string()).unwrap();
            if kind == DatabaseVersionAhead {
                exit_live_child(server);
            }
            let outcome = start_configured_server(
                server,
                Ok(None),
                |_| Ok(info),
                |_| Ok("overlay-startup.log".into()),
            )
            .unwrap();
            let ManagedServerOutcome::Failed(failure) = &outcome else {
                panic!("expected a failure for {code}")
            };
            let progress = terminal_progress(&outcome, NativeLocale::EnUs, 11, 11);
            assert_eq!(failure.details().unwrap().failure_kind, Some(kind));
            assert_eq!(&progress.failure, failure.details().unwrap());
            let outcome = serde_json::to_value(&outcome).unwrap();
            let event = serde_json::to_value(progress).unwrap();
            assert_eq!(outcome["value"]["stage"], "health");
            assert_eq!(event["phase"], "failed");
            for payload in [&outcome["value"], &event] {
                assert_eq!(payload["failureKind"], wire_kind);
                assert_eq!(payload["errorCode"], code);
                assert_eq!(payload["databasePath"], database);
                assert_eq!(payload["backupPath"], backup);
                assert_eq!(payload["logPath"], "overlay-startup.log");
            }
        });
    }
}

#[cfg(windows)]
#[test]
fn transient_sharing_violation_on_startup_receipt_retries_until_readable() {
    use std::os::windows::fs::OpenOptionsExt;

    with_live_child(7878, |_, info, launch| {
        let receipt_path = launch.startup_receipt_path();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&receipt_path)
            .unwrap();
        let releaser = thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            drop(lock);
        });
        assert_eq!(acknowledged(launch, &info), Ok(true));
        releaser.join().unwrap();
    });
}

#[test]
fn process_exit_ends_the_active_migration_wait() {
    with_live_child(7878, |server, info, launch| {
        publish_starting(launch, "verifying", None, 1);
        let error = wait_for_server_health_with_progress(
            server,
            info,
            Duration::from_secs(1),
            Duration::from_secs(5),
            Duration::from_secs(10),
            NativeLocale::EnUs,
            42,
            &mut |_| exit_live_child(server),
        )
        .unwrap_err();
        assert_eq!(error.failure_kind, StartupFailureKind::Other);
        assert!(error.detail.starts_with("managed backend exited:"));
        let evidence: serde_json::Value =
            serde_json::from_slice(&fs::read(&launch.path).unwrap()).unwrap();
        assert_eq!(evidence["state"], "early_exit");
        assert_eq!(evidence["exit_code"], 0);
    });
}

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
