use super::arguments::{
    launch_shell_request, quote_arg, WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
};
use super::handles::{wide_null, Handle, SuspendedTarget};
use super::identity::{current_parent_pid, process_instance_id};
use super::job::{create_job, job_active_process_count};
use super::protocol::{
    LaunchRequest, ProcessOwner, Request, RestartReady, SandboxProfile, ShellRequest,
    ShellStartGateRuntime, TransferHelper, TransferReceipt, TransferRequest,
};
use super::settlement::{settle_target_after_failure, wait_for_job_active_process_zero};
use super::spawn::{create_suspended_process, create_suspended_target};
use super::supervise::run_request;
use super::tree::{
    descendant_pids, open_terminable_process, snapshot_processes, terminate_process_handle,
    terminate_process_tree,
};
use std::{env, fs};
use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, GetExitCodeProcess, OpenProcess, ResumeThread, WaitForSingleObject,
    PROCESS_QUERY_LIMITED_INFORMATION,
};

use std::{
    process::Command,
    thread,
    time::{Duration, Instant},
};

#[test]
fn direct_parent_query_matches_the_independent_current_process_graph() {
    let helper_pid = unsafe { GetCurrentProcessId() };
    let observed = snapshot_processes()
        .expect("observe independent system process graph")
        .into_iter()
        .find(|process| process.pid == helper_pid)
        .expect("observe this current process");
    assert_eq!(
        current_parent_pid().expect("query current parent"),
        observed.parent_pid
    );
}

#[test]
fn owner_admission_refusals_publish_correlated_pre_target_settlement() {
    let helper_pid = unsafe { GetCurrentProcessId() };
    let parent_pid = snapshot_processes()
        .expect("observe current process graph")
        .into_iter()
        .find(|process| process.pid == helper_pid)
        .expect("observe this test process")
        .parent_pid;
    let parent_handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, parent_pid) };
    assert!(!parent_handle.is_null());
    let parent_identity =
        process_instance_id(Handle(parent_handle).0).expect("observe parent birth");
    let temporary = fs::canonicalize(env::temp_dir()).expect("resolve owned test temporary root");
    for (kind, owner_pid, owner_identity, expected_error) in [
        ("pid", helper_pid, "native-test-owner".to_string(), format!("Windows supervisor owner PID {helper_pid} does not match helper parent {parent_pid}")),
        ("birth", parent_pid, "win32:0".to_string(), format!("Windows supervisor owner process instance {parent_identity} does not match requested win32:0")),
    ] {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).expect("current time").as_nanos();
        let directory = temporary.join(format!("opencorvus-parent-admission-{helper_pid}-{kind}-{nonce}"));
        fs::create_dir(&directory).expect("create exact owned test directory");
        let request_id = format!("owner-admission-{kind}");
        let outcome = (|| -> Result<(String, serde_json::Value), String> {
            let request: Request = serde_json::from_value(serde_json::json!({
                "kind":"command", "executable":"cmd.exe", "args":["/d","/s","/c","exit","0"],
                "cwd":null, "cancel_file":directory.join("cancel"), "ready_file":directory.join("ready.json"),
                "launch_failed_file":directory.join("launch-failed.json"), "settled_file":directory.join("settled.json"),
                "request_id":request_id, "owner_pid":owner_pid, "owner_process_instance_id":owner_identity,
                "runtime_occurrence_id":"native-parent-admission"
            })).map_err(|error| error.to_string())?;
            let error = run_request(request, 5000).err().ok_or_else(|| "Expected the declared owner admission error".to_string())?;
            let marker = fs::read_to_string(directory.join("launch-failed.json")).map_err(|error| error.to_string())?;
            let marker = serde_json::from_str(&marker).map_err(|error| error.to_string())?;
            Ok((error, marker))
        })();
        assert_eq!(directory.parent(), Some(temporary.as_path()));
        fs::remove_dir_all(&directory).expect("remove exact owned test directory after native call returns");
        let (error, marker) = outcome.expect("owner refusal and original correlated pre-target fact");
        assert_eq!(error, expected_error);
        assert_eq!(marker, serde_json::json!({
            "protocol":1, "request_id":request_id, "helper_pid":helper_pid,
            "stage":"target_not_created", "active_processes":0,
            "runtime_occurrence_id":"native-parent-admission"
        }));
    }
}

