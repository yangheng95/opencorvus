use super::*;
use std::sync::{mpsc, TryLockError};

const OBSERVATION_TIMEOUT: Duration = Duration::from_secs(5);

#[test]
fn startup_worker_serializes_contending_requests() {
    let worker = Arc::new(StartupWorker::default());
    let first = worker.acquire().unwrap();
    let (observed, contention) = mpsc::channel();
    let contender = Arc::clone(&worker);
    let second = thread::spawn(move || {
        assert!(matches!(
            contender.try_acquire(),
            Err(TryLockError::WouldBlock)
        ));
        observed.send(()).unwrap();
        let _worker = contender.acquire().unwrap();
        "second admitted"
    });
    contention
        .recv_timeout(OBSERVATION_TIMEOUT)
        .expect("second request reached the held mutex");
    drop(first);
    assert_eq!(second.join().unwrap(), "second admitted");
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
                release_preparation_rx
                    .recv_timeout(OBSERVATION_TIMEOUT * 2)
                    .unwrap();
                Ok::<_, String>("prepared-payload")
            },
            |_, prepared| Ok::<_, String>(prepared),
        )
    });
    preparation_entered_rx
        .recv_timeout(OBSERVATION_TIMEOUT)
        .unwrap();
    let (finished, completion) = mpsc::channel();
    let native = thread::spawn(move || {
        let _operation = server.operation().unwrap();
        finished.send("native-operation-completed").unwrap();
    });
    let result = completion.recv_timeout(OBSERVATION_TIMEOUT);
    // Release before asserting so even a regressed lock scope can unwind.
    release_preparation_tx.send(()).unwrap();
    native.join().unwrap();
    assert_eq!(startup.join().unwrap().unwrap(), "prepared-payload");
    assert_eq!(
        result.expect("native operation blocked by cold preparation"),
        "native-operation-completed"
    );
}

#[test]
fn exit_during_payload_preparation_retires_startup_admission() {
    let server = Arc::new(Server::default());
    let (entered, preparing) = mpsc::channel();
    let (release, barrier) = mpsc::channel();
    let worker = Arc::clone(&server);
    let startup = thread::spawn(move || {
        let _worker = worker.worker.acquire()?;
        with_prepared_server(
            &worker,
            &mut (),
            |_| {
                entered.send(()).unwrap();
                barrier.recv_timeout(OBSERVATION_TIMEOUT).unwrap();
                Ok("prepared")
            },
            |_, payload| Ok(payload),
        )
    });
    preparing.recv_timeout(OBSERVATION_TIMEOUT).unwrap();
    {
        let _exit = server.shutdown_operation().unwrap();
        let receipt = stop_with_timeout(&server, StopPolicy::AppExit, Duration::ZERO).unwrap();
        assert!(matches!(receipt, StopReceipt::Inactive));
    }
    release.send(()).unwrap();
    assert!(server.shutdown_requested());
    assert_eq!(
        startup.join().unwrap(),
        Err("[startup_retired] application exit".into())
    );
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

#[test]
fn initial_spawn_delegates_port_assignment_to_the_listener() {
    let mut command = Command::new("server");
    super::super::spawn::configure_listener(&mut command);
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        ["serve", "--hostname", LOCAL_SERVER_HOST, "--port", "0"]
    );
}
