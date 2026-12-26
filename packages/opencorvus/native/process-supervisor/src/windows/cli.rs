use super::handles::Handle;
use super::identity::{process_instance_id, ProcessIdentity};
use super::protocol::{Request, READY_PROTOCOL};
use super::supervise::run_request;
use super::tree::{terminate_tree_until, CleanupDeadline, CleanupError};
use std::ffi::OsStr;
use std::ptr::null_mut;
use std::{env, fs};
use windows_sys::Win32::Foundation::{GetLastError, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::JobObjects::IsProcessInJob;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};

fn usage() -> ! {
    eprintln!(
        "usage: opencorvus-process-supervisor --version | --detached-capability | \
         --request <json-path> <settlement-budget-ms> | --process-instance-id <pid> | \
         --kill-tree <pid> --creation-time <ticks> --deadline-ms <unix-ms>"
    );
    std::process::exit(2)
}

fn positive<T: std::str::FromStr + Default + PartialOrd>(value: &OsStr) -> T {
    value
        .to_str()
        .and_then(|s| s.parse().ok())
        .filter(|n| *n > T::default())
        .unwrap_or_else(|| usage())
}

pub fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [flag] if flag == "--detached-capability" => {
            let mut contained = 0;
            let observed =
                unsafe { IsProcessInJob(GetCurrentProcess(), null_mut(), &mut contained) };
            let containment = if observed == 0 {
                "unobservable"
            } else if contained != 0 {
                "contained"
            } else {
                "independent"
            };
            println!(
                "{}",
                serde_json::json!({ "protocol": READY_PROTOCOL, "containment": containment })
            );
            std::process::exit(0);
        }
        [flag] if flag == "--version" => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            std::process::exit(0);
        }
        [flag, request_path, budget] if flag == "--request" => {
            let budget_ms = positive(budget);
            let body = match fs::read_to_string(request_path) {
                Ok(body) => body,
                Err(err) => {
                    eprintln!("read request failed: {err}");
                    std::process::exit(2);
                }
            };
            let request: Request = match serde_json::from_str(&body) {
                Ok(request) => request,
                Err(err) => {
                    eprintln!("parse request failed: {err}");
                    std::process::exit(2);
                }
            };
            match run_request(request, budget_ms) {
                Ok(code) => std::process::exit(code as i32),
                Err(err) => {
                    eprintln!("opencorvus process supervisor failed: {err}");
                    std::process::exit(125);
                }
            }
        }
        [flag, pid] if flag == "--process-instance-id" => {
            let pid = positive::<u32>(pid);
            let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if process.is_null() || process == INVALID_HANDLE_VALUE {
                let error = unsafe { GetLastError() };
                eprintln!("OpenProcess(identity {pid}) failed (win32={error})");
                std::process::exit(125);
            }
            match process_instance_id(Handle(process).0) {
                Ok(identity) => {
                    println!("{identity}");
                    std::process::exit(0);
                }
                Err(err) => {
                    eprintln!("read process identity failed: {err}");
                    std::process::exit(125);
                }
            }
        }
        [flag, pid, creation, ticks, deadline_flag, deadline]
            if flag == "--kill-tree"
                && creation == "--creation-time"
                && deadline_flag == "--deadline-ms" =>
        {
            let owner = ProcessIdentity {
                pid: positive(pid),
                creation_time: positive(ticks),
            };
            match CleanupDeadline::from_unix_ms(positive(deadline))
                .map_err(CleanupError::from)
                .and_then(|limit| terminate_tree_until(owner, limit))
            {
                Ok(()) => std::process::exit(0),
                Err(CleanupError::OwnerIdentityMismatch) => {
                    eprintln!("owner_identity_mismatch");
                    std::process::exit(126);
                }
                Err(CleanupError::Unresolved(err)) => {
                    eprintln!("opencorvus process tree cleanup failed: {err}");
                    std::process::exit(125);
                }
            }
        }
        _ => usage(),
    }
}
