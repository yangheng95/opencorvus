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

mod arguments;
mod job_lifetime;
mod owner_identity;
mod process_tree;
mod restricted_token;
mod transfer;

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

fn run_streams(request: &LaunchRequest, input: &[u8]) -> (Vec<u8>, Vec<u8>) {
    use super::handles::StandardHandles;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{
        Foundation::{
            DuplicateHandle, GetLastError, SetHandleInformation, DUPLICATE_SAME_ACCESS,
            ERROR_INVALID_HANDLE, HANDLE_FLAG_INHERIT,
        },
        System::{JobObjects::IsProcessInJob, Threading::GetCurrentProcess},
    };
    let dir = env::temp_dir().join(format!(
        "oc-streams-{}-{:?}",
        std::process::id(),
        thread::current().id()
    ));
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("in"), input).unwrap();
    let streams = [
        fs::File::open(dir.join("in")).unwrap(),
        fs::File::create(dir.join("out")).unwrap(),
        fs::File::create(dir.join("err")).unwrap(),
    ];
    let sentinel = fs::File::create(dir.join("other")).unwrap();
    for f in streams.iter().chain([&sentinel]) {
        assert_eq!(
            unsafe {
                SetHandleInformation(f.as_raw_handle(), HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)
            },
            1
        );
    }
    let [input, output, error] = streams.each_ref().map(AsRawHandle::as_raw_handle);
    let target = create_suspended_target(
        request,
        Some(&StandardHandles {
            input,
            output,
            error,
        }),
    )
    .unwrap();
    let mut in_job = 0;
    assert_eq!(
        unsafe { IsProcessInJob(target.process.0, target.job.0, &mut in_job) },
        1
    );
    assert_eq!(in_job, 1);
    // Probe before resume, before startup code can reuse a vacant handle.
    let mut inventory = Vec::new();
    for h in [input, output, error, sentinel.as_raw_handle()] {
        let mut copy = std::ptr::null_mut();
        if unsafe {
            DuplicateHandle(
                target.process.0,
                h,
                GetCurrentProcess(),
                &mut copy,
                0,
                0,
                DUPLICATE_SAME_ACCESS,
            )
        } != 0
        {
            drop(Handle(copy));
            inventory.push(h);
        } else {
            assert_eq!(unsafe { GetLastError() }, ERROR_INVALID_HANDLE);
        }
    }
    assert_eq!(inventory, [input, output, error]);
    assert_eq!(unsafe { ResumeThread(target.thread.0) }, 1);
    assert_eq!(
        unsafe { WaitForSingleObject(target.process.0, 10000) },
        WAIT_OBJECT_0
    );
    let mut code = 1;
    assert_eq!(
        unsafe { GetExitCodeProcess(target.process.0, &mut code) },
        1
    );
    drop((target, streams, sentinel));
    let out = fs::read(dir.join("out")).unwrap();
    let err = fs::read(dir.join("err")).unwrap();
    fs::remove_dir_all(dir).unwrap();
    assert_eq!(code, 0, "{}", String::from_utf8_lossy(&err));
    (out, err)
}
