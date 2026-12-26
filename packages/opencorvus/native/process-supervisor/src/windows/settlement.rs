use super::handles::SuspendedTarget;
use super::job::job_active_process_count;
use super::protocol::{LaunchRequest, TerminalOutcome};
use super::receipts::publish_settlement_marker;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{GetLastError, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::JobObjects::TerminateJobObject;
use windows_sys::Win32::System::Threading::{Sleep, WaitForSingleObject};

pub(super) fn cancellation_requested(cancel_file: &str) -> bool {
    std::path::Path::new(cancel_file).exists()
}

pub(super) fn cancellation_reason(
    owner: HANDLE,
    cancel_file: &str,
) -> Result<Option<&'static str>, String> {
    match unsafe { WaitForSingleObject(owner, 0) } {
        WAIT_OBJECT_0 => Ok(Some("owner_exited")),
        WAIT_TIMEOUT => std::path::Path::new(cancel_file)
            .try_exists()
            .map(|requested| requested.then_some("cancel_requested"))
            .map_err(|error| format!("Observe cancellation failed: {error}")),
        status => Err(format!("Runtime owner observation failed (wait={status})")),
    }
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

// A launch can outlive its original execution deadline. Start the cleanup
// budget only at actual termination, including autonomous owner-death cleanup.
// Re-entering failure settlement must never extend this occurrence's budget.
pub(super) struct SettlementBudget {
    milliseconds: u64,
    deadline: std::cell::Cell<Option<Instant>>,
}

impl SettlementBudget {
    pub(super) fn new(milliseconds: u64) -> Self {
        Self {
            milliseconds,
            deadline: std::cell::Cell::new(None),
        }
    }

    pub(super) fn check(&self, cancel_file: &str) -> Result<(), String> {
        let start = Instant::now();
        // Establish ownership before any fallible file or clock observation.
        self.start(start);
        let external = if cancel_file.is_empty() {
            None
        } else {
            match std::fs::read_to_string(cancel_file) {
                Ok(raw) => {
                    let absolute = raw.parse::<u128>().map_err(|e| e.to_string())?;
                    let now = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map_err(|e| e.to_string())?
                        .as_millis();
                    Some(absolute.saturating_sub(now))
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(e.to_string()),
            }
        };
        self.check_at(start, external, Instant::now())
    }

    fn start(&self, now: Instant) -> Instant {
        let deadline = self.deadline.get().unwrap_or_else(|| {
            now.checked_add(Duration::from_millis(self.milliseconds))
                .unwrap_or(now)
        });
        self.deadline.set(Some(deadline));
        deadline
    }

    pub(super) fn check_at(
        &self,
        start: Instant,
        remaining_ms: Option<u128>,
        now: Instant,
    ) -> Result<(), String> {
        let mut limit = self.start(start);
        if let Some(ms) = remaining_ms {
            let duration = Duration::from_millis(ms.min(self.milliseconds as u128) as u64);
            if let Some(external) = start.checked_add(duration) {
                limit = limit.min(external);
                self.deadline.set(Some(limit));
            }
        }
        if now >= limit {
            return Err("Job membership remains unresolved at settlement deadline".into());
        }
        Ok(())
    }
}

pub(super) fn wait_for_job_active_process_zero(
    budget: &SettlementBudget,
    job: HANDLE,
    cancel_file: &str,
    owner: Option<HANDLE>,
    cancellation_applied: &mut bool,
) -> Result<(), String> {
    loop {
        if job_active_process_count(job)? == 0 {
            return Ok(());
        }
        if *cancellation_applied {
            budget.check(cancel_file)?;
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

pub(super) fn settle_suspended_cancellation(
    budget: &SettlementBudget,
    request: &LaunchRequest,
    target: &SuspendedTarget,
    identity: &str,
    ready: bool,
    reason: &'static str,
) -> Result<u32, String> {
    let mut cancelled = false;
    terminate_job_once(target.job.0, &mut cancelled)?;
    wait_for_job_active_process_zero(
        budget,
        target.job.0,
        &request.cancel_file,
        None,
        &mut cancelled,
    )?;
    publish_settlement_marker(
        request,
        target.pid,
        Some(identity),
        ready,
        TerminalOutcome::CancelledBeforeExecution { reason },
    )?;
    Ok(1)
}

pub(super) fn settle_target_after_failure(
    budget: &SettlementBudget,
    operation: &'static str,
    primary: String,
    request: &LaunchRequest,
    target: &SuspendedTarget,
    identity: Option<&str>,
    ready: bool,
) -> String {
    let mut cancelled = false;
    let cleanup = terminate_job_once(target.job.0, &mut cancelled)
        .and_then(|()| {
            wait_for_job_active_process_zero(
                budget,
                target.job.0,
                &request.cancel_file,
                None,
                &mut cancelled,
            )
        })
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
