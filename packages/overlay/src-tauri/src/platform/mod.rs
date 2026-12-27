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
mod unix {
    use super::kill;
    use std::{
        io::{self, Read},
        process,
        process::ExitStatus,
        time::{Duration, Instant},
    };

    // The health observer and graceful-stop loop also poll Child. Keep the
    // reaping handle private so all three paths clean up before releasing PID.
    pub(crate) struct Child {
        root: process::Child,
        reaped: Option<ExitStatus>,
        pub(super) descendants_forced: bool,
        drained: bool,
        #[cfg(test)]
        pub(crate) stdin: Option<process::ChildStdin>,
    }

    impl Child {
        pub(super) fn new(root: process::Child) -> Self {
            #[cfg(test)]
            let mut root = root;
            Self {
                #[cfg(test)]
                stdin: root.stdin.take(),
                root,
                reaped: None,
                descendants_forced: false,
                drained: false,
            }
        }

        pub(crate) fn id(&self) -> u32 {
            self.root.id()
        }

        pub(super) fn kill(&mut self) -> io::Result<()> {
            self.root.kill()
        }

        pub(crate) fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
            self.try_wait_until(Instant::now() + super::SETTLEMENT_TIMEOUT)
        }

        pub(super) fn try_wait_until(
            &mut self,
            deadline: Instant,
        ) -> io::Result<Option<ExitStatus>> {
            if self.reaped.is_some() || !exited(self.id())? {
                return Ok(self.reaped);
            }
            // The waitable leader pins its group number even after a natural
            // exit. Signal once, while no subsequent launch can own that ID.
            if !self.descendants_forced && has_live_members(self.id(), deadline)? {
                self.descendants_forced = signal_group(self.id(), 9)?;
            }
            let status = self.root.wait()?;
            self.reaped = Some(status);
            Ok(self.reaped)
        }

        pub(super) fn group_drained(&mut self) -> io::Result<bool> {
            // After reap only probe for disappearance. A reused number must
            // never receive a termination signal, including on a retry.
            if !self.drained {
                self.drained = !signal_group(self.id(), 0)?;
            }
            Ok(self.drained)
        }

