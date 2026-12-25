use super::handles::Handle;
use super::identity::{process_instance_id, ProcessIdentity};
use super::protocol::{Request, READY_PROTOCOL};
use super::supervise::run_request;
use super::tree::{terminate_process_tree, CleanupError};
use std::ptr::null_mut;
use std::{env, fs};
use windows_sys::Win32::Foundation::{GetLastError, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::JobObjects::IsProcessInJob;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};

pub fn main() {
    let mut args = env::args().skip(1);
    match (args.next().as_deref(), args.next()) {
        (Some("--detached-capability"), None) => {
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
        (Some("--version"), None) => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            std::process::exit(0);
        }
        (Some("--request"), Some(request_path)) => {
            let body = match fs::read_to_string(&request_path) {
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
            let Some(budget_ms) = args
                .next()
                .and_then(|arg| arg.parse::<u64>().ok())
                .filter(|ms| *ms > 0)
            else {
                eprintln!("request requires a positive settlement budget in milliseconds");
                std::process::exit(2);
            };
            match run_request(request, budget_ms) {
                Ok(code) => std::process::exit(code as i32),
                Err(err) => {
                    eprintln!("opencorvus process supervisor failed: {err}");
                    std::process::exit(125);
                }
            }
        }
        (Some("--process-instance-id"), Some(pid)) => {
            let pid = match pid.parse::<u32>() {
                Ok(pid) if pid > 0 => pid,
                _ => {
                    eprintln!("invalid process id for --process-instance-id");
                    std::process::exit(2);
                }
            };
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
        (Some("--kill-tree"), Some(pid)) => {
            let pid = match pid.parse::<u32>() {
                Ok(pid) if pid > 0 => pid,
                _ => {
                    eprintln!("invalid process id for --kill-tree");
                    std::process::exit(2);
                }
            };
            let Some(creation_time) = args
                .next()
                .filter(|arg| arg == "--creation-time")
                .and_then(|_| args.next())
                .and_then(|arg| arg.parse::<u64>().ok())
                .filter(|ticks| *ticks > 0 && args.next().is_none())
            else {
                eprintln!("--kill-tree requires --creation-time <ticks>");
                std::process::exit(2);
            };
            match terminate_process_tree(ProcessIdentity { pid, creation_time }) {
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
        _ => {
            eprintln!(
                "usage: opencorvus-process-supervisor --version | --request <json> | --process-instance-id <pid> | --kill-tree <pid> --creation-time <ticks>"
            );
            std::process::exit(2);
        }
    }
}
