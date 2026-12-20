#[cfg(target_os = "macos")]
pub(crate) mod macos_webview_keyboard;
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x08000000;

use std::{
    process::{Child, Command, ExitStatus},
    time::{Duration, Instant},
};

/// The parent retains this owner through both root reaping and membership proof.
pub(crate) struct Sidecar {
    pub(crate) child: Child,
    #[cfg(windows)]
    job: windows::Job,
    #[cfg(windows)]
    assigned: bool,
    pub(crate) forced: bool,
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
            forced: false,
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

    pub(crate) fn settle(&mut self) -> Result<ExitStatus, String> {
        let deadline = Instant::now() + Duration::from_secs(5);
        let status = self.child.try_wait().map_err(|e| e.to_string())?;
        self.forced |= status.is_none();
        #[cfg(windows)]
        if self.assigned {
            self.job.terminate()?;
        } else if status.is_none() {
            // Assignment failed while the only thread was still suspended.
            self.child.kill().map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        let pgid = -(self.child.id() as i32);
        loop {
            #[cfg(unix)]
            let empty = {
                // Group identity remains valid after independent root exit.
                if unsafe { kill(pgid, 9) } == 0 {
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
            let empty = !self.assigned || self.job.empty()?;
            if let Some(status) = self.child.try_wait().map_err(|e| e.to_string())? {
                if empty {
                    return Ok(status);
                }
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
            if self.empty()? {
                return Ok(());
            }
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
        let status = owner.settle().unwrap();
        assert_eq!((status.code(), owner.forced), (Some(7), false));
        #[cfg(windows)]
        assert!(owner.job.empty().unwrap());
        #[cfg(unix)]
        assert_eq!(unsafe { kill(-(owner.child.id() as i32), 0) }, -1);
    }
}