        #[cfg(test)]
        pub(crate) fn wait(&mut self) -> io::Result<ExitStatus> {
            self.stdin.take();
            loop {
                if let Some(status) = self.try_wait()? {
                    return Ok(status);
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
    }

    fn exited(pid: u32) -> io::Result<bool> {
        const P_PID: i32 = 1;
        const WNOHANG: i32 = 1;
        const WEXITED: i32 = 4;
        #[cfg(target_os = "macos")]
        const WNOWAIT: i32 = 0x20;
        #[cfg(not(target_os = "macos"))]
        const WNOWAIT: i32 = 0x0100_0000;
        extern "C" {
            fn waitid(kind: i32, id: u32, info: *mut std::ffi::c_void, options: i32) -> i32;
        }
        // Linux and Darwin siginfo_t start with int si_signo and fit in
        // 128 bytes. Only inspect that field. std performs the final wait.
        #[repr(C, align(16))]
        struct SigInfo([i32; 32]);
        let mut info = SigInfo([0; 32]);
        let options = WEXITED | WNOHANG | WNOWAIT;
        if unsafe { waitid(P_PID, pid, info.0.as_mut_ptr().cast(), options) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(info.0[0] != 0)
    }

    // A signal to the zombie leader alone can succeed. Classify forced
    // descendant cleanup from live membership, not from kill's return alone.
    fn has_live_members(leader: u32, deadline: Instant) -> io::Result<bool> {
        if Instant::now() >= deadline {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let mut ps = process::Command::new("/bin/ps")
            .args(["-axo", "pid=,pgid=,stat="])
            .env("LC_ALL", "C")
            .stdout(process::Stdio::piped())
            .spawn()?;
        // Drain concurrently: even a healthy ps can fill a pipe before exit.
        let mut stdout = ps.stdout.take().expect("piped ps output");
        let (send, receive) = std::sync::mpsc::channel();
        let cancel = |ps: &mut process::Child| {
            let _ = ps.kill();
            let _ = ps.wait();
        };
        std::thread::Builder::new()
            .spawn(move || {
                let mut bytes = Vec::new();
                let _ = send.send(stdout.read_to_end(&mut bytes).map(|_| bytes));
            })
            .inspect_err(|_| cancel(&mut ps))?;
        let status = loop {
            if let Some(status) = ps.try_wait().inspect_err(|_| cancel(&mut ps))? {
                break status;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                cancel(&mut ps);
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Process group inspection timed out",
                ));
            }
            std::thread::sleep(remaining.min(Duration::from_millis(5)));
        };
        let output = receive
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| {
                io::Error::new(io::ErrorKind::TimedOut, "Process group output unavailable")
            })??;
        if !status.success() || output.is_empty() {
            return Err(io::Error::other("Cannot inspect sidecar process group"));
        }
        let id = leader.to_string();
        for row in String::from_utf8_lossy(&output).lines() {
            let mut fields = row.split_whitespace();
            let (Some(pid), Some(group), Some(state)) =
                (fields.next(), fields.next(), fields.next())
            else {
                return Err(io::Error::other(
                    "Invalid sidecar process group observation",
                ));
            };
            if group == id && pid != id && !state.starts_with('Z') {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn signal_group(leader: u32, signal: i32) -> io::Result<bool> {
        if unsafe { kill(-(leader as i32), signal) } == 0 {
            return Ok(true);
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(3) {
            return Ok(false);
        }
        Err(error)
    }
}

#[cfg(windows)]
mod windows {
    use std::{
        ffi::{OsStr, OsString},
        fs::File,
        io,
        os::windows::{
            ffi::OsStrExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::ExitStatusExt,
        },
        process::{Command, ExitStatus},
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{DuplicateHandle, DUPLICATE_SAME_ACCESS, WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::{JobObjects::*, Threading::*},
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
        pub(super) fn terminate(&self) -> Result<(), String> {
            check(unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) })
        }
        pub(super) fn active_processes(&self) -> Result<u32, String> {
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
            Ok(info.ActiveProcesses)
        }
    }

    // Distinguish our termination request from a racing ordinary exit code (including 1).
    pub(super) const TERMINATION_CODE: u32 = 0xE04F4356;
    pub(crate) struct Child {
        process: OwnedHandle,
        thread: OwnedHandle,
        pid: u32,
        #[cfg(test)]
        pub(crate) stdin: Option<io::PipeWriter>,
    }
    impl Child {
        pub(crate) fn id(&self) -> u32 {
            self.pid
        }
        pub(super) fn resume(&self) -> Result<(), String> {
            if unsafe { ResumeThread(self.thread.as_raw_handle()) } != 1 {
                return Err(format!(
                    "Cannot resume sidecar {}: {}",
                    self.pid,
                    io::Error::last_os_error()
                ));
            }
            Ok(())
        }
        pub(super) fn kill(&mut self) -> io::Result<()> {
            if unsafe { TerminateProcess(self.process.as_raw_handle(), TERMINATION_CODE) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
        pub(crate) fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
            let raw = self.process.as_raw_handle();
            match unsafe { WaitForSingleObject(raw, 0) } {
                WAIT_OBJECT_0 => {
                    let mut status = 0;
                    if unsafe { GetExitCodeProcess(raw, &mut status) } == 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(Some(ExitStatus::from_raw(status)))
                }
                WAIT_TIMEOUT => Ok(None),
                _ => Err(io::Error::last_os_error()),
            }
        }
        #[cfg(test)]
        pub(crate) fn wait(&mut self) -> io::Result<ExitStatus> {
            self.stdin.take();
            if unsafe { WaitForSingleObject(self.process.as_raw_handle(), 15000) } != WAIT_OBJECT_0
            {
                return Err(io::Error::other("sidecar wait failed"));
            }
            self.try_wait()?
                .ok_or_else(|| io::Error::other("missing sidecar status"))
        }
    }

    fn wide(value: &OsStr) -> io::Result<Vec<u16>> {
        let mut value: Vec<_> = value.encode_wide().collect();
        if value.contains(&0) {
            return Err(io::Error::other("embedded nul in sidecar launch"));
        }
        value.push(0);
        Ok(value)
    }

    fn command_line(command: &Command) -> io::Result<Vec<u16>> {
        let mut line = Vec::new();
        for arg in std::iter::once(command.get_program()).chain(command.get_args()) {
            if !line.is_empty() {
                line.push(32);
            }
            if !arg.is_empty() && arg.encode_wide().all(|c| c > 32 && c != 34) {
                line.extend(arg.encode_wide());
                continue;
            }
            line.push(34);
            let mut slashes = 0;
            for c in arg.encode_wide() {
                if c == 0 {
                    return Err(io::Error::other("nul in argument"));
                }
                if c == 92 {
                    slashes += 1;
                    continue;
                }
                line.extend(std::iter::repeat_n(
                    92,
                    if c == 34 { 2 * slashes + 1 } else { slashes },
                ));
                slashes = 0;
                line.push(c);
            }
            line.extend(std::iter::repeat_n(92, 2 * slashes));
            line.push(34);
        }
        line.push(0);
        Ok(line)
    }

    fn environment(command: &Command) -> io::Result<Vec<u16>> {
        let mut vars = std::collections::BTreeMap::new();
        for (key, value) in std::env::vars_os().map(|(k, v)| (k, Some(v))).chain(
            command
                .get_envs()
                .map(|(k, v)| (k.to_owned(), v.map(OsString::from))),
        ) {
            let normalized = key.to_string_lossy().to_uppercase();
            if normalized == "WEBVIEW2_USER_DATA_FOLDER" {
                continue;
            }
            if let Some(value) = value {
                let mut entry = key;
                entry.push("=");
                entry.push(value);
                vars.insert(normalized, wide(&entry)?);
            } else {
                vars.remove(&normalized);
            }
        }
        let mut block: Vec<_> = vars.into_values().flatten().collect();
        block.push(0);
        Ok(block)
    }

    fn inherit(handle: &impl AsRawHandle) -> io::Result<OwnedHandle> {
        let mut duplicate = null_mut();
        unsafe {
            let process = GetCurrentProcess();
            if DuplicateHandle(
                process,
                handle.as_raw_handle(),
                process,
                &mut duplicate,
                0,
                1,
                DUPLICATE_SAME_ACCESS,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(OwnedHandle::from_raw_handle(duplicate))
        }
    }
    struct Attributes(*mut std::ffi::c_void);
    impl Drop for Attributes {
        fn drop(&mut self) {
            unsafe { DeleteProcThreadAttributeList(self.0) }
        }
    }
    impl Job {
        pub(super) fn spawn(
            &self,
            cmd: &Command,
            log: Option<File>,
            piped: bool,
        ) -> io::Result<Child> {
            let (input, stdin) = if piped {
                let (read, write) = io::pipe()?;
                (inherit(&read)?, Some(write))
            } else {
                (inherit(&File::open("NUL")?)?, None)
            };
            #[cfg(not(test))]
            drop(stdin);
            let output = inherit(&match log {
                Some(file) => file,
                None => File::create("NUL")?,
            })?;
            let handles = [input.as_raw_handle(), output.as_raw_handle()];
            let jobs = [self.0.as_raw_handle()];
            let mut line = command_line(cmd)?;
            let program = std::path::Path::new(cmd.get_program());
            let app = if program.is_absolute() {
                wide(cmd.get_program())?
            } else {
                wide(
                    std::path::PathBuf::from(
                        std::env::var_os("SystemRoot")
                            .ok_or_else(|| io::Error::other("SystemRoot unavailable"))?,
                    )
                    .join("System32")
                    .join(program)
                    .as_os_str(),
                )?
            };
            let cwd = cmd
                .get_current_dir()
                .map(|dir| wide(dir.as_os_str()))
                .transpose()?;
            let env = environment(cmd)?;
            // The attribute list borrows both arrays until CreateProcessW returns.
            // Only the two intended stream handles are inheritable by this child.
            unsafe {
                let mut bytes = 0;
                InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut bytes);
                if bytes == 0 {
                    return Err(io::Error::last_os_error());
                }
                let mut storage = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
                let list = storage.as_mut_ptr().cast();
                if InitializeProcThreadAttributeList(list, 2, 0, &mut bytes) == 0 {
                    return Err(io::Error::last_os_error());
                }
                let attrs = Attributes(list);
                for (key, values) in [
                    (PROC_THREAD_ATTRIBUTE_JOB_LIST, &jobs[..]),
                    (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &handles[..]),
                ] {
                    if UpdateProcThreadAttribute(
                        attrs.0,
                        0,
                        key as usize,
                        values.as_ptr().cast(),
                        std::mem::size_of_val(values),
                        null_mut(),
                        null(),
                    ) == 0
                    {
                        return Err(io::Error::last_os_error());
                    }
                }
                let startup = STARTUPINFOEXW {
                    StartupInfo: STARTUPINFOW {
                        cb: std::mem::size_of::<STARTUPINFOEXW>() as u32,
                        dwFlags: STARTF_USESTDHANDLES,
                        hStdInput: handles[0],
                        hStdOutput: handles[1],
                        hStdError: handles[1],
                        ..Default::default()
                    },
                    lpAttributeList: attrs.0,
                };
                let mut info = PROCESS_INFORMATION::default();
                if CreateProcessW(
                    app.as_ptr(),
                    line.as_mut_ptr(),
                    null(),
                    null(),
                    1,
                    CREATE_NO_WINDOW
                        | CREATE_SUSPENDED
                        | CREATE_UNICODE_ENVIRONMENT
                        | EXTENDED_STARTUPINFO_PRESENT,
                    env.as_ptr().cast(),
                    cwd.as_ref().map_or(null(), |d| d.as_ptr()),
                    &startup.StartupInfo,
                    &mut info,
                ) == 0
                {
                    return Err(io::Error::last_os_error());
                }
                Ok(Child {
                    process: OwnedHandle::from_raw_handle(info.hProcess),
                    thread: OwnedHandle::from_raw_handle(info.hThread),
                    pid: info.dwProcessId,
                    #[cfg(test)]
                    stdin,
                })
            }
        }
    }
}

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
