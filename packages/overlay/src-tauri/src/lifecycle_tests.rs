use super::*;

#[test]
fn startup_log_rotates_the_full_generation_before_appending() {
    let dir = tempfile::tempdir().unwrap();
    let previous = dir.path().join("overlay-startup.prev.log");
    let current = dir.path().join("overlay-startup.log");
    fs::write(&previous, b"older generation").unwrap();
    let full = vec![b'x'; OVERLAY_STARTUP_LOG_MAX_BYTES as usize];
    fs::write(&current, &full).unwrap();
    let log = append_overlay_startup_diagnostic(dir.path(), "new failure").unwrap();
    assert_eq!(log, current);
    assert_eq!(fs::read(previous).unwrap(), full);
    let entry = fs::read_to_string(log).unwrap();
    assert_eq!(entry.split_once("] ").unwrap().1, "new failure\n\n");
}

#[test]
fn database_archive_preserves_the_complete_file_set_and_its_contents() {
    let data = tempfile::tempdir().unwrap();
    let names = [
        "opencorvus.db",
        "opencorvus.db-wal",
        "opencorvus.db-shm",
        "opencorvus.db-journal",
    ];
    for (i, name) in names.iter().enumerate() {
        fs::write(data.path().join(name), [i as u8, 0, 255]).unwrap();
    }
    let receipt = archive_database_files(data.path(), 1).unwrap();
    let dir = Path::new(&receipt.archive_dir);
    let root = data.path().join("recovery-backups");
    assert_eq!(dir.parent().unwrap(), root);
    let stamp = dir
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .strip_prefix("opencorvus.db.archived.")
        .unwrap();
    assert!(stamp.parse::<u128>().unwrap() > 0);
    assert_eq!(receipt.moved_files, names);
    for (i, name) in names.iter().enumerate() {
        assert_eq!(fs::read(dir.join(name)).unwrap(), [i as u8, 0, 255]);
    }
    let inventory: Vec<_> = fs::read_dir(data.path())
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(inventory, [root]);
    assert_eq!(
        archive_database_files(data.path(), 1),
        Err("No database file found to archive".into())
    );
}

#[cfg(windows)]
#[test]
fn locked_sidecar_reports_ownership_conflict_before_any_move() {
    use std::os::windows::fs::OpenOptionsExt;

    let data = tempfile::tempdir().unwrap();
    let db = data.path().join("opencorvus.db");
    let wal = data.path().join("opencorvus.db-wal");
    fs::write(&db, b"original database").unwrap();
    fs::write(&wal, b"committed frames").unwrap();
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&wal)
        .unwrap();
    let error = archive_database_files(data.path(), 1).unwrap_err();
    assert!(error.starts_with("database_ownership_conflict: opencorvus.db-wal:"));
    drop(lock);
    assert_eq!(fs::read(&db).unwrap(), b"original database");
    assert_eq!(fs::read(&wal).unwrap(), b"committed frames");
    assert_eq!(
        archive_database_files(data.path(), 1).unwrap().moved_files,
        ["opencorvus.db", "opencorvus.db-wal"]
    );
}

#[test]
fn database_archival_is_bound_to_the_current_recoverable_attempt() {
    let snapshot = StartupSnapshot::default();
    for kind in [
        StartupFailureKind::DatabaseMigrationBlocked,
        StartupFailureKind::DatabaseCorrupt,
    ] {
        let id = snapshot.begin(None).unwrap();
        let outcome = ManagedServerOutcome::Failed(ManagedStartupFailure {
            execution_id: id.to_string(),
            stage: StartupStage::HealthFailure(StartupFailureDetails {
                failure_kind: Some(kind),
                ..Default::default()
            }),
            detail: "Database unavailable".into(),
            log_path: None,
            recovery: StartupRecovery::Stopped,
        });
        let progress = terminal_progress(&outcome, NativeLocale::EnUs, 10, 10);
        snapshot.publish(id, progress, Some(&outcome)).unwrap();
        assert_eq!(snapshot.require_archive_attempt(id), Ok(()));
        snapshot.begin(Some(id)).unwrap();
        assert_eq!(
            snapshot.require_archive_attempt(id),
            Err("Startup attempt superseded".into())
        );
    }
}

