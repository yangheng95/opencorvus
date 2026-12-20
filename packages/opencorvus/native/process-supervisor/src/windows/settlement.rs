use super::handles::SuspendedTarget;
use super::job::job_active_process_count;
use super::protocol::{LaunchRequest, TerminalOutcome};
use super::receipts::publish_settlement_marker;
use windows_sys::Win32::Foundation::{GetLastError, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::JobObjects::TerminateJobObject;
use windows_sys::Win32::System::Threading::{Sleep, WaitForSingleObject};

pub(super) fn cancellation_requested(cancel_file: &str) -> bool {
    std::path::Path::new(cancel_file).exists()
}

pub(super) fn terminate_job_once(
    job: HANDLE,
    cancellation_applied: &mut bool,
) -> Result<(), String> {
    if *cancellation_applied {
        return Ok(());
    }
    let terminated = unsafe { TerminateJobObject(job, 1) };
    if terminated == 0 {
        let error = unsafe { GetLastError() };
        return Err(format!("TerminateJobObject failed (win32={error})"));
    }
    *cancellation_applied = true;
    Ok(())
}

pub(super) fn wait_for_job_active_process_zero(
    job: HANDLE,
    cancel_file: &str,
    owner: Option<HANDLE>,
    cancellation_applied: &mut bool,
) -> Result<(), String> {
    let mut cancellation_started = None;
    loop {
        if *cancellation_applied
            && cancellation_started
                .get_or_insert_with(std::time::Instant::now)
                .elapsed()
                >= std::time::Duration::from_secs(4)
        {
            return Err("Job membership remains unresolved after termination".into());
        }
        if job_active_process_count(job)? == 0 {
            return Ok(());
        }
        let owner_dead = match owner.map(|handle| unsafe { WaitForSingleObject(handle, 0) }) {
            None | Some(WAIT_TIMEOUT) => false,
            Some(WAIT_OBJECT_0) => true,
            Some(status) => {
                return Err(format!(
                    "Runtime owner observation failed during job cleanup (wait={status})"
                ))
            }
        };
        if owner_dead || cancellation_requested(cancel_file) {
            terminate_job_once(job, cancellation_applied)?;
        }
        unsafe { Sleep(10) };
    }
}

pub(super) fn settle_target_after_failure(
    operation: &'static str,
    primary: String,
    request: &LaunchRequest,
    target: &SuspendedTarget,
    identity: Option<&str>,
    ready: bool,
) -> String {
    let mut cancelled = false;
    let cleanup = terminate_job_once(target.job.0, &mut cancelled)
        .and_then(|()| wait_for_job_active_process_zero(target.job.0, "", None, &mut cancelled))
        .and_then(|()| {
            publish_settlement_marker(
                request,
                target.pid,
                identity,
                ready,
                TerminalOutcome::SupervisorFailure {
                    operation,
                    message: &primary,
                },
            )
        });
    match cleanup {
        Ok(()) => primary,
        Err(cleanup) => format!("{primary}; managed physical settlement failed: {cleanup}"),
    }
}
