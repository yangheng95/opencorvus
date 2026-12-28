use super::*;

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
            // Let the probe receive real database evidence within budget, then delay
            // the post-probe ownership observation past the monotonic deadline.
            let error = delayed_owner_after_response(
                server,
                info,
                listener,
                r#"{"healthy":false,"databaseUnavailable":{"code":"SQLITE_IOERR_VNODE","message":"disk I/O error"}}"#,
            );
            assert_eq!(error.failure_kind, StartupFailureKind::DatabaseCorrupt);
            let error = error.detail;
            assert_eq!(error, format!(
                "managed backend did not become healthy within 0 seconds: database unavailable: SQLITE_IOERR_VNODE: disk I/O error\nsidecar log: {}",
                occurrence.sidecar_log_path.display()
            ));
        },
    );
}

fn delayed_owner_after_response(
    server: &Server,
    info: OverlayServerInfo,
    listener: TcpListener,
    body: &str,
) -> crate::supervisor::health::StartupHealthFailure {
    use std::io::{Read, Write};
    thread::scope(|scope| {
        scope.spawn(|| {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 1024];
            assert!(stream.read(&mut request).unwrap() > 0);
            let _owner = server.owner().unwrap();
            stream
                .write_all(http_response("200 OK", body).as_bytes())
                .unwrap();
            thread::sleep(Duration::from_millis(350));
        });
        server
            .wait_for_startup(
                info,
                Duration::from_millis(250),
                NativeLocale::default(),
                0,
                &mut |_| {},
            )
            .unwrap_err()
    })
}

