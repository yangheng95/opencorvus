use super::*;

#[test]
fn predecessor_locator_links_only_its_managed_envelope() {
    let dir = tempfile::tempdir().unwrap();
    let make =
        || prepare_managed_process_occurrence(dir.path(), 7878, Path::new("server"), dir.path());
    let launch = make().unwrap();
    publish_managed_process_occurrence_locator(&launch).unwrap();
    let next = make().unwrap();
    assert_eq!(next.predecessor_id.as_ref(), Some(&launch.id));
    assert_eq!(next.predecessor_path.as_ref(), Some(&launch.path));
    let locator = launch.path.with_file_name("supervisor-current.json");
    for (id, path) in [
        ("", launch.path.as_path()),
        (&launch.id, Path::new("")),
        (&launch.id, Path::new("relative.json")),
        ("different", &launch.path),
        ("../escape", &launch.path),
    ] {
        fs::write(
            &locator,
            serde_json::to_vec(&serde_json::json!({
                "schema_version":1,"process_occurrence_id":id,"envelope_path":path
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(make().err(), Some(format!("invalid supervisor process occurrence locator {}: expected a predecessor ID and its absolute managed envelope path", locator.display())));
    }
}

#[test]
fn optional_observations_preserve_missing_unreadable_and_valid_shutdown() {
    let dir = tempfile::tempdir().unwrap();
    let make =
        || prepare_managed_process_occurrence(dir.path(), 7878, Path::new("server"), dir.path());
    let launch = make().unwrap();
    assert_eq!(launch.predecessor_id, None);
    let read_request = || read_managed_process_shutdown_request(&launch);
    assert!(matches!(read_request(), Ok(None)));
    let path = &launch.shutdown_request_path;
    fs::create_dir(path).unwrap();
    let Err(error) = read_request() else {
        panic!("expected observation error")
    };
    assert!(error.contains(&launch.id) && error.contains(&path.display().to_string()));
    fs::remove_dir(path).unwrap();
    fs::write(
        path,
        serde_json::to_vec(&serde_json::json!({
            "schema_version":1,"process_occurrence_id":launch.id,"source":"internal-restart",
            "requested_at_ms":launch.started_at_ms,"reason":"new version","phase":"settled"
        }))
        .unwrap(),
    )
    .unwrap();
    let request = read_request().unwrap().unwrap();
    assert_eq!(
        (request.source.as_str(), request.reason.as_str()),
        ("internal-restart", "new version")
    );
    assert!(matches!(request.phase, ShutdownPhase::Settled));
    let locator = dir
        .path()
        .join("process-occurrences")
        .join("supervisor-current.json");
    fs::create_dir(&locator).unwrap();
    let Err(error) = make() else {
        panic!("expected locator error")
    };
    assert!(
        error.contains("occurrence process_") && error.contains(&locator.display().to_string())
    );
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProcessInstanceIDContract {
    schema_version: u32,
    windows: WindowsProcessInstanceIDVector,
    linux: LinuxProcessInstanceIDVector,
    macos: MacProcessInstanceIDVector,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WindowsProcessInstanceIDVector {
    filetime_ticks: String,
    expected: String,
}

#[derive(Deserialize)]
struct LinuxProcessInstanceIDVector {
    stat: String,
    expected: String,
}

#[derive(Deserialize)]
struct MacProcessInstanceIDVector {
    lstart: String,
    expected: String,
}

#[test]
fn process_instance_id_formats_match_the_shared_runtime_contract() {
    let contract: ProcessInstanceIDContract = serde_json::from_str(include_str!(
        "../../../../opencorvus/test/fixture/process-instance-id-contract.json"
    ))
    .expect("shared process-instance identity contract must parse");

    assert_eq!(contract.schema_version, 1);
    assert_eq!(
        windows_process_instance_id(
            contract
                .windows
                .filetime_ticks
                .parse()
                .expect("Windows FILETIME vector must be an integer")
        ),
        contract.windows.expected
    );
    assert_eq!(
        linux_process_instance_id(&contract.linux.stat)
            .expect("Linux stat vector must contain start ticks"),
        contract.linux.expected
    );
    assert_eq!(
        posix_process_instance_id("darwin", &contract.macos.lstart)
            .expect("macOS lstart vector must be present"),
        contract.macos.expected
    );
}

#[test]
fn managed_backend_receives_the_exact_overlay_process_occurrence() {
    let process_instance_id =
        current_process_instance_id().expect("current Overlay process must have an exact identity");
    #[cfg(windows)]
    assert!(process_instance_id.starts_with("win32:"));
    #[cfg(target_os = "linux")]
    assert!(process_instance_id.starts_with("linux:"));
    #[cfg(target_os = "macos")]
    assert!(process_instance_id.starts_with("darwin:"));
    assert_eq!(
        managed_parent_arguments(4242, &process_instance_id),
        [
            "--parent-pid".to_string(),
            "4242".to_string(),
            "--parent-process-instance-id".to_string(),
            process_instance_id,
        ]
    );
}

#[test]
fn managed_process_terminal_state_preserves_observed_physical_exit() {
    for (phase, success) in [
        (ShutdownPhase::Admitted, true),
        (ShutdownPhase::Failed, false),
        (ShutdownPhase::Settled, false),
    ] {
        assert_eq!(
            managed_process_terminal_state("early_exit", true, Some(phase), success, false),
            "shutdown_failed"
        );
    }
    assert_eq!(
        managed_process_terminal_state(
            "early_exit",
            true,
            Some(ShutdownPhase::Settled),
            true,
            false
        ),
        "graceful_exit"
    );
    assert_eq!(
        managed_process_terminal_state(
            "early_exit",
            true,
            Some(ShutdownPhase::Admitted),
            false,
            true
        ),
        "forced_exit"
    );
    assert_eq!(
        managed_process_terminal_state("early_exit", true, None, false, false),
        "early_exit"
    );
}
