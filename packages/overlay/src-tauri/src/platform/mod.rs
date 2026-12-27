#[cfg(target_os = "macos")]
pub(crate) mod macos_webview_keyboard;
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x08000000;

use std::{
    process::{Command, ExitStatus},
    time::{Duration, Instant},
};

#[cfg(unix)]
pub(crate) use unix::Child;
#[cfg(windows)]
pub(crate) use windows::Child;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TerminationObservation {
    AlreadyExited(ExitStatus),
    ForcedTermination(ExitStatus),
}

impl TerminationObservation {
    pub(crate) fn status(self) -> ExitStatus {
        match self {
            Self::AlreadyExited(status) | Self::ForcedTermination(status) => status,
        }
    }
    pub(crate) fn forced(self) -> bool {
        matches!(self, Self::ForcedTermination(_))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TreeSettlement {
    pub(crate) root: TerminationObservation,
    pub(crate) descendants_forced: bool,
}

/// The parent retains this owner through both root reaping and membership proof.
pub(crate) struct Sidecar {
    pub(crate) child: Child,
    #[cfg(windows)]
    job: windows::Job,
    termination_requested: bool,
    #[cfg(windows)]
    descendants_forced: bool,
}

const SETTLEMENT_TIMEOUT: Duration = Duration::from_secs(5);

impl Sidecar {
    pub(crate) fn spawn(
        command: &mut Command,
        log: Option<std::fs::File>,
        piped: bool,
    ) -> Result<Self, String> {
        #[cfg(unix)]
        let child = {
            use std::os::unix::process::CommandExt;
            use std::process::Stdio;
            command
                .process_group(0)
                .stdin(if piped { Stdio::piped() } else { Stdio::null() });
            if let Some(log) = log {
                command
                    .stderr(log.try_clone().map_err(|e| e.to_string())?)
                    .stdout(log);
            } else {
                command.stdout(Stdio::null()).stderr(Stdio::null());
            }
            Child::new(command.spawn().map_err(|e| e.to_string())?)
        };
        #[cfg(windows)]
        let job = windows::Job::new()?;
        #[cfg(windows)]
        let child = job
            .spawn(command, log, piped)
            .map_err(|e| format!("CreateProcessW: {e}"))?;
        Ok(Self {
            child,
            #[cfg(windows)]
            job,
            termination_requested: false,
            #[cfg(windows)]
            descendants_forced: false,
        })
    }

    pub(crate) fn start(&mut self) -> Result<(), String> {
        #[cfg(windows)]
        {
            self.child.resume()?;
        }
        Ok(())
    }

    fn poll_root(&mut self, deadline: Instant) -> Result<Option<ExitStatus>, String> {
        #[cfg(unix)]
        let result = self.child.try_wait_until(deadline);
        #[cfg(windows)]
        let result = {
            let _ = deadline;
            self.child.try_wait()
        };
        result.map_err(|error| error.to_string())
    }

    // The first live observation is only admission to terminate. A natural
    // exit may still win before the kernel accepts our request.
    fn terminate_root(&mut self, deadline: Instant) -> Result<TerminationObservation, String> {
        if !self.termination_requested {
            match self.child.kill() {
                Ok(()) => self.termination_requested = true,
                Err(error) => {
                    if let Some(status) = self.poll_root(deadline)? {
                        return Ok(TerminationObservation::AlreadyExited(status));
                    }
                    return Err(format!("Sidecar root termination failed: {error}"));
                }
            }
        }
        loop {
            if let Some(status) = self.poll_root(deadline)? {
                #[cfg(windows)]
                let killed = status.code() == Some(windows::TERMINATION_CODE as i32);
                #[cfg(unix)]
                let killed = {
                    use std::os::unix::process::ExitStatusExt;
                    status.signal() == Some(9)
                };
                return Ok(if self.termination_requested && killed {
                    TerminationObservation::ForcedTermination(status)
                } else {
                    TerminationObservation::AlreadyExited(status)
                });
            }
            if Instant::now() >= deadline {
                return Err(format!(
                    "Sidecar {} root settlement remains unresolved",
                    self.child.id()
                ));
            }
            std::thread::sleep(
                Duration::from_millis(20).min(deadline.saturating_duration_since(Instant::now())),
            );
        }
    }

    pub(crate) fn settle(&mut self) -> Result<TreeSettlement, String> {
        let deadline = Instant::now() + SETTLEMENT_TIMEOUT;
        let root = match self.poll_root(deadline)? {
            Some(status) if !self.termination_requested => {
                TerminationObservation::AlreadyExited(status)
            }
            _ => self.terminate_root(deadline)?,
        };
        // A Windows console host can briefly outlive the reaped command.
        // Allow normal job teardown within the existing settlement deadline.
        #[cfg(windows)]
        let drain_until = Instant::now() + Duration::from_millis(250);
        loop {
            #[cfg(unix)]
            let empty = self.child.group_drained().map_err(|e| e.to_string())?;
            #[cfg(windows)]
            let empty = if self.job.active_processes()? == 0 {
                true
            } else {
                if Instant::now() >= drain_until && !self.descendants_forced {
                    self.job.terminate()?;
                    self.descendants_forced = true;
                }
                false
            };
            if empty {
                return Ok(TreeSettlement {
                    root,
                    #[cfg(unix)]
                    descendants_forced: self.child.descendants_forced,
                    #[cfg(windows)]
                    descendants_forced: self.descendants_forced,
                });
            }
            if Instant::now() >= deadline {
                return Err(format!(
                    "Sidecar {} tree settlement remains unresolved",
                    self.child.id()
                ));
            }
            std::thread::sleep(
                Duration::from_millis(20).min(deadline.saturating_duration_since(Instant::now())),
            );
        }
    }
}

#[cfg(unix)]
extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}

#[cfg(unix)]
mod unix;

#[cfg(windows)]
mod windows;

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn closing_job_before_resume_reaps_the_suspended_root() {
        let mut owner = Sidecar::spawn(&mut Command::new("sort.exe"), None, true).unwrap();
        assert_eq!(owner.job.active_processes().unwrap(), 1);
        drop(owner.job);
        assert!(owner.child.wait().unwrap().code().is_some());
    }