#[test]
fn transfer_codecs_preserve_canonical_process_occurrence_id_fields() {
    let owner =
        serde_json::json!({"occurrenceID":"old-runtime","pid":41,"processInstanceID":"win32:101"});
    let successor =
        serde_json::json!({"occurrenceID":"new-runtime","pid":42,"processInstanceID":"win32:102"});
    let request: TransferRequest = serde_json::from_value(serde_json::json!({
        "protocol":1,"request_id":"request-1","expected_owner":owner,"successor":successor
    }))
    .expect("decode current transfer request");
    assert_eq!(
        request.expected_owner,
        ProcessOwner {
            occurrence_id: "old-runtime".into(),
            pid: 41,
            process_instance_id: "win32:101".into()
        }
    );
    let ready: RestartReady = serde_json::from_value(serde_json::json!({
        "protocol":1,"request_id":"request-1","successor":successor,"url":"http://127.0.0.1:17888"
    }))
    .expect("decode current application Ready");
    assert_eq!(ready.successor, request.successor);
    let receipt = TransferReceipt {
        protocol: 1,
        request_id: "request-1",
        outcome: "committed",
        previous_owner: &request.expected_owner,
        successor: &request.successor,
        helper: TransferHelper {
            pid: 43,
            process_instance_id: "win32:103",
        },
    };
    assert_eq!(
        serde_json::to_value(receipt).expect("encode committed receipt"),
        serde_json::json!({
            "protocol":1,"request_id":"request-1","outcome":"committed","previous_owner":owner,
            "successor":successor,"helper":{"pid":43,"processInstanceID":"win32:103"}
        })
    );
}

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
    let job = create_job(None).expect("create managed test job");
    let command = env::var("COMSPEC").expect("resolve Windows command interpreter");
    let root_request = LaunchRequest {
        application: command.clone(),
        terminate_children_on_root_exit: false,
        sandbox_profile: None,
        command_line: format!("{} /d /s /c exit 7", quote_arg(&command)),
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
    wait_for_job_active_process_zero(
        &super::settlement::SettlementBudget::new(5000),
        job.0,
        "",
        None,
        &mut cancellation_applied,
    )
    .expect("wait for managed Job active-process-zero");
    assert_eq!(
        unsafe { WaitForSingleObject(descendant.0, 0) },
        WAIT_OBJECT_0
    );
}

