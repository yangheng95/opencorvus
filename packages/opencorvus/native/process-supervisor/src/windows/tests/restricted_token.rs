use super::*;

#[test]
fn low_integrity_sandbox_reads_medium_files_and_denies_writes_in_kernel() {
    let temporary = fs::canonicalize(env::temp_dir()).expect("resolve owned test temporary root");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("current time")
        .as_nanos();
    let dir = temporary.join(format!("opencorvus-low-il-{}-{nonce}", unsafe {
        GetCurrentProcessId()
    }));
    fs::create_dir(&dir).expect("create test dir");
    let readable = dir.join("read-me.txt");
    let blocked_target = dir.join("blocked-write.txt");
    fs::write(&readable, "hello-from-medium-il").expect("seed medium-IL file");

    let command = env::var("COMSPEC").expect("resolve Windows command interpreter");
    let run_cmd = |profile: SandboxProfile, script: String| -> u32 {
        let request = LaunchRequest {
            application: command.clone(),
            terminate_children_on_root_exit: true,
            sandbox_profile: Some(profile),
            command_line: format!("{} /d /s /c {script}", quote_arg(&command)),
            cwd: Some(dir.to_string_lossy().into_owned()),
            cancel_file: String::new(),
            ready_file: String::new(),
            launch_failed_file: String::new(),
            settled_file: String::new(),
            request_id: "native-sandbox-test".into(),
            owner_pid: unsafe { GetCurrentProcessId() },
            owner_process_instance_id: "native-test-owner".into(),
            runtime_occurrence_id: "native-test-occurrence".into(),
            detached: false,
        };
        let target = create_suspended_target(&request, None)
            .expect("spawn target under Windows sandbox profile");
        assert_ne!(unsafe { ResumeThread(target.thread.0) }, u32::MAX);
        assert_eq!(
            unsafe { WaitForSingleObject(target.process.0, 5_000) },
            WAIT_OBJECT_0
        );
        let mut exit_code = 1u32;
        assert_ne!(
            unsafe { GetExitCodeProcess(target.process.0, &mut exit_code) },
            0
        );
        exit_code
    };

    let read_exit = run_cmd(
        SandboxProfile::LowIntegrityReadOnly,
        format!("type \"{}\" >NUL", readable.display()),
    );
    let write_exit = run_cmd(
        SandboxProfile::LowIntegrityReadOnly,
        format!("echo blocked > \"{}\"", blocked_target.display()),
    );
    let restricted_exit = run_cmd(SandboxProfile::RestrictedToken, "exit 0".to_string());
    let blocked_exists = blocked_target.exists();
    let _ = fs::remove_dir_all(&dir);

    assert_eq!(read_exit, 0, "Low-IL child must read Medium-IL files");
    assert_ne!(
        write_exit, 0,
        "Windows kernel Mandatory Integrity Control must block Low-IL write to Medium-IL dir"
    );
    assert!(
        !blocked_exists,
        "Low-IL write attempt must not create target file on disk"
    );
    assert_eq!(
        restricted_exit, 0,
        "RestrictedToken child must run cleanly inside UI-restricted Job"
    );
}

#[test]
fn only_standard_streams_are_inherited_by_job_members() {
    for sandbox_profile in [
        None,
        Some(SandboxProfile::RestrictedToken),
        Some(SandboxProfile::LowIntegrityReadOnly),
    ] {
        let mut request = detached_request();
        request.detached = false;
        request.sandbox_profile = sandbox_profile;
        request.command_line = format!(
            r#"{} /d /v:on /s /c "set /p data=&echo !data!&echo error-!data! 1>&2""#,
            quote_arg(&request.application)
        );
        let (out, err) = run_streams(&request, b"round-trip\r\n");
        assert_eq!(out, b"round-trip\r\n");
        assert_eq!(err, b"error-round-trip \r\n");
    }
}
