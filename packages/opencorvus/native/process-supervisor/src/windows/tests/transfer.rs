use super::*;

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

fn assert_successor_limits(job: windows_sys::Win32::Foundation::HANDLE) {
    use windows_sys::Win32::System::JobObjects::{
        JobObjectExtendedLimitInformation, QueryInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
    };
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    assert_ne!(
        unsafe {
            QueryInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_mut(&mut limits).cast(),
                std::mem::size_of_val(&limits) as u32,
                std::ptr::null_mut(),
            )
        },
        0
    );
    assert_eq!(
        limits.BasicLimitInformation.LimitFlags,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK
    );
}

#[test]
fn cancellation_at_native_transfer_boundaries_retains_predecessor_authority() {
    use super::super::{
        settlement::terminate_job_once,
        transfer::{check_predecessor, commit_receipt, TransferError},
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    for cancel_at in [1, 2] {
        let root = env::temp_dir().join(format!(
            "transfer-cancel-{}-{cancel_at}",
            std::process::id()
        ));
        fs::create_dir(&root).unwrap();
        let cancel = root.join("cancel");
        let target = create_suspended_target(&detached_request(), None).unwrap();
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
        let checks = std::cell::Cell::new(0);
        let result = commit_receipt(&root, target.job.0, target.process.0, &receipt, || {
            assert_successor_limits(target.job.0);
            checks.set(checks.get() + 1);
            if checks.get() == cancel_at {
                fs::write(&cancel, b"cancel").unwrap();
            }
            check_predecessor(unsafe { GetCurrentProcess() }, cancel.to_str().unwrap())
        });
        assert!(matches!(
            result,
            Err(TransferError::Cancelled("cancel_requested"))
        ));
        if cancel_at == 1 {
            // A helper loss before the grant closes the last Job reference.
            drop(target.job);
        } else {
            terminate_job_once(target.job.0, &mut false).unwrap();
        }
        assert_eq!(
            unsafe { WaitForSingleObject(target.process.0, 5000) },
            WAIT_OBJECT_0
        );
        fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn predecessor_exit_remains_authoritative_before_publication() {
    use super::super::transfer::{check_predecessor, TransferError};
    use std::os::windows::io::AsRawHandle;
    let mut predecessor = Command::new(env::var("COMSPEC").unwrap())
        .args(["/d", "/c", "exit", "0"])
        .spawn()
        .unwrap();
    assert!(predecessor.wait().unwrap().success());
    assert!(matches!(
        check_predecessor(predecessor.as_raw_handle(), ""),
        Err(TransferError::Cancelled("owner_exited"))
    ));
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
        let error = super::super::transfer::commit_receipt(
            &root,
            std::ptr::null_mut(),
            target.process.0,
            &receipt,
            || Ok(()),
        )
        .unwrap_err();
        assert!(matches!(
            error,
            super::super::transfer::TransferError::PreCommitRelease(_)
        ));
        let message = settle_target_after_failure(
            &super::super::settlement::SettlementBudget::new(5000),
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
        super::super::transfer::prepare_transfer(
            &root,
            target.job.0,
            target.process.0,
            &receipt,
            || Ok(()),
        )
        .unwrap();
        let file = root.join("transfer-pending.json");
        let mut expected = serde_json::to_value(&receipt).unwrap();
        expected["outcome"] = serde_json::json!("pending");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&file).unwrap()).unwrap(),
            expected
        );
        fs::remove_file(file).unwrap();
    } else {
        super::super::transfer::commit_receipt(
            &root,
            target.job.0,
            target.process.0,
            &receipt,
            || Ok(()),
        )
        .unwrap();
        let file = root.join("transfer-receipt.json");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&file).unwrap()).unwrap(),
            serde_json::to_value(receipt).unwrap()
        );
        fs::remove_file(file).unwrap();
    }
    fs::remove_dir(root).unwrap();
    assert_successor_limits(target.job.0);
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
fn committed_successor_exit_settles_a_surviving_pre_transfer_child() {
    exercise_successor_exit(false);
}

#[test]
fn transferred_exit_publication_failure_still_settles_the_child() {
    exercise_successor_exit(true);
}

