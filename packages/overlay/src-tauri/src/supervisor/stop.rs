use super::{
    constants::MANAGED_SHUTDOWN_TIMEOUT,
    health::acknowledged,
    state::{server_info_with_pid_and_log, Server, ServerState},
};
use crate::{
    contracts::{RootExit, ShutdownAdmission, StopReceipt},
    occurrence::terminalize_managed_process_occurrence,
    process_http::request_server_shutdown,
};
use std::{
    process::Child,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum StopPolicy {
    Replacement,
    FailedStartup,
    AppExit,
}

impl Server {
    // Caller owns the startup worker across both the stop and mode publication.
    pub(crate) fn retire_for_external(&self) -> Result<(), String> {
        let _operation = self.operation()?;
        stop_server_state(self, StopPolicy::Replacement)?.require_clean()
    }
}

pub(crate) fn stop_server_state(
    server: &Server,
    policy: StopPolicy,
) -> Result<StopReceipt, String> {
    stop_with_timeout(server, policy, MANAGED_SHUTDOWN_TIMEOUT)
}

pub(super) fn stop_with_timeout(
    server: &Server,
    policy: StopPolicy,
    timeout: Duration,
) -> Result<StopReceipt, String> {
    let mut state = server.owner()?;
    let Some(sidecar) = state.sidecar.as_mut() else {
        return Ok(StopReceipt::Inactive);
    };
    let pid = sidecar.child.id();
    let running = sidecar
        .child
        .try_wait()
        .map_err(|e| e.to_string())?
        .is_none();
    let mut admitted = false;
    // A failed startup may have collided with another listener. Reclaim only
    // the owned process tree, never send shutdown to an unacknowledged port.
    if running && policy != StopPolicy::FailedStartup {
        let launch = state
            .process_occurrence
            .as_ref()
            .ok_or("managed launch missing")?;
        let expected = server_info_with_pid_and_log(
            launch.port,
            pid,
            &launch.id,
            state.sidecar_log_path.clone(),
        );
        let request = acknowledged(launch, &expected).and_then(|listening| {
            if !listening {
                return Err(format!(
                    "Managed launch {} has not acknowledged its listener",
                    launch.id
                ));
            }
            request_server_shutdown(launch.port, Some(&launch.id))
        });
        match request {
            Ok(ShutdownAdmission::Admitted) => {
                admitted = true;
                let exit = wait_for_child_exit(
                    &mut state.sidecar.as_mut().ok_or("managed child missing")?.child,
                    timeout,
                )?;
                if exit.is_none() && policy == StopPolicy::Replacement {
                    return Ok(StopReceipt::DeadlineExpired);
                }
            }
            Ok(ShutdownAdmission::Refused { status, detail })
                if policy == StopPolicy::Replacement =>
            {
                return Ok(StopReceipt::Refused { status, detail });
            }
            Err(detail) if policy == StopPolicy::Replacement => return Err(detail),
            other => eprintln!("overlay: emergency exit after shutdown request: {other:?}"),
        }
    }
    let sidecar = state.sidecar.as_mut().ok_or("managed child missing")?;
    let settlement = sidecar.settle()?;
    let classification = if let Some(occurrence) = state.process_occurrence.as_ref() {
        terminalize_managed_process_occurrence(
            occurrence,
            if admitted {
                "shutdown_failed"
            } else {
                "early_exit"
            },
            (admitted || settlement.root_forced || settlement.descendants_forced)
                .then_some("tauri-supervisor"),
            Some(settlement),
        )?
    } else {
        "early_exit"
    };
    *state = ServerState::default();
    Ok(StopReceipt::Settled {
        root: match classification {
            "forced_exit" => RootExit::Forced,
            "graceful_exit" => RootExit::Graceful,
            "early_exit" if !running => RootExit::AlreadyExited,
            _ => RootExit::ShutdownFailed,
        },
        status: settlement.root_status,
        descendants_forced: settlement.descendants_forced,
    })
}
pub(crate) fn stop_server<R: Runtime>(app: &AppHandle<R>) {
    let server = app.state::<Server>();
    if let Err(err) = server
        .operation()
        .and_then(|_guard| stop_server_state(&server, StopPolicy::AppExit))
    {
        eprintln!("overlay: failed to preserve managed process terminal evidence: {err}");
    }
}
fn wait_for_child_exit(
    child: &mut Child,
    timeout: Duration,
) -> Result<Option<std::process::ExitStatus>, String> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(Some(status)),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    return Ok(None);
                }
                thread::sleep(Duration::from_millis(100));
            }
            Err(err) => return Err(err.to_string()),
        }
    }
}
