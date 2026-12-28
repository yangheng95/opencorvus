use super::arguments::launch_request;
use super::handles::SuspendedTarget;
use super::identity::process_instance_id;
use super::protocol::{LaunchRequest, Request, TerminalOutcome};
use super::receipts::{
    publish_pre_target_settlement_marker, publish_pre_target_settlement_marker_fields,
    publish_ready_marker, publish_root_exit, publish_settlement_marker, ReadyMarkerSpec,
};
use super::settlement::{
    cancellation_reason, settle_suspended_cancellation, settle_target_after_failure,
    terminate_job_once, wait_for_job_active_process_zero, SettlementBudget,
};
use super::spawn::prepare_target;
use super::transfer::{commit_transfer_if_requested, TransferError};
use windows_sys::Win32::Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, ResumeThread, WaitForSingleObject,
};

fn pre_target_identity(request: &Request) -> (String, String, String) {
    match request {
        Request::Shell(request) | Request::GatedShell { request, .. } => (
            request.launch_failed_file.clone(),
            request.request_id.clone(),
            request.runtime_occurrence_id.clone(),
        ),
        Request::Command {
            launch_failed_file,
            request_id,
            runtime_occurrence_id,
            ..
        } => (
            launch_failed_file.clone(),
            request_id.clone(),
            runtime_occurrence_id.clone(),
        ),
    }
}

// Breakaway begins at successor Job configuration. Once the
// successor exits, terminate provisional members and arm the existing budget.
// The former owner's cancellation file no longer controls this Job.
fn settle_transferred_job(
    budget: &SettlementBudget,
    target: &SuspendedTarget,
) -> Result<(), String> {
    let mut terminated = false;
    terminate_job_once(target.job.0, &mut terminated)?;
    wait_for_job_active_process_zero(budget, target.job.0, "", None, &mut terminated).map(|_| ())
}

fn record_exit(
    request: &LaunchRequest,
    target: &SuspendedTarget,
    identity: &str,
) -> Result<u32, (&'static str, String)> {
    let mut code = 0;
    if unsafe { GetExitCodeProcess(target.process.0, &mut code) } == 0 {
        return Err((
            "exit_code",
            format!(
                "GetExitCodeProcess failed: {}",
                std::io::Error::last_os_error()
            ),
        ));
    }
    publish_root_exit(request, target.pid, identity, code).map_err(|error| ("root_exit", error))?;
    Ok(code)
}

pub(super) fn finish_transfer(
    budget: &SettlementBudget,
    request: &LaunchRequest,
    target: &SuspendedTarget,
    identity: &str,
) -> Result<u32, String> {
    let evidence = record_exit(request, target, identity);
    let settlement = settle_transferred_job(budget, target);
    match evidence {
        Ok(code) => settlement.map(|()| code),
        Err((operation, primary)) => {
            let result = settlement.and_then(|()| {
                publish_settlement_marker(
                    request,
                    target.pid,
                    Some(identity),
                    true,
                    TerminalOutcome::SupervisorFailure {
                        operation,
                        message: &primary,
                    },
                )
            });
            Err(match result {
                Ok(()) => primary,
                Err(cleanup) => format!("{primary}; transferred job settlement failed: {cleanup}"),
            })
        }
    }
}