#[test]
fn startup_failure_diagnostic_exposes_log_write_failure() {
    let outcome = start_configured_server(
        &Server::default(),
        Err("path resolution failed".into()),
        |_| unreachable!(),
        |_| Err("app_log_dir unavailable".into()),
    )
    .unwrap();
    let ManagedServerOutcome::Failed(failure) = outcome else {
        panic!("expected failure")
    };
    assert_eq!(failure.stage, StartupStage::Settings);
    assert_eq!(failure.recovery, StartupRecovery::NotRequired);
    assert_eq!(
        failure.detail,
        "path resolution failed\noverlay diagnostic log unavailable: app_log_dir unavailable"
    );
}

#[test]
fn startup_failure_receipt_projects_localized_stage_log_and_recovery() {
    let server = Server::default();
    let result = start_configured_server(
        &server,
        Ok(None),
        |stage| {
            *stage = StartupStage::Spawn;
            Err("OS error 2".into())
        },
        |_| Ok("startup.log".into()),
    )
    .unwrap();
    let payload = serde_json::to_value(&result).unwrap();
    assert_eq!(payload["kind"], "failed");
    assert_eq!(payload["value"]["stage"], "spawn");
    assert_eq!(payload["value"]["recovery"]["kind"], "notRequired");
    assert_eq!(payload["value"]["logPath"], "startup.log");
    let zh = terminal_progress(&result, NativeLocale::ZhCn, 23, 34);
    assert_eq!(
        zh.message,
        "无法启动后端进程\n\nOS error 2\n\n桌面端诊断日志: startup.log"
    );
    let en = terminal_progress(&result, NativeLocale::EnUs, 23, 34);
    assert_eq!(
        en.message,
        "Cannot start the backend process\n\nOS error 2\n\nOverlay diagnostic log: startup.log"
    );
}

#[test]
fn startup_attempt_retires_predecessor_and_its_late_publications() {
    let snapshot = StartupSnapshot::default();
    let previous = snapshot.begin(None).unwrap();
    snapshot
        .publish(
            previous,
            StartupProgress::ready(10, "ready"),
            Some(&ManagedServerOutcome::External),
        )
        .unwrap();
    let current = snapshot.begin(None).unwrap();
    assert_eq!(
        snapshot.read(previous).err().as_deref(),
        Some("Startup attempt superseded")
    );
    assert_eq!(
        snapshot
            .read(current)
            .unwrap()
            .map(|e| e.generation)
            .unwrap_or(0),
        0
    );
    snapshot
        .publish(
            current,
            StartupProgress::starting(10, NativeLocale::EnUs),
            None,
        )
        .unwrap();
    snapshot
        .publish(previous, StartupProgress::ready(10, "late"), None)
        .unwrap();
    let event = snapshot.read(current).unwrap().unwrap();
    assert_eq!(
        (
            event.attempt_id,
            event.generation,
            event.progress.phase.as_str()
        ),
        (current, 1, "starting")
    );
    let ready = snapshot
        .publish(
            current,
            StartupProgress::ready(10, "current"),
            Some(&ManagedServerOutcome::External),
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::to_value(snapshot.read(current).unwrap()).unwrap(),
        serde_json::to_value(ready).unwrap()
    );
    assert_eq!(
        snapshot.begin(Some(previous)),
        Err("Startup retry belongs to a retired document".into())
    );
    let retry = snapshot.begin(Some(current)).unwrap();
    let event = snapshot
        .publish(retry, StartupProgress::failed(0, 10, "failed", None), None)
        .unwrap()
        .unwrap();
    assert_eq!(
        (
            event.attempt_id,
            event.generation,
            event.progress.phase.as_str()
        ),
        (retry, 1, "failed")
    );
}

