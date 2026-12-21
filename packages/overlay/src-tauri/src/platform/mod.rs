#[cfg(target_os = "macos")]
pub(crate) mod macos_webview_keyboard;
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x08000000;

use std::{
    process::{Child, Command, ExitStatus},
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TreeSettlement {
    pub(crate) root_status: ExitStatus,
    pub(crate) root_forced: bool,
    pub(crate) descendants_forced: bool,
}

/// The parent retains this owner through both root reaping and membership proof.
pub(crate) struct Sidecar {
    pub(crate) child: Child,
    #[cfg(windows)]
    job: windows::Job,
    #[cfg(windows)]
    assigned: bool,
    root_forced: bool,
    descendants_forced: bool,
}

impl Sidecar {
    pub(crate) fn spawn(command: &mut Command) -> Result<Self, String> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        let job = {
            use std::os::windows::process::CommandExt;
            command.creation_flags(
                CREATE_NO_WINDOW | windows_sys::Win32::System::Threading::CREATE_SUSPENDED,
            );
            windows::Job::new()?
        };
        let child = command.spawn().map_err(|error| error.to_string())?;
        Ok(Self {
            child,
            #[cfg(windows)]
            job,
            #[cfg(windows)]
            assigned: false,
            root_forced: false,
            descendants_forced: false,
        })
    }

    pub(crate) fn start(&mut self) -> Result<(), String> {
        #[cfg(windows)]
        {
            self.job.assign(&self.child)?;
            self.assigned = true;
            windows::resume_initial_thread(self.child.id())?;
        }
        Ok(())
    }

    pub(crate) fn settle(&mut self) -> Result<TreeSettlement, String> {
        let deadline = Instant::now() + Duration::from_secs(5);
        // Reap the root separately. Any remaining job/group members are then
        // descendants, including when the root exited before our first poll.
        if self.child.try_wait().map_err(|e| e.to_string())?.is_none() {
            self.child
                .kill()
                .map_err(|e| format!("Sidecar root termination failed: {e}"))?;
            self.root_forced = true;
        }
        let root_status = loop {
            if let Some(status) = self.child.try_wait().map_err(|e| e.to_string())? {
                break status;
            }
            if Instant::now() >= deadline {
                return Err(format!(
                    "Sidecar {} root settlement remains unresolved",
                    self.child.id()
                ));
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        // A Windows console host can briefly outlive the reaped command.
        // Allow normal job teardown within the existing settlement deadline.
        #[cfg(windows)]
        let drain_until = Instant::now() + Duration::from_millis(250);
        #[cfg(unix)]
        let pgid = -(self.child.id() as i32);
        loop {
            #[cfg(unix)]
            let empty = {
                if unsafe { kill(pgid, 9) } == 0 {
                    self.descendants_forced = true;
                    false
                } else {
                    let error = std::io::Error::last_os_error();
                    if error.raw_os_error() != Some(3) {
                        return Err(format!("Sidecar group {pgid}: {error}"));
                    }
                    true
                }
            };
            #[cfg(windows)]
            let empty = if !self.assigned || self.job.empty()? {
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
                    root_status,
                    root_forced: self.root_forced,
                    descendants_forced: self.descendants_forced,
                });
            }
            if Instant::now() >= deadline {
                return Err(format!(
                    "Sidecar {} tree settlement remains unresolved",
                    self.child.id()
                ));
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[cfg(unix)]
extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}

#[cfg(windows)]
mod windows {
    use std::{
        io,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::Child,
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD,
                THREADENTRY32,
            },
            JobObjects::*,
            Threading::{
                GetProcessIdOfThread, OpenThread, ResumeThread, THREAD_QUERY_LIMITED_INFORMATION,
                THREAD_SUSPEND_RESUME,
            },
        },
    };
    pub(super) struct Job(OwnedHandle);
    fn check(result: i32) -> Result<(), String> {
        if result == 0 {
            Err(io::Error::last_os_error().to_string())
        } else {
            Ok(())
        }
    }
    impl Job {
        pub(super) fn new() -> Result<Self, String> {
            let raw = unsafe { CreateJobObjectW(null(), null()) };
            if raw.is_null() {
                return Err(io::Error::last_os_error().to_string());
            }
            let job = Self(unsafe { OwnedHandle::from_raw_handle(raw) });
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            check(unsafe {
                SetInformationJobObject(
                    raw,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of_val(&limits) as u32,
                )
            })?;
            Ok(job)
        }
        pub(super) fn assign(&self, child: &Child) -> Result<(), String> {
            check(unsafe {
                AssignProcessToJobObject(self.0.as_raw_handle(), child.as_raw_handle())
            })
        }
        pub(super) fn terminate(&self) -> Result<(), String> {
            check(unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) })
        }
        pub(super) fn empty(&self) -> Result<bool, String> {
            let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            check(unsafe {
                QueryInformationJobObject(
                    self.0.as_raw_handle(),
                    JobObjectBasicAccountingInformation,
                    (&mut info as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    std::mem::size_of_val(&info) as u32,
                    null_mut(),
                )
            })?;
            Ok(info.ActiveProcesses == 0)
        }
    }

    // std::process::Child exposes only the process handle on stable Rust.
    // A freshly suspended process has one initial thread. Pin it and check
    // its owner again after opening so a stale thread ID cannot be resumed.
    pub(super) fn resume_initial_thread(pid: u32) -> Result<(), String> {
        let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error().to_string());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut entry = THREADENTRY32::default();
        entry.dwSize = std::mem::size_of_val(&entry) as u32;
        let mut more = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) };
        while more != 0 {
            if entry.th32OwnerProcessID == pid {
                let raw = unsafe {
                    OpenThread(
                        THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION,
                        0,
                        entry.th32ThreadID,
                    )
                };
                if raw.is_null() {
                    return Err(io::Error::last_os_error().to_string());
                }
                let thread = unsafe { OwnedHandle::from_raw_handle(raw) };
                if unsafe { GetProcessIdOfThread(thread.as_raw_handle()) } != pid {
                    return Err("Suspended sidecar thread owner changed".into());
                }
                if unsafe { ResumeThread(thread.as_raw_handle()) } != 1 {
                    return Err(format!(
                        "Cannot resume suspended sidecar {pid}: {}",
                        io::Error::last_os_error()
                    ));
                }
                return Ok(());
            }
            more = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) };
        }
        Err(format!(
            "Cannot identify initial thread for suspended sidecar {pid}"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Stdio;

    #[test]
    fn isolated_root_exit_and_forced_root_reap_have_distinct_receipts() {
        for force in [false, true] {
            let mut command = Command::new("sort");
            let mut owner = Sidecar::spawn(
                command
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null()),
            )
            .unwrap();
            owner.start().unwrap();
            if !force {
                assert!(owner.child.wait().unwrap().success());
            }
            let settlement = owner.settle().unwrap();
            assert_eq!(
                (
                    settlement.root_status.success(),
                    settlement.root_forced,
                    settlement.descendants_forced
                ),
                (!force, force, false)
            );
        }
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
        let mut owner = Sidecar::spawn(
            command
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null()),
        )
        .unwrap();
        owner.start().unwrap();
        let root = owner.child.wait().unwrap();
        assert_eq!(root.code(), Some(7));
        let settlement = owner.settle().unwrap();
        assert_eq!(
            settlement,
            TreeSettlement {
                root_status: root,
                root_forced: false,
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
        assert!(owner.job.empty().unwrap());
        #[cfg(unix)]
        assert_eq!(unsafe { kill(-(owner.child.id() as i32), 0) }, -1);
    }
}