fn exercise_successor_exit(block_exit: bool) {
    use super::super::{settlement::SettlementBudget, supervise::finish_transfer};

    let root = env::temp_dir().join(format!(
        "oc-transfer-live-{block_exit}-{}",
        std::process::id()
    ));
    fs::create_dir(&root).unwrap();
    let script = r#"
        $start = New-Object System.Diagnostics.ProcessStartInfo
        $start.FileName = "$PSHOME\powershell.exe"
        $start.Arguments = '-NoProfile -Command Start-Sleep 30'
        $start.WorkingDirectory = $PSHOME
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $child = [Diagnostics.Process]::Start($start)
        [IO.File]::WriteAllText((Join-Path $pwd 'child-ready'), $child.Id.ToString())
        $until = [DateTime]::UtcNow.AddSeconds(10)
        while (!(Test-Path transfer-receipt.json) -and [DateTime]::UtcNow -lt $until) { Start-Sleep -Milliseconds 20 }
        if ($child.HasExited) { exit 1 }
        exit 21
    "#;
    let executable =
        env::var("SystemRoot").unwrap() + "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    let request = LaunchRequest {
        command_line: format!(
            "{} -NoProfile -NonInteractive -Command {}",
            quote_arg(&executable),
            quote_arg(script)
        ),
        application: executable,
        ready_file: root.join("ready.json").to_str().unwrap().into(),
        settled_file: root.join("settled.json").to_str().unwrap().into(),
        cwd: Some(root.to_str().unwrap().into()),
        ..detached_request()
    };
    let target = create_suspended_target(&request, None).unwrap();
    assert_eq!(unsafe { ResumeThread(target.thread.0) }, 1);
    let deadline = Instant::now() + Duration::from_secs(8);
    while !root.join("child-ready").exists() {
        assert!(Instant::now() < deadline, "waiting for pre-transfer child");
        thread::sleep(Duration::from_millis(20));
    }
    assert!(job_active_process_count(target.job.0).unwrap() >= 2);
    let owner = ProcessOwner {
        occurrence_id: request.runtime_occurrence_id.clone(),
        pid: request.owner_pid,
        process_instance_id: request.owner_process_instance_id.clone(),
    };
    let successor = ProcessOwner {
        occurrence_id: "successor".into(),
        pid: target.pid,
        process_instance_id: process_instance_id(target.process.0).unwrap(),
    };
    let receipt = TransferReceipt {
        protocol: 1,
        request_id: &request.request_id,
        outcome: "committed",
        previous_owner: &owner,
        successor: &successor,
        helper: TransferHelper {
            pid: std::process::id(),
            process_instance_id: "helper",
        },
    };
    super::super::transfer::commit_receipt(&root, target.job.0, target.process.0, &receipt, || {
        Ok(())
    })
    .unwrap();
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
    assert!(job_active_process_count(target.job.0).unwrap() > 0);
    let started = Instant::now();
    let exit_path = root.join("root-exit.json");
    if block_exit {
        fs::create_dir(&exit_path).unwrap();
    }
    let outcome = finish_transfer(
        &SettlementBudget::new(5000),
        &request,
        &target,
        &successor.process_instance_id,
    );
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(
            &fs::read(root.join("transfer-receipt.json")).unwrap()
        )
        .unwrap(),
        serde_json::to_value(receipt).unwrap()
    );
    if block_exit {
        let error = outcome.unwrap_err();
        assert!(error.starts_with(&format!("publish {} failed:", exit_path.display())));
        let marker: serde_json::Value =
            serde_json::from_slice(&fs::read(&request.settled_file).unwrap()).unwrap();
        assert_eq!(marker["active_processes"], 0);
        assert_eq!(
            marker["terminal"],
            serde_json::json!({"kind":"supervisor_failure","operation":"root_exit","message":error})
        );
    } else {
        assert_eq!(outcome, Ok(21));
    }
    assert!(started.elapsed() < Duration::from_secs(6));
    assert_eq!(job_active_process_count(target.job.0).unwrap(), 0);
    drop(target);
    fs::remove_dir_all(root).unwrap();
}
