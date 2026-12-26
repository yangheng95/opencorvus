use super::*;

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
    let creation_time = super::super::identity::process_lifetime(handle.0)
        .unwrap()
        .0;
    let identity = super::super::identity::ProcessIdentity {
        pid: owner_pid,
        creation_time,
    };
    assert_eq!(
        terminate_process_tree(super::super::identity::ProcessIdentity {
            creation_time: creation_time + 1,
            ..identity
        }),
        Err(super::super::tree::CleanupError::OwnerIdentityMismatch)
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