    #[test]
    fn isolated_root_exit_and_forced_root_reap_have_distinct_receipts() {
        for force in [false, true] {
            let mut command = Command::new(if cfg!(windows) { "sort.exe" } else { "sort" });
            let mut owner = Sidecar::spawn(&mut command, None, true).unwrap();
            owner.start().unwrap();
            if !force {
                assert!(owner.child.wait().unwrap().success());
            }
            let settlement = owner.settle().unwrap();
            let directory = tempfile::tempdir().unwrap();
            let launch = crate::occurrence::prepare_managed_process_occurrence(
                directory.path(),
                7878,
                std::path::Path::new("server"),
                directory.path(),
            )
            .unwrap();
            assert_eq!(
                crate::occurrence::terminalize_managed_process_occurrence(
                    &launch,
                    "early_exit",
                    None,
                    Some(settlement)
                )
                .unwrap(),
                if force { "forced_exit" } else { "early_exit" }
            );
            assert_eq!(
                (
                    settlement.root.status().success(),
                    settlement.root.forced(),
                    settlement.descendants_forced
                ),
                (!force, force, false)
            );
        }
    }

    #[test]
    fn natural_exit_between_stop_observation_and_termination_keeps_its_status() {
        let mut command = Command::new(if cfg!(windows) { "sort.exe" } else { "sort" });
        let mut owner = Sidecar::spawn(&mut command, None, true).unwrap();
        owner.start().unwrap();
        assert_eq!(owner.child.try_wait().unwrap(), None);
        drop(owner.child.stdin.take());
        let natural = owner.child.wait().unwrap();
        assert_eq!(
            owner
                .terminate_root(Instant::now() + Duration::from_secs(5))
                .unwrap(),
            TerminationObservation::AlreadyExited(natural)
        );
        assert_eq!(
            owner.settle().unwrap().root,
            TerminationObservation::AlreadyExited(natural)
        );
    }

    #[test]
    fn root_first_shutdown_preserves_status_and_reclaims_remaining_members() {
        #[cfg(windows)]
        let mut command = {
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/d", "/c", "start /b ping 127.0.0.1 -n 30 >NUL & exit /b 7"]);
            cmd
        };
        #[cfg(unix)]
        let mut command = {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", "sleep 30 & exit 7"]);
            cmd
        };
        let mut owner = Sidecar::spawn(&mut command, None, false).unwrap();
        owner.start().unwrap();
        let root = owner.child.wait().unwrap();
        assert_eq!(root.code(), Some(7));
        let settlement = owner.settle().unwrap();
        assert_eq!(
            settlement,
            TreeSettlement {
                root: TerminationObservation::AlreadyExited(root),
                descendants_forced: true
            }
        );
        assert_eq!(owner.settle().unwrap(), settlement);
        let directory = tempfile::tempdir().unwrap();
        let launch = crate::occurrence::prepare_managed_process_occurrence(
            directory.path(),
            7878,
            std::path::Path::new("server"),
            directory.path(),
        )
        .unwrap();
        let state = crate::occurrence::terminalize_managed_process_occurrence(
            &launch,
            "early_exit",
            Some("health-observer"),
            Some(settlement),
        )
        .unwrap();
        let evidence: serde_json::Value =
            serde_json::from_slice(&std::fs::read(launch.path).unwrap()).unwrap();
        assert_eq!(state, "early_exit");
        assert_eq!(evidence["exit_code"], 7);
        assert_eq!(evidence["shutdown_reason"], "descendants_forced=true");
        #[cfg(windows)]
        assert_eq!(owner.job.active_processes().unwrap(), 0);
        #[cfg(unix)]
        assert_eq!(unsafe { kill(-(owner.child.id() as i32), 0) }, -1);
    }
}
