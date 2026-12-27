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
        if unsafe { WaitForSingleObject(self.process.as_raw_handle(), 15000) } != WAIT_OBJECT_0 {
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
    pub(super) fn spawn(&self, cmd: &Command, log: Option<File>, piped: bool) -> io::Result<Child> {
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
