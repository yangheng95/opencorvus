use super::*;

#[test]
fn dropping_job_terminates_detached_target_before_resume() {
    let executable = env::current_exe().expect("resolve current test executable");
    let request = LaunchRequest {
        application: executable.to_string_lossy().into_owned(),
        terminate_children_on_root_exit: false,
        sandbox_profile: None,
        command_line: quote_arg(&executable.to_string_lossy()),
        cwd: None,
        cancel_file: String::new(),
        ready_file: String::new(),
        launch_failed_file: String::new(),
        settled_file: String::new(),
        request_id: "native-job-ownership-test".into(),
        owner_pid: unsafe { GetCurrentProcessId() },
        owner_process_instance_id: "native-test-owner".into(),
        runtime_occurrence_id: "native-test-occurrence".into(),
        detached: true,
    };
    let target = create_suspended_target(&request, None)
        .expect("create suspended target atomically assigned to job");
    let SuspendedTarget {
        job,
        process,
        thread,
        pid,
    } = target;
    drop(thread);
    drop(job);

    let waited = unsafe { WaitForSingleObject(process.0, 2_000) };
    if waited != WAIT_OBJECT_0 {
        let cleanup = terminate_process_handle(process.0, pid);
        panic!(
            "suspended target did not exit when its job closed (wait={waited}, cleanup={cleanup:?})"
        );
    }
}

#[test]
fn managed_job_settles_only_after_every_assigned_process_exits() {
    for expected in [None, Some("cancel_requested"), Some("owner_exited")] {
        settle_after_root_exit(expected);
    }
}

fn settle_after_root_exit(expected: Option<&str>) {
    let job = create_job(None).expect("create managed test job");
    let command = env::var("COMSPEC").expect("resolve Windows command interpreter");
    let root_request = LaunchRequest {
        application: command.clone(),
        terminate_children_on_root_exit: false,
        sandbox_profile: None,
        command_line: format!("{} /d /s /c exit 0", quote_arg(&command)),
        cwd: None,
        cancel_file: String::new(),
        ready_file: String::new(),
        launch_failed_file: String::new(),
        settled_file: String::new(),
        request_id: "native-job-root-test".into(),
        owner_pid: unsafe { GetCurrentProcessId() },
        owner_process_instance_id: "native-test-owner".into(),
        runtime_occurrence_id: "native-test-occurrence".into(),
        detached: false,
    };
    let descendant_request = LaunchRequest {
        application: command.clone(),
        terminate_children_on_root_exit: false,
        sandbox_profile: None,
        command_line: format!("{} /d /s /c ping 127.0.0.1 -n 2 >NUL", quote_arg(&command)),
        cwd: None,
        cancel_file: String::new(),
        ready_file: String::new(),
        launch_failed_file: String::new(),
        settled_file: String::new(),
        request_id: "native-job-descendant-test".into(),
        owner_pid: unsafe { GetCurrentProcessId() },
        owner_process_instance_id: "native-test-owner".into(),
        runtime_occurrence_id: "native-test-occurrence".into(),
        detached: false,
    };
    let (root, root_thread, root_pid) =
        create_suspended_process(&root_request, None, job.0).expect("create managed root");
    let (descendant, descendant_thread, descendant_pid) =
        create_suspended_process(&descendant_request, None, job.0)
            .expect("create managed descendant");
    assert_ne!(unsafe { ResumeThread(root_thread.0) }, u32::MAX);
    assert_ne!(unsafe { ResumeThread(descendant_thread.0) }, u32::MAX);
    assert_eq!(
        unsafe { WaitForSingleObject(root.0, 2_000) },
        WAIT_OBJECT_0,
        "managed root {root_pid} did not exit"
    );
    let active_after_root = job_active_process_count(job.0).expect("query managed Job membership");
    assert!(
        active_after_root >= 1,
        "managed descendant {descendant_pid} must retain the Job after root exit; active={active_after_root}"
    );
    let mut cancellation_applied = false;
    let cancel = env::temp_dir().join(format!("oc-job-cancel-{root_pid}"));
    if expected == Some("cancel_requested") {
        let deadline = std::time::SystemTime::now() + Duration::from_secs(5);
        let ms = deadline
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis();
        fs::write(&cancel, ms.to_string()).unwrap();
    }
    // A signalled process handle is the native owner-exit observation.
    let reason = wait_for_job_active_process_zero(
        &super::super::settlement::SettlementBudget::new(5000),
        job.0,
        cancel.to_str().unwrap(),
        (expected == Some("owner_exited")).then_some(root.0),
        &mut cancellation_applied,
    )
    .expect("wait for managed Job active-process-zero");
    if expected == Some("cancel_requested") {
        fs::remove_file(cancel).unwrap();
    }
    let mut code = u32::MAX;
    assert_eq!(unsafe { GetExitCodeProcess(root.0, &mut code) }, 1);
    assert_eq!(
        (code, reason, job_active_process_count(job.0).unwrap()),
        (0, expected, 0)
    );
    assert_eq!(
        unsafe { WaitForSingleObject(descendant.0, 2_000) },
        WAIT_OBJECT_0
    );
}

#[test]
fn pre_ready_failure_proves_detached_target_settlement() {
    let file = env::temp_dir().join(format!("pre-ready-{}.json", std::process::id()));
    let request = LaunchRequest {
        settled_file: file.to_string_lossy().into_owned(),
        ..detached_request()
    };
    let target = create_suspended_target(&request, None).unwrap();
    let instance = process_instance_id(target.process.0).unwrap();
    settle_target_after_failure(
        &super::super::settlement::SettlementBudget::new(5000),
        "ready",
        "publication".into(),
        &request,
        &target,
        Some(&instance),
        false,
    );
    let receipt: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    fs::remove_file(file).unwrap();
    assert_eq!(
        receipt,
        serde_json::json!({"protocol":2,"stage":"target_created_before_ready",
        "target_process_instance_id":instance,"target_pid":target.pid,"helper_pid":std::process::id(),
        "active_processes":0,"runtime_occurrence_id":"runtime","request_id":"before-ready",
        "terminal":{"kind":"supervisor_failure","operation":"ready","message":"publication"}})
    );
    assert_eq!(job_active_process_count(target.job.0).unwrap(), 0);
}

#[test]
fn an_expired_owner_deadline_survives_failure_reentry() {
    let file = env::temp_dir().join(format!("cancel-deadline-{}", std::process::id()));
    fs::write(&file, "1").unwrap();
    let budget = super::super::settlement::SettlementBudget::new(5000);
    let expected = "Job membership remains unresolved at settlement deadline";
    assert_eq!(budget.check(file.to_str().unwrap()).unwrap_err(), expected);
    fs::remove_file(&file).unwrap();
    assert_eq!(budget.check("").unwrap_err(), expected);
}

#[test]
fn monotonic_cleanup_never_renews_and_earlier_cancellation_wins() {
    use super::super::settlement::SettlementBudget;
    let t = Instant::now();
    let tick = |ms| t + Duration::from_millis(ms);
    for (remaining, end) in [(None, 100), (Some(30), 40)] {
        let budget = SettlementBudget::new(100);
        budget.check_at(t, None, t).unwrap();
        budget.check_at(tick(10), remaining, tick(10)).unwrap();
        // A subsequent wall clock rollback cannot increase the remaining time.
        budget
            .check_at(tick(20), Some(5000), tick(end - 1))
            .unwrap();
        assert_eq!(
            budget.check_at(tick(end), None, tick(end)).unwrap_err(),
            "Job membership remains unresolved at settlement deadline"
        );
    }
}