pub(super) fn run_request(request: Request, budget_ms: u64) -> Result<u32, String> {
    let budget = SettlementBudget::new(budget_ms);
    let (launch_failed_file, request_id, runtime_occurrence_id) = pre_target_identity(&request);
    let request = match launch_request(request) {
        Ok(request) => request,
        Err(primary) => {
            let primary = String::from(primary);
            if !launch_failed_file.is_empty() && !runtime_occurrence_id.is_empty() {
                if let Err(marker) = publish_pre_target_settlement_marker_fields(
                    &launch_failed_file,
                    &request_id,
                    &runtime_occurrence_id,
                ) {
                    return Err(format!(
                        "{primary}; publish pre-target active-process-zero marker failed: {marker}"
                    ));
                }
            }
            return Err(primary);
        }
    };
    let prepared = if request.runtime_occurrence_id.trim().is_empty()
        || request.owner_process_instance_id.trim().is_empty()
    {
        Err("runtime owner occurrence identity is missing".into())
    } else {
        prepare_target(&request)
    };
    let (owner, target, helper_instance_id) = match prepared {
        Ok(prepared) => prepared,
        Err(primary) => {
            if let Err(marker) = publish_pre_target_settlement_marker(&request) {
                return Err(format!(
                    "{primary}; publish pre-target active-process-zero marker failed: {marker}"
                ));
            }
            return Err(primary);
        }
    };

    let target_instance_id = match process_instance_id(target.process.0) {
        Ok(value) => value,
        Err(error) => {
            return Err(settle_target_after_failure(
                &budget, "identity", error, &request, &target, None, false,
            ))
        }
    };

    // Observe the verified process handle both before and after publishing
    // readiness. Neither cancellation path resumes the suspended target.
    let check_suspended = |ready| {
        cancellation_reason(owner.0, &request.cancel_file).map_err(|error| {
            settle_target_after_failure(
                &budget,
                "owner",
                error,
                &request,
                &target,
                Some(&target_instance_id),
                ready,
            )
        })
    };
    if let Some(reason) = check_suspended(false)? {
        return settle_suspended_cancellation(
            &budget,
            &request,
            &target,
            &target_instance_id,
            false,
            reason,
        );
    }
    if let Err(error) = publish_ready_marker(ReadyMarkerSpec {
        request: &request,
        target_pid: target.pid,
        target_process_instance_id: &target_instance_id,
    }) {
        return Err(settle_target_after_failure(
            &budget,
            "ready",
            error,
            &request,
            &target,
            Some(&target_instance_id),
            false,
        ));
    }

    let fail = |operation, error| {
        settle_target_after_failure(
            &budget,
            operation,
            error,
            &request,
            &target,
            Some(&target_instance_id),
            true,
        )
    };
    if let Some(reason) = check_suspended(true)? {
        return settle_suspended_cancellation(
            &budget,
            &request,
            &target,
            &target_instance_id,
            true,
            reason,
        );
    }
    if unsafe { ResumeThread(target.thread.0) } == u32::MAX {
        return Err(fail(
            "resume",
            format!("ResumeThread failed: {}", std::io::Error::last_os_error()),
        ));
    }
    let mut transferred = false;
    let mut cancelled = false;
    let mut root_cancellation_reason: Option<&'static str> = None;
    loop {
        match unsafe { WaitForSingleObject(target.process.0, 20) } {
            WAIT_OBJECT_0 => break,
            WAIT_TIMEOUT => (),
            _ => {
                let error = format!("Target wait failed: {}", std::io::Error::last_os_error());
                return Err(if transferred {
                    error
                } else {
                    fail("wait", error)
                });
            }
        }
        if transferred {
            continue;
        }
        let mut cancellation = cancellation_reason(owner.0, &request.cancel_file)
            .map_err(|error| fail("owner", error))?;
        if cancellation.is_none() && !cancelled {
            match commit_transfer_if_requested(
                &request,
                &target,
                &target_instance_id,
                &helper_instance_id,
                owner.0,
            ) {
                Ok(committed) => transferred = committed,
                Err(TransferError::Cancelled(reason)) => cancellation = Some(reason),
                Err(error) => return Err(fail("transfer", error.to_string())),
            }
        }
        if let Some(reason) = cancellation {
            if root_cancellation_reason.is_none() {
                root_cancellation_reason = Some(reason);
            }
            terminate_job_once(target.job.0, &mut cancelled)
                .map_err(|error| fail("cancel", error))?;
            wait_for_job_active_process_zero(
                &budget,
                target.job.0,
                &request.cancel_file,
                None,
                &mut cancelled,
            )
            .map_err(|error| fail("cancel", error))?;
        }
    }
    let code = if transferred {
        finish_transfer(&budget, &request, &target, &target_instance_id)?
    } else {
        let code = record_exit(&request, &target, &target_instance_id)
            .map_err(|(operation, error)| fail(operation, error))?;
        if request.terminate_children_on_root_exit || request.detached {
            terminate_job_once(target.job.0, &mut cancelled)
                .map_err(|error| fail("terminate", error))?;
        }
        let descendant_reason = wait_for_job_active_process_zero(
            &budget,
            target.job.0,
            &request.cancel_file,
            Some(owner.0),
            &mut cancelled,
        )
        .map_err(|error| fail("membership", error))?;
        root_cancellation_reason = root_cancellation_reason.or(descendant_reason);
        code
    };
    publish_settlement_marker(
        &request,
        target.pid,
        Some(&target_instance_id),
        true,
        TerminalOutcome::TargetExit {
            cancellation_reason: root_cancellation_reason,
        },
    )?;
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{env, fs};

    #[test]
    fn missing_owner_instance_publishes_correlated_pre_target_receipt() {
        let pid = std::process::id();
        let dir = env::temp_dir().join(format!("oc-missing-owner-{pid}"));
        fs::create_dir(&dir).unwrap();
        let receipt = dir.join("launch-failed.json");
        let request = serde_json::from_value(json!({
            "kind":"command", "executable":"cmd.exe", "args":[], "detached":false,
            "cancel_file":dir.join("cancel"), "ready_file":dir.join("ready.json"),
            "launch_failed_file":receipt, "settled_file":dir.join("settled.json"),
            "request_id":"missing-owner", "owner_pid":pid,
            "owner_process_instance_id":"", "runtime_occurrence_id":"observed"
        }))
        .unwrap();
        let outcome = run_request(request, 5000);
        let bytes = fs::read(&receipt);
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            outcome,
            Err("runtime owner occurrence identity is missing".into())
        );
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&bytes.unwrap()).unwrap(),
            json!({
                "protocol":1, "request_id":"missing-owner", "helper_pid":pid,
                "stage":"target_not_created", "active_processes":0, "runtime_occurrence_id":"observed"
            })
        );
    }
}
