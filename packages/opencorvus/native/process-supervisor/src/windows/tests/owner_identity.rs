use super::*;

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
                "cwd":null, "detached":false, "cancel_file":directory.join("cancel"), "ready_file":directory.join("ready.json"),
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
fn cancellation_settles_the_suspended_job_before_execution() {
    let dir = env::temp_dir().join(format!("oc-suspended-cancel-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let parent = current_parent_pid().unwrap();
    let handle = Handle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, parent) });
    let request: Request = serde_json::from_value(serde_json::json!({
        "kind":"command","executable":env::var("COMSPEC").unwrap(),"args":["/d","/c","exit 23"],
        "cwd":null,"detached":false,"cancel_file":dir.join("cancel"),"ready_file":dir.join("ready.json"),
        "launch_failed_file":dir.join("launch-failed.json"),"settled_file":dir.join("settled.json"),
        "request_id":"suspended","owner_pid":parent,"owner_process_instance_id":process_instance_id(handle.0).unwrap(),
        "runtime_occurrence_id":"runtime"
    })).unwrap();
    fs::write(dir.join("cancel"), "9999999999999").unwrap();
    let result = run_request(request, 5000);
    let marker = fs::read(dir.join("settled.json"));
    fs::remove_dir_all(&dir).unwrap();
    assert_eq!(result, Ok(1));
    let marker: serde_json::Value = serde_json::from_slice(&marker.unwrap()).unwrap();
    assert_eq!(marker["stage"], "target_created_before_ready");
    assert_eq!(marker["request_id"], "suspended");
    assert_eq!(marker["runtime_occurrence_id"], "runtime");
    assert_eq!(marker["active_processes"], 0);
    assert_eq!(
        marker["terminal"],
        serde_json::json!({"kind":"cancelled_before_execution","reason":"cancel_requested"})
    );
}