#[test]
fn a_late_ownership_confirmation_cannot_admit_a_healthy_listener() {
    let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(listener.local_addr().unwrap().port(), |server, info, _| {
        let failure = delayed_owner_after_response(server, info, listener, r#"{"healthy":true}"#);
        assert_eq!(failure.failure_kind, StartupFailureKind::StartupTimeout);
    });
}

#[test]
fn a_stalled_health_response_is_bounded_by_the_remaining_startup_budget() {
    let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(listener.local_addr().unwrap().port(), |server, info, _| {
        // A listening socket with no responder keeps the transport waiting.
        let started = Instant::now();
        let failure = server
            .wait_for_startup(
                info,
                Duration::from_millis(100),
                NativeLocale::default(),
                0,
                &mut |_| {},
            )
            .unwrap_err();
        let elapsed = started.elapsed();
        assert_eq!(failure.failure_kind, StartupFailureKind::StartupTimeout);
        assert!(
            (Duration::from_millis(100)..Duration::from_millis(600)).contains(&elapsed),
            "{elapsed:?}"
        );
    });
}

#[test]
fn a_listener_arriving_after_the_stage_deadline_cannot_restart_readiness() {
    with_live_child(7878, |server, info, launch| {
        let path = launch.startup_receipt_path();
        let listening = fs::read(&path).unwrap();
        publish_starting(launch, "opening_db", None, 1);
        let failure = server
            .wait_for_startup(
                info,
                Duration::from_millis(80),
                NativeLocale::default(),
                0,
                &mut |_| {
                    thread::sleep(Duration::from_millis(100));
                    fs::write(&path, &listening).unwrap();
                },
            )
            .unwrap_err();
        assert_eq!(failure.failure_kind, StartupFailureKind::StartupTimeout);
        assert!(failure
            .detail
            .starts_with("startup receipt deadline expired"));
    });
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
                assert_eq!(acknowledged(launch, &info), Ok(None));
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
fn startup_failure_survives_child_exit_during_migration() {
    with_live_child(7878, |server, info, launch| {
        publish_starting(launch, "backing_up", None, 1);
        let error = wait_for_server_health_with_progress(
            server,
            info,
            Duration::from_secs(1),
            Duration::from_millis(600),
            Duration::from_secs(2),
            NativeLocale::EnUs,
            42,
            &mut |_| {
                fs::write(
                    launch.startup_receipt_path(),
                    serde_json::json!({
                        "schemaVersion": 1, "occurrenceID": launch.id, "outcome": "failed",
                        "error": "locked during backup", "errorCode": "SQLITE_BUSY"
                    })
                    .to_string(),
                )
                .unwrap();
                exit_live_child(server);
            },
        )
        .unwrap_err();
        assert_eq!(error.failure_kind, StartupFailureKind::DatabaseLocked);
        assert_eq!(error.detail, format!(
            "Managed backend startup failed: locked during backup\nerrorCode: SQLITE_BUSY\nsidecar log: {}",
            launch.sidecar_log_path.display()
        ));
    });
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
            "DATABASE_ARCHIVE_PENDING",
            DatabaseMigrationBlocked,
            "databaseMigrationBlocked",
        ),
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
        assert_eq!(
            acknowledged(launch, &info),
            Ok(Some(([127, 0, 0, 1], info.port).into()))
        );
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
fn receipt_requires_one_unambiguous_terminal_fact() {
    with_live_child(7878, |_, info, launch| {
        for (mut fact, diagnostic) in [
            (
                serde_json::json!({"outcome":"listening", "pid":info.pid, "url":info.url, "error":null}),
                "unknown field `error`",
            ),
            (
                serde_json::json!({"outcome":"failed", "error":"busy", "url":info.url}),
                "unknown field `url`",
            ),
            (
                serde_json::json!({"outcome":"failed", "error":"busy", "pid":info.pid}),
                "unknown field `pid`",
            ),
            (
                serde_json::json!({"outcome":"failed", "error":" \t"}),
                "failure message must be nonblank",
            ),
        ] {
            fact["schemaVersion"] = 1.into();
            fact["occurrenceID"] = launch.id.clone().into();
            fs::write(launch.startup_receipt_path(), fact.to_string()).unwrap();
            let error = acknowledged(launch, &info).unwrap_err();
            assert!(
                error.starts_with(&format!("Invalid startup receipt: {diagnostic}")),
                "{error}"
            );
        }
    });
}

#[test]
fn receipt_binds_launch_pid_and_origin_before_probing() {
    with_live_child(7878, |_, info, launch| {
        assert_eq!(
            acknowledged(launch, &info),
            Ok(Some(([127, 0, 0, 1], info.port).into()))
        );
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
fn kernel_assigned_listener_is_persisted_before_health_and_admission() {
    for (bind, host) in [
        (LOCAL_SERVER_HOST, "127.0.0.1"),
        (LOCAL_SERVER_HOST, "localhost"),
        ("::1", "[::1]"),
    ] {
        with_live_child(0, |server, info, launch| {
            server.owner().unwrap().port = None;
            write_managed_process_occurrence(launch, "launching", None, None, None, None, None)
                .unwrap();
            let listener = TcpListener::bind((bind, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let url = format!("http://{host}:{port}");
            let receipt = serde_json::json!({
                "schemaVersion": 1, "occurrenceID": launch.id, "outcome": "listening",
                "pid": info.pid, "url": url
            });
            fs::write(launch.startup_receipt_path(), receipt.to_string()).unwrap();
            let worker = respond_once(listener, http_response("200 OK", r#"{"healthy":true}"#));
            let ready = wait_for_server_health(server, info, Duration::from_secs(3)).unwrap();
            worker.join().unwrap();
            assert_eq!((&ready.url, ready.port), (&url, port));
            let evidence: serde_json::Value =
                serde_json::from_slice(&fs::read(&launch.path).unwrap()).unwrap();
            assert_eq!(evidence["state"], "running");
            assert_eq!(evidence["port"], port);
            let outcome = ManagedServerOutcome::Ready(ready);
            server.record_attempt(&outcome).unwrap();
            assert_eq!(server.current_outcome().unwrap(), outcome);
        });
    }
}

#[test]
fn unbound_launch_requires_exact_loopback_origin_and_positive_port() {
    with_live_child(0, |server, info, launch| {
        server.owner().unwrap().port = None;
        for url in [
            "http://127.0.0.1:0",
            "http://localhost:65536",
            "http://external:9000",
            "http://127.0.0.1:1234/path",
            "http://user@localhost:1234",
            "http://[::1]:-1",
        ] {
            let receipt = serde_json::json!({
                "schemaVersion": 1, "occurrenceID": launch.id, "outcome": "listening",
                "pid": info.pid, "url": url
            });
            fs::write(launch.startup_receipt_path(), receipt.to_string()).unwrap();
            let error =
                wait_for_server_health(server, info.clone(), Duration::from_secs(1)).unwrap_err();
            assert!(error.starts_with("Startup receipt endpoint mismatch"));
        }
    });
}

#[test]
fn blank_startup_diagnostics_serialize_as_a_minimal_health_failure() {
    use crate::lifecycle::start_configured_server;
    with_live_child(7878, |server, info, launch| {
        let receipt = serde_json::json!({
            "schemaVersion":1, "occurrenceID":launch.id, "outcome":"failed",
            "error":"startup failed", "errorCode":"  ", "databasePath":"", "backupPath":"\t"
        });
        fs::write(launch.startup_receipt_path(), receipt.to_string()).unwrap();
        let outcome = start_configured_server(
            server,
            Ok(None),
            |_| Ok(info.clone()),
            |_| Ok("overlay-startup.log".into()),
        )
        .unwrap();
        let ManagedServerOutcome::Failed(failure) = outcome else {
            panic!("expected a health failure")
        };
        assert_eq!(
            serde_json::to_value(failure.details().unwrap()).unwrap(),
            serde_json::json!({"failureKind":"other"})
        );
        assert_eq!(
            acknowledged(launch, &info),
            Err("Managed backend startup failed: startup failed".into())
        );
    });
}
