use super::{constants::MANAGED_SHUTDOWN_TIMEOUT, health::acknowledged, state::Server};
use crate::{
    contracts::{RootExit, ShutdownAdmission, StopReceipt},
    platform::Child,
    process_http::request_server_shutdown,
};
use std::{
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

pub(crate) struct Retirement {
    pub(crate) retired: bool,
    pub(crate) outcome: Result<(), String>,
}

// Only failures before physical settlement may return through the outer Result.
enum PhysicalStop {
    Unchanged(StopReceipt),
    Retired(Result<StopReceipt, String>),
}

impl PhysicalStop {
    fn receipt(self) -> Result<StopReceipt, String> {
        match self {
            Self::Unchanged(receipt) => Ok(receipt),
            Self::Retired(result) => result,
        }
    }
}

impl Server {
    // Settings changes and the external installer both hold the startup worker.
    // Drop the operation guard before either caller attempts a replacement launch.
    pub(crate) fn retire_for_external(&self) -> Result<Retirement, String> {
        let _operation = self.operation()?;
        let stop = stop_owned(
            self,
            StopPolicy::Replacement,
            MANAGED_SHUTDOWN_TIMEOUT,
            None,
        )?;
        Ok(Retirement {
            retired: matches!(stop, PhysicalStop::Retired(_)),
            outcome: stop.receipt().and_then(StopReceipt::require_clean),
        })
    }

    pub(crate) fn rollback_startup(&self, launch: &str) -> Result<StopReceipt, String> {
        stop_owned(
            self,
            StopPolicy::FailedStartup,
            MANAGED_SHUTDOWN_TIMEOUT,
            Some(launch),
        )?
        .receipt()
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
    stop_owned(server, policy, timeout, None)?.receipt()
}

fn stop_owned(
    server: &Server,
    policy: StopPolicy,
    timeout: Duration,
    startup_launch: Option<&str>,
) -> Result<PhysicalStop, String> {
    let mut state = server.owner()?;
    if startup_launch.is_some()
        && state.sidecar.is_some()
        && state
            .process_occurrence
            .as_ref()
            .map(|launch| launch.id.as_str())
            != startup_launch
    {
        return Err("Managed backend changed before startup rollback".into());
    }
    let Some(sidecar) = state.sidecar.as_mut() else {
        return Ok(PhysicalStop::Unchanged(StopReceipt::Inactive));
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
    if running
        && policy == StopPolicy::FailedStartup
        && startup_launch.is_none()
        && matches!(
            state.current,
            Some(crate::contracts::ManagedServerOutcome::Ready(_))
        )
    {
        return Err("Failed startup cannot retire an admitted backend".into());
    }
    if running
        && !state
            .process_occurrence
            .as_ref()
            .is_some_and(|launch| launch.pid == Some(pid) && launch.port == state.port)
    {
        return Err("Managed child does not match its launch occurrence".into());
    }
    // Before bind there is no authenticated listener to contact. Only the
    // tree held by this occurrence can be retired.
    if running && state.port.is_some() && policy != StopPolicy::FailedStartup {
        let launch = state
            .process_occurrence
            .as_ref()
            .ok_or("managed launch missing")?;
        let expected = launch.info(pid, state.sidecar_log_path.clone());
        let request = acknowledged(launch, &expected).and_then(|listening| {
            if !listening {
                return Err(format!(
                    "Managed launch {} has not acknowledged its listener",
                    launch.id
                ));
            }
            if launch.host == "[::1]" {
                return Err("The shutdown transport requires an IPv4 listener".into());
            }
            request_server_shutdown(expected.port, Some(&launch.id))
        });
        match request {
            Ok(ShutdownAdmission::Admitted) => {
                admitted = true;
                let exit = wait_for_child_exit(
                    &mut state.sidecar.as_mut().ok_or("managed child missing")?.child,
                    timeout,
                )?;
                if exit.is_none() && policy == StopPolicy::Replacement {
                    return Ok(PhysicalStop::Unchanged(StopReceipt::DeadlineExpired));
                }
            }
            Ok(ShutdownAdmission::Refused { status, detail })
                if policy == StopPolicy::Replacement =>
            {
                return Ok(PhysicalStop::Unchanged(StopReceipt::Refused {
                    status,
                    detail,
                }));
            }
            Err(detail) if policy == StopPolicy::Replacement => return Err(detail),
            other => eprintln!("overlay: emergency exit after shutdown request: {other:?}"),
        }
    }
    let sidecar = state.sidecar.as_mut().ok_or("managed child missing")?;
    let settlement = sidecar.settle()?;
    let classification = server.retire_settled(
        &mut state,
        if admitted {
            "shutdown_failed"
        } else {
            "early_exit"
        },
        (admitted || settlement.root.forced() || settlement.descendants_forced)
            .then_some("tauri-supervisor"),
        settlement,
    );
    Ok(PhysicalStop::Retired(classification.map(
        |classification| StopReceipt::Settled {
            root: match classification {
                "forced_exit" => RootExit::Forced,
                "graceful_exit" => RootExit::Graceful,
                "early_exit" => RootExit::AlreadyExited,
                _ => RootExit::ShutdownFailed,
            },
            status: settlement.root.status(),
            descendants_forced: settlement.descendants_forced,
        },
    )))
}
pub(crate) fn stop_server<R: Runtime>(app: &AppHandle<R>) {
    let server = app.state::<Server>();
    if let Err(err) = server
        .shutdown_operation()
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