#[test]
fn terminate_tree_reclaims_owner_and_snapshotted_descendants() {
    let mut owner = Command::new("cmd.exe")
        .args(["/C", "ping 127.0.0.1 -n 60 >NUL"])
        .spawn()
        .expect("spawn process-tree owner");
    let owner_pid = owner.id();
    let deadline = Instant::now() + Duration::from_secs(3);
    let descendants = loop {
        let processes = snapshot_processes().expect("snapshot spawned process tree");
        let descendants = descendant_pids(owner_pid, &processes);
        if !descendants.is_empty() || Instant::now() >= deadline {
            break descendants;
        }
        thread::sleep(Duration::from_millis(20));
    };
    assert!(
        !descendants.is_empty(),
        "cmd process-tree owner did not publish a descendant"
    );

    let handle = open_terminable_process(owner_pid).unwrap().unwrap();
    let creation_time = super::identity::process_lifetime(handle.0).unwrap().0;
    let identity = super::identity::ProcessIdentity {
        pid: owner_pid,
        creation_time,
    };
    assert_eq!(
        terminate_process_tree(super::identity::ProcessIdentity {
            creation_time: creation_time + 1,
            ..identity
        }),
        Err(super::tree::CleanupError::OwnerIdentityMismatch)
    );
    assert_eq!(
        unsafe { WaitForSingleObject(handle.0, 0) },
        windows_sys::Win32::Foundation::WAIT_TIMEOUT
    );
    terminate_process_tree(identity).expect("terminate owner and descendants");
    let owner_status = owner.wait().expect("wait for terminated owner");
    assert_eq!(
        owner_status.code(),
        Some(1),
        "terminated owner must expose the TerminateProcess exit code"
    );
    for descendant in descendants {
        let state = open_terminable_process(descendant).expect("inspect terminated descendant");
        if let Some(process) = state {
            assert_eq!(
                unsafe { WaitForSingleObject(process.0, 0) },
                WAIT_OBJECT_0,
                "descendant {descendant} remains running"
            );
        }
    }
}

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
fn oversized_shell_commands_materialize_request_scoped_scripts_within_create_process_limit() {
    let temporary = fs::canonicalize(env::temp_dir()).expect("resolve owned test temporary root");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("current time")
        .as_nanos();
    let dir = temporary.join(format!("opencorvus-oversized-shell-{}-{nonce}", unsafe {
        GetCurrentProcessId()
    }));
    fs::create_dir(&dir).expect("create owned request dir");
    let ready_file = dir.join("ready.json").to_string_lossy().into_owned();
    let oversized = format!("echo start\n# {}\necho done\n", "a".repeat(36_000));
    let base_request = |shell: &str, command: String| ShellRequest {
        command,
        terminate_children_on_root_exit: true,
        sandbox_profile: None,
        shell: shell.to_string(),
        cwd: None,
        cancel_file: dir.join("cancel").to_string_lossy().into_owned(),
        ready_file: ready_file.clone(),
        launch_failed_file: dir
            .join("launch-failed.json")
            .to_string_lossy()
            .into_owned(),
        settled_file: dir.join("settled.json").to_string_lossy().into_owned(),
        request_id: "oversized-shell-test".into(),
        owner_pid: unsafe { GetCurrentProcessId() },
        owner_process_instance_id: "native-test-owner".into(),
        runtime_occurrence_id: "native-test-occurrence".into(),
    };

    let outcome = (|| -> Result<(), String> {
        let bash = launch_shell_request(
            base_request(r"C:\Program Files\Git\bin\bash.exe", oversized.clone()),
            None,
        )?;
        assert!(
            wide_null(&bash.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
            "materialized bash command_line must fit CreateProcessW"
        );
        assert_eq!(
            fs::read_to_string(dir.join("shell-command.sh")).map_err(|e| e.to_string())?,
            oversized
        );

        let gated = launch_shell_request(
            base_request(r"C:\Program Files\Git\bin\bash.exe", oversized.clone()),
            Some(ShellStartGateRuntime {
                executable: r"C:\bun\bun.exe".into(),
                script: "process.exit(0)".into(),
            }),
        )?;
        assert!(
            wide_null(&gated.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
            "materialized gated shell command_line must fit CreateProcessW"
        );

        let pwsh_body = format!("Write-Output '中文'\n# {}\n", "p".repeat(36_000));
        let pwsh = launch_shell_request(
            base_request(
                r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
                pwsh_body.clone(),
            ),
            None,
        )?;
        assert!(
            wide_null(&pwsh.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
            "materialized PowerShell command_line must fit CreateProcessW"
        );
        let ps1_bytes = fs::read(dir.join("shell-command.ps1")).map_err(|e| e.to_string())?;
        assert_eq!(
            &ps1_bytes[..3],
            &[0xEF, 0xBB, 0xBF],
            "PowerShell script must include UTF-8 BOM"
        );
        assert_eq!(
            std::str::from_utf8(&ps1_bytes[3..]).map_err(|e| e.to_string())?,
            pwsh_body
        );

        let cmd_body = format!("echo one\nrem {}\necho two", "c".repeat(36_000));
        let cmd =
            launch_shell_request(base_request(r"C:\Windows\System32\cmd.exe", cmd_body), None)?;
        assert!(
            wide_null(&cmd.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
            "materialized cmd command_line must fit CreateProcessW"
        );
        assert!(fs::read_to_string(dir.join("shell-command.cmd"))
            .map_err(|e| e.to_string())?
            .starts_with("@echo off\r\n"));
        Ok(())
    })();

    let _ = fs::remove_dir_all(&dir);
    outcome.expect("oversized shell materialization contract");
}

fn detached_request() -> LaunchRequest {
    let executable = env::var("COMSPEC").unwrap();
    LaunchRequest {
        application: executable.clone(),
        command_line: format!("{} /d /c exit 21", quote_arg(&executable)),
        cwd: None,
        terminate_children_on_root_exit: false,
        sandbox_profile: None,
        detached: true,
        cancel_file: String::new(),
        ready_file: String::new(),
        launch_failed_file: String::new(),
        settled_file: String::new(),
        request_id: "before-ready".into(),
        owner_pid: std::process::id(),
        owner_process_instance_id: "parent".into(),
        runtime_occurrence_id: "runtime".into(),
    }
}

#[test]
fn transfer_release_failure_settles_the_original_job_before_reporting_failure() {
    exercise_transfer(true, false)
}

#[test]
fn transfer_releases_provisional_job_ownership_to_the_successor() {
    exercise_transfer(false, false)
}

#[test]
fn interrupted_transfer_keeps_exact_intent_and_successor_job_lifetime() {
    exercise_transfer(false, true)
}

fn exercise_transfer(fail_release: bool, interrupt: bool) {
    let root = env::temp_dir().join(format!(
        "transfer-test-{}-{fail_release}-{interrupt}",
        std::process::id()
    ));
    let request = LaunchRequest {
        settled_file: root.join("settled.json").to_string_lossy().into_owned(),
        request_id: "native-transfer".into(),
        ..detached_request()
    };
    let target = create_suspended_target(&request, None).unwrap();
    fs::create_dir_all(&root).unwrap();
    let owner = ProcessOwner {
        occurrence_id: "parent".into(),
        pid: std::process::id(),
        process_instance_id: "parent-instance".into(),
    };
    let successor = ProcessOwner {
        occurrence_id: "successor".into(),
        pid: target.pid,
        process_instance_id: process_instance_id(target.process.0).unwrap(),
    };
    let receipt = TransferReceipt {
        protocol: 1,
        request_id: "native-transfer",
        outcome: "committed",
        previous_owner: &owner,
        successor: &successor,
        helper: TransferHelper {
            pid: std::process::id(),
            process_instance_id: "helper",
        },
    };
    if fail_release {
        // An invalid Job handle exercises the actual failing kernel call.
        // The owner still has the original handle to reclaim the tree.
        let error = super::transfer::commit_receipt(
            &root,
            std::ptr::null_mut(),
            target.process.0,
            &receipt,
        )
        .unwrap_err();
        assert!(matches!(
            error,
            super::transfer::TransferError::PreCommitRelease(_)
        ));
        let message = settle_target_after_failure(
            &super::settlement::SettlementBudget::new(5000),
            "transfer",
            error.to_string(),
            &request,
            &target,
            Some(&successor.process_instance_id),
            true,
        );
        let settlement: serde_json::Value =
            serde_json::from_slice(&fs::read(&request.settled_file).unwrap()).unwrap();
        assert_eq!(
            settlement["terminal"],
            serde_json::json!({"kind":"supervisor_failure","operation":"transfer","message":message})
        );
        assert_eq!(settlement["active_processes"], 0);
        assert_eq!(job_active_process_count(target.job.0).unwrap(), 0);
        fs::remove_file(&request.settled_file).unwrap();
        fs::remove_file(root.join("transfer-pending.json")).unwrap();
        fs::remove_dir(root).unwrap();
        return;
    }
    if interrupt {
        super::transfer::prepare_transfer(&root, target.job.0, target.process.0, &receipt).unwrap();
        let file = root.join("transfer-pending.json");
        let mut expected = serde_json::to_value(&receipt).unwrap();
        expected["outcome"] = serde_json::json!("pending");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&file).unwrap()).unwrap(),
            expected
        );
        fs::remove_file(file).unwrap();
    } else {
        super::transfer::commit_receipt(&root, target.job.0, target.process.0, &receipt).unwrap();
        let file = root.join("transfer-receipt.json");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&file).unwrap()).unwrap(),
            serde_json::to_value(receipt).unwrap()
        );
        fs::remove_file(file).unwrap();
    }
    fs::remove_dir(root).unwrap();
    drop(target.job);
    assert_eq!(unsafe { ResumeThread(target.thread.0) }, 1);
    assert_eq!(
        unsafe { WaitForSingleObject(target.process.0, 5000) },
        WAIT_OBJECT_0
    );
    let mut code = 0;
    assert_eq!(
        unsafe { GetExitCodeProcess(target.process.0, &mut code) },
        1
    );
    assert_eq!(code, 21);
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
        &super::settlement::SettlementBudget::new(5000),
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
    let budget = super::settlement::SettlementBudget::new(5000);
    let expected = "Job membership remains unresolved at settlement deadline";
    assert_eq!(budget.check(file.to_str().unwrap()).unwrap_err(), expected);
    fs::remove_file(&file).unwrap();
    assert_eq!(budget.check("").unwrap_err(), expected);
}