#[test]
fn health_failure_publishes_one_receipt_to_startup_and_readers() {
    let server = Server::default();
    let outcome = start_configured_server(
        &server,
        Ok(None),
        |_| {
            Ok(OverlayServerInfo {
                url: "http://127.0.0.1:7878".into(),
                port: 7878,
                pid: 42,
                occurrence_id: "launch-42".into(),
                sidecar_log_path: None,
            })
        },
        |_| Ok("startup.log".into()),
    )
    .unwrap();
    let snapshot = StartupSnapshot::default();
    let id = snapshot.begin(None).unwrap();
    let event = serde_json::to_value(
        snapshot
            .publish(
                id,
                terminal_progress(&outcome, NativeLocale::EnUs, 100, 100),
                Some(&outcome),
            )
            .unwrap(),
    )
    .unwrap();
    assert_eq!(event["attemptId"], id);
    assert_eq!(event["phase"], "failed");
    assert_eq!(
        event["outcome"],
        serde_json::to_value(server.current_outcome().unwrap()).unwrap()
    );
    assert_eq!(event["outcome"]["value"]["stage"], "health");
    assert_eq!(event["outcome"]["value"]["recovery"]["kind"], "stopped");
}

#[test]
fn archive_resumes_after_interruption_between_move_and_receipt() {
    let data = tempfile::tempdir().unwrap();
    let root = recovery_root(data.path()).unwrap();
    let dir = create_archive_dir(&root).unwrap();
    let db = data.path().join("opencorvus.db");
    let wal = data.path().join("opencorvus.db-wal");
    fs::write(&db, b"db").unwrap();
    fs::write(&wal, b"frames").unwrap();
    let progress = ArchiveProgress {
        attempt_id: 42,
        directory: dir.file_name().unwrap().to_str().unwrap().into(),
        files: vec!["opencorvus.db".into(), "opencorvus.db-wal".into()],
        identities: [&db, &wal]
            .into_iter()
            .map(|p| ArchiveFileIdentity::read(&fs::File::open(p).unwrap()).unwrap())
            .collect(),
        moved_files: Vec::new(),
    };
    progress.persist(&root).unwrap();
    fs::rename(wal, dir.join("opencorvus.db-wal")).unwrap();
    let result = archive_database_files(data.path(), 43).unwrap();
    assert_eq!(Path::new(&result.archive_dir), dir);
    let receipt: ArchiveProgress =
        serde_json::from_slice(&fs::read(dir.join("receipt.json")).unwrap()).unwrap();
    assert_eq!(receipt.attempt_id, 42);
    assert_eq!(receipt.moved_files, progress.files);
}

#[test]
fn independent_sqlite_writer_excludes_archive_and_committed_data_reopens() {
    use std::{
        io::{BufRead, BufReader},
        process::{Command, Stdio},
    };
    let data = tempfile::tempdir().unwrap();
    let mut client=Command::new("bun").current_dir(data.path())
        .args(["-e",r#"
            import { Database } from "bun:sqlite"
            const db = new Database("opencorvus.db")
            db.exec("PRAGMA journal_mode=WAL; CREATE TABLE evidence(v); INSERT INTO evidence VALUES (41); BEGIN IMMEDIATE; INSERT INTO evidence VALUES (42)")
            console.log("writing")
            await Bun.stdin.text()
            db.exec("ROLLBACK")
            db.close()
        "#]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut ready = String::new();
    BufReader::new(client.stdout.take().unwrap())
        .read_line(&mut ready)
        .unwrap();
    assert_eq!(ready.trim(), "writing");
    let conflict = archive_database_files(data.path(), 4);
    drop(client.stdin.take());
    assert!(client.wait().unwrap().success());
    assert!(conflict
        .unwrap_err()
        .starts_with("database_ownership_conflict:"));
    let archived = archive_database_files(data.path(), 5).unwrap();
    let check = Command::new("bun")
        .current_dir(&archived.archive_dir)
        .args([
            "-e",
            r#"
            import { Database } from "bun:sqlite"
            const db = new Database("opencorvus.db",{readonly:true})
            console.log(db.query("SELECT sum(v) AS total FROM evidence").get().total)
            db.close()
        "#,
        ])
        .output()
        .unwrap();
    assert!(
        check.status.success(),
        "{}",
        String::from_utf8_lossy(&check.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&check.stdout).trim(), "41");
}
