#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod windows_helper {
    use serde::{Deserialize, Serialize};
    use std::{
        env,
        ffi::c_void,
        fs,
        os::windows::ffi::OsStrExt,
        path::PathBuf,
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, FILETIME,
            HANDLE, INVALID_HANDLE_VALUE, NTSTATUS, WAIT_OBJECT_0, WAIT_TIMEOUT,
        },
        Security::{
            AllocateAndInitializeSid, CreateRestrictedToken, FreeSid, GetLengthSid,
            SetTokenInformation, TokenIntegrityLevel, DISABLE_MAX_PRIVILEGE, PSID,
            SID_AND_ATTRIBUTES, SID_IDENTIFIER_AUTHORITY, TOKEN_ADJUST_DEFAULT,
            TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
        },
        System::{
            Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            JobObjects::{
                CreateJobObjectW, IsProcessInJob, JobObjectBasicAccountingInformation,
                JobObjectBasicUIRestrictions, JobObjectExtendedLimitInformation,
                QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_BASIC_UI_RESTRICTIONS,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOB_OBJECT_UILIMIT_DESKTOP, JOB_OBJECT_UILIMIT_DISPLAYSETTINGS,
                JOB_OBJECT_UILIMIT_EXITWINDOWS, JOB_OBJECT_UILIMIT_GLOBALATOMS,
                JOB_OBJECT_UILIMIT_HANDLES, JOB_OBJECT_UILIMIT_READCLIPBOARD,
                JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS, JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
            },
            LibraryLoader::{GetModuleHandleW, GetProcAddress},
            Threading::{
                CreateProcessAsUserW, CreateProcessW, DeleteProcThreadAttributeList,
                GetCurrentProcess, GetCurrentProcessId, GetExitCodeProcess, GetProcessTimes,
                InitializeProcThreadAttributeList, OpenProcess, OpenProcessToken, ResumeThread,
                Sleep, TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject,
                CREATE_BREAKAWAY_FROM_JOB, CREATE_NO_WINDOW, CREATE_SUSPENDED,
                CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT,
                PROCESS_BASIC_INFORMATION, PROCESS_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION,
                PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                STARTF_USESTDHANDLES, STARTUPINFOEXW,
            },
        },
    };

    const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
    const SECURITY_MANDATORY_LOW_RID: u32 = 0x0000_1000;

    #[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
    #[serde(rename_all = "snake_case")]
    enum SandboxProfile {
        RestrictedToken,
        LowIntegrityReadOnly,
    }

    #[derive(Deserialize)]
    struct ShellStartGateRuntime {
        executable: String,
        script: String,
    }

    #[derive(Deserialize)]
    struct ShellRequest {
        command: String,
        #[serde(default)]
        terminate_children_on_root_exit: bool,
        #[serde(default)]
        sandbox_profile: Option<SandboxProfile>,
        shell: String,
        cwd: Option<String>,
        cancel_file: String,
        ready_file: String,
        launch_failed_file: String,
        settled_file: String,
        request_id: String,
        owner_pid: u32,
        owner_process_instance_id: String,
        runtime_occurrence_id: String,
    }

    #[derive(Deserialize)]
    #[serde(tag = "kind", rename_all = "snake_case")]
    enum Request {
        Shell(ShellRequest),
        GatedShell {
            #[serde(flatten)]
            request: ShellRequest,
            start_gate_runtime: ShellStartGateRuntime,
        },
        Command {
            executable: String,
            #[serde(default)]
            terminate_children_on_root_exit: bool,
            #[serde(default)]
            sandbox_profile: Option<SandboxProfile>,
            args: Vec<String>,
            #[serde(default)]
            detached: bool,
            cwd: Option<String>,
            cancel_file: String,
            ready_file: String,
            launch_failed_file: String,
            settled_file: String,
            request_id: String,
            owner_pid: u32,
            owner_process_instance_id: String,
            runtime_occurrence_id: String,
        },
    }

    struct LaunchRequest {
        application: String,
        terminate_children_on_root_exit: bool,
        sandbox_profile: Option<SandboxProfile>,
        command_line: String,
        cwd: Option<String>,
        cancel_file: String,
        ready_file: String,
        launch_failed_file: String,
        settled_file: String,
        request_id: String,
        owner_pid: u32,
        owner_process_instance_id: String,
        runtime_occurrence_id: String,
        detached: bool,
    }

    #[derive(Serialize)]
    struct HelperMarker<'a> {
        protocol: u32,
        request_id: &'a str,
        helper_pid: u32,
        helper_process_instance_id: &'a str,
        runtime_occurrence_id: &'a str,
    }

    #[derive(Serialize)]
    struct ReadyMarker<'a> {
        protocol: u32,
        detached: bool,
        request_id: &'a str,
        helper_pid: u32,
        target_pid: u32,
        target_process_instance_id: &'a str,
        runtime_occurrence_id: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        terminate_children_on_root_exit: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sandbox_profile: Option<SandboxProfile>,
    }

    const READY_PROTOCOL: u32 = 3;

    #[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct ProcessOwner {
        #[serde(rename = "occurrenceID")]
        occurrence_id: String,
        pid: u32,
        #[serde(rename = "processInstanceID")]
        process_instance_id: String,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct TransferRequest {
        protocol: u32,
        request_id: String,
        expected_owner: ProcessOwner,
        successor: ProcessOwner,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct RestartReady {
        protocol: u32,
        request_id: String,
        successor: ProcessOwner,
        url: String,
    }

    #[derive(Serialize)]
    struct TransferReceipt<'a> {
        protocol: u32,
        request_id: &'a str,
        outcome: &'static str,
        previous_owner: &'a ProcessOwner,
        successor: &'a ProcessOwner,
        helper: TransferHelper<'a>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TransferHelper<'a> {
        pid: u32,
        #[serde(rename = "processInstanceID")]
        process_instance_id: &'a str,
    }

    fn commit_transfer_if_requested(
        request: &LaunchRequest,
        target: &SuspendedTarget,
        target_identity: &str,
        helper_identity: &str,
    ) -> Result<bool, String> {
        if !request.detached { return Ok(false); }
        let root = std::path::Path::new(&request.ready_file).parent()
            .ok_or_else(|| "Transfer request root is unavailable".to_string())?;
        let body = match fs::read(root.join("transfer-request.json")) {
            Ok(body) => body,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(format!("Read transfer request failed: {error}")),
        };
        let transfer: TransferRequest = serde_json::from_slice(&body)
            .map_err(|error| format!("Invalid transfer request: {error}"))?;
        let owner = ProcessOwner { occurrence_id: request.runtime_occurrence_id.clone(),
            pid: request.owner_pid, process_instance_id: request.owner_process_instance_id.clone() };
        if transfer.protocol != 1 || transfer.request_id != request.request_id
            || transfer.expected_owner != owner || transfer.successor.pid != target.pid
            || transfer.successor.process_instance_id != target_identity
            || transfer.successor.occurrence_id.is_empty()
        { return Err("Transfer request identity does not match its physical owner/target".into()); }
        let ready: RestartReady = serde_json::from_slice(&fs::read(root.join("restart-ready.json"))
            .map_err(|error| format!("Read application Ready failed: {error}"))?)
            .map_err(|error| format!("Invalid application Ready: {error}"))?;
        if ready.protocol != 1 || ready.request_id != request.request_id
            || ready.successor != transfer.successor || ready.url.is_empty()
        { return Err("Transfer request does not match application Ready".into()); }
        let receipt = TransferReceipt { protocol: 1, request_id: &request.request_id, outcome: "committed",
            previous_owner: &owner, successor: &transfer.successor,
            helper: TransferHelper { pid: unsafe { GetCurrentProcessId() }, process_instance_id: helper_identity } };
        let destination = root.join("transfer-receipt.json");
        if destination.exists() { return Err("Transfer receipt already exists before native commit".into()); }
        let temporary = root.join(format!("transfer-receipt.{}.tmp", unsafe { GetCurrentProcessId() }));
        let mut file = fs::File::create(&temporary).map_err(|error| format!("Create transfer receipt failed: {error}"))?;
        serde_json::to_writer(&mut file, &receipt).map_err(|error| format!("Write transfer receipt failed: {error}"))?;
        file.sync_all().map_err(|error| format!("Flush transfer receipt failed: {error}"))?;
        drop(file);
        fs::rename(temporary, destination).map_err(|error| format!("Commit transfer receipt failed: {error}"))?;
        Ok(true)
    }

    #[derive(Serialize)]
    struct SettlementMarker<'a> {
        protocol: u32,
        request_id: &'a str,
        helper_pid: u32,
        target_pid: u32,
        active_processes: u32,
        runtime_occurrence_id: &'a str,
    }

    #[derive(Serialize)]
    struct PreTargetSettlementMarker<'a> {
        protocol: u32,
        request_id: &'a str,
        helper_pid: u32,
        stage: &'static str,
        active_processes: u32,
        runtime_occurrence_id: &'a str,
    }

    #[derive(Clone)]
    struct ProcessInfo {
        pid: u32,
        parent_pid: u32,
    }

    struct Handle(HANDLE);

    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    struct ProcessThreadAttributeList {
        _storage: Vec<usize>,
        _jobs: Box<[HANDLE]>,
        pointer: *mut c_void,
    }

    impl ProcessThreadAttributeList {
        fn for_job(job: HANDLE) -> Result<Self, String> {
            let mut byte_count = 0usize;
            unsafe {
                InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut byte_count);
            }
            if byte_count == 0 {
                let error = unsafe { GetLastError() };
                return Err(format!(
                    "InitializeProcThreadAttributeList size query failed (win32={error})"
                ));
            }

            let word_count = byte_count.div_ceil(std::mem::size_of::<usize>());
            let mut storage = vec![0usize; word_count];
            let pointer = storage.as_mut_ptr() as *mut c_void;
            let initialized =
                unsafe { InitializeProcThreadAttributeList(pointer, 1, 0, &mut byte_count) };
            if initialized == 0 {
                let error = unsafe { GetLastError() };
                return Err(format!(
                    "InitializeProcThreadAttributeList failed (win32={error})"
                ));
            }

            let jobs: Box<[HANDLE]> = vec![job].into_boxed_slice();
            let updated = unsafe {
                UpdateProcThreadAttribute(
                    pointer,
                    0,
                    PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
                    jobs.as_ptr() as *const c_void,
                    std::mem::size_of_val(jobs.as_ref()),
                    null_mut(),
                    null(),
                )
            };
            if updated == 0 {
                let error = unsafe { GetLastError() };
                unsafe {
                    DeleteProcThreadAttributeList(pointer);
                }
                return Err(format!(
                    "UpdateProcThreadAttribute(PROC_THREAD_ATTRIBUTE_JOB_LIST) failed (win32={error})"
                ));
            }
            Ok(Self {
                _storage: storage,
                _jobs: jobs,
                pointer,
            })
        }
    }

    impl Drop for ProcessThreadAttributeList {
        fn drop(&mut self) {
            unsafe {
                DeleteProcThreadAttributeList(self.pointer);
            }
        }
    }

    struct SuspendedTarget {
        job: Option<Handle>,
        process: Handle,
        thread: Handle,
        pid: u32,
    }

    struct StandardHandles {
        input: HANDLE,
        output: HANDLE,
        error: HANDLE,
    }

    fn inherited_standard_handles() -> Result<StandardHandles, String> {
        let handles = StandardHandles {
            input: unsafe { GetStdHandle(STD_INPUT_HANDLE) },
            output: unsafe { GetStdHandle(STD_OUTPUT_HANDLE) },
            error: unsafe { GetStdHandle(STD_ERROR_HANDLE) },
        };
        for (label, handle) in [
            ("stdin", handles.input),
            ("stdout", handles.output),
            ("stderr", handles.error),
        ] {
            if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                let error = unsafe { GetLastError() };
                return Err(format!(
                    "Windows supervisor {label} handle is unavailable (win32={error})"
                ));
            }
        }
        Ok(handles)
    }

    fn wide_null(value: &str) -> Vec<u16> {
        std::ffi::OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn quote_arg(value: &str) -> String {
        if value.is_empty() {
            return "\"\"".to_string();
        }
        let needs_quotes = value.chars().any(|c| c.is_whitespace() || c == '"');
        if !needs_quotes {
            return value.to_string();
        }
        let mut out = String::from("\"");
        let mut backslashes = 0;
        for ch in value.chars() {
            if ch == '\\' {
                backslashes += 1;
                continue;
            }
            if ch == '"' {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
                continue;
            }
            out.push_str(&"\\".repeat(backslashes));
            backslashes = 0;
            out.push(ch);
        }
        out.push_str(&"\\".repeat(backslashes * 2));
        out.push('"');
        out
    }

    fn uses_msys_arguments(executable: &str) -> bool {
        let executable = PathBuf::from(executable);
        let name = executable.file_stem().and_then(|name| name.to_str()).unwrap_or("");
        if !["bash", "sh", "dash", "zsh", "ksh"].iter().any(|shell| name.eq_ignore_ascii_case(shell)) {
            return false;
        }
        let Some(directory) = executable.parent() else { return false };
        directory.join("msys-2.0.dll").is_file()
            || (directory.file_name().is_some_and(|name| name.eq_ignore_ascii_case("bin"))
                && directory.parent().is_some_and(|root| root.join("usr/bin/msys-2.0.dll").is_file()))
    }

    fn enable_msys_literal_arguments() {
        // MSYS must read literal argv, rather than globifying the Windows command
        // line. Its noglob parser removes matching delimiters without interpreting
        // the enclosed backslashes. This also avoids glob's short pattern limit.
        let mut setting = env::var_os("MSYS").unwrap_or_default();
        if !setting.is_empty() { setting.push(" "); }
        setting.push("noglob");
        env::set_var("MSYS", setting);
    }

    fn uses_wsl_arguments(executable: &str) -> bool {
        let executable = PathBuf::from(executable);
        if !executable.file_name().is_some_and(|name| name.eq_ignore_ascii_case("bash.exe")) {
            return false;
        }
        let Some(directory) = executable.parent() else { return false };
        let Some(system_root) = env::var_os("SystemRoot") else { return false };
        let Ok(actual_directory) = fs::canonicalize(directory) else { return false };
        let Ok(system_directory) = fs::canonicalize(PathBuf::from(system_root).join("System32")) else { return false };
        actual_directory.as_os_str().eq_ignore_ascii_case(system_directory.as_os_str())
            && directory.join("wsl.exe").is_file()
            && directory.join("wslapi.dll").is_file()
    }

    fn prepare_literal_arguments(executable: &str) -> bool {
        if uses_msys_arguments(executable) {
            enable_msys_literal_arguments();
            return true;
        }
        // Legacy system Bash parses the remaining Windows command line through
        // an outer Linux Bash. Preserve each argv for that POSIX parser too.
        uses_wsl_arguments(executable)
    }

    fn quote_target_argument(argument: &str, literal_posix: bool) -> String {
        if literal_posix {
            format!("'{}'", argument.replace('\'', "'\"'\"'"))
        } else {
            quote_arg(argument)
        }
    }

    fn target_command_line(executable: &str, arguments: &[String], literal_posix: bool) -> String {
        std::iter::once(quote_arg(executable))
            .chain(arguments.iter().map(|argument| quote_target_argument(argument, literal_posix)))
            .collect::<Vec<_>>().join(" ")
    }

    fn shell_args(shell: &str, command: &str) -> Vec<String> {
        let name = PathBuf::from(shell)
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match name.as_str() {
            "cmd" => vec!["/d".into(), "/s".into(), "/c".into(), command.into()],
            "powershell" | "pwsh" => vec!["-NoProfile".into(), "-Command".into(), command.into()],
            _ => vec!["-c".into(), command.into()],
        }
    }

    fn create_job(sandbox_profile: Option<SandboxProfile>) -> Result<Handle, String> {
        let job = unsafe { CreateJobObjectW(null(), null()) };
        if job.is_null() || job == INVALID_HANDLE_VALUE {
            return Err("CreateJobObjectW failed".into());
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            unsafe {
                CloseHandle(job);
            }
            return Err("SetInformationJobObject(KILL_ON_JOB_CLOSE) failed".into());
        }
        if sandbox_profile.is_some() {
            let ui_restrictions = JOBOBJECT_BASIC_UI_RESTRICTIONS {
                UIRestrictionsClass: JOB_OBJECT_UILIMIT_DESKTOP
                    | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS
                    | JOB_OBJECT_UILIMIT_EXITWINDOWS
                    | JOB_OBJECT_UILIMIT_GLOBALATOMS
                    | JOB_OBJECT_UILIMIT_HANDLES
                    | JOB_OBJECT_UILIMIT_READCLIPBOARD
                    | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS
                    | JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
            };
            let ui_ok = unsafe {
                SetInformationJobObject(
                    job,
                    JobObjectBasicUIRestrictions,
                    &ui_restrictions as *const _ as *const c_void,
                    std::mem::size_of::<JOBOBJECT_BASIC_UI_RESTRICTIONS>() as u32,
                )
            };
            if ui_ok == 0 {
                let error = unsafe { GetLastError() };
                unsafe {
                    CloseHandle(job);
                }
                return Err(format!(
                    "SetInformationJobObject(JobObjectBasicUIRestrictions) failed (win32={error})"
                ));
            }
        }
        Ok(Handle(job))
    }

    fn create_sandbox_token(profile: SandboxProfile) -> Result<Handle, String> {
        let mut base_token: HANDLE = null_mut();
        let opened = unsafe {
            OpenProcessToken(
                GetCurrentProcess(),
                TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT,
                &mut base_token,
            )
        };
        if opened == 0 || base_token.is_null() {
            let error = unsafe { GetLastError() };
            return Err(format!("OpenProcessToken failed (win32={error})"));
        }
        let base_token = Handle(base_token);

        let mut restricted_token: HANDLE = null_mut();
        let created = unsafe {
            CreateRestrictedToken(
                base_token.0,
                DISABLE_MAX_PRIVILEGE,
                0,
                null(),
                0,
                null(),
                0,
                null(),
                &mut restricted_token,
            )
        };
        if created == 0 || restricted_token.is_null() {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "CreateRestrictedToken(DISABLE_MAX_PRIVILEGE) failed (win32={error})"
            ));
        }
        let restricted_token = Handle(restricted_token);

        if profile == SandboxProfile::LowIntegrityReadOnly {
            let authority = SID_IDENTIFIER_AUTHORITY {
                Value: [0, 0, 0, 0, 0, 16],
            };
            let mut low_sid: PSID = null_mut();
            let allocated = unsafe {
                AllocateAndInitializeSid(
                    &authority,
                    1,
                    SECURITY_MANDATORY_LOW_RID,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    &mut low_sid,
                )
            };
            if allocated == 0 || low_sid.is_null() {
                let error = unsafe { GetLastError() };
                return Err(format!(
                    "AllocateAndInitializeSid(SECURITY_MANDATORY_LOW_RID) failed (win32={error})"
                ));
            }
            struct AllocatedSid(PSID);
            impl Drop for AllocatedSid {
                fn drop(&mut self) {
                    if !self.0.is_null() {
                        unsafe {
                            FreeSid(self.0);
                        }
                    }
                }
            }
            let low_sid = AllocatedSid(low_sid);
            let sid_len = unsafe { GetLengthSid(low_sid.0) } as usize;
            let header_len = std::mem::size_of::<TOKEN_MANDATORY_LABEL>();
            let total_bytes = header_len + sid_len;
            let word_count = total_bytes.div_ceil(std::mem::size_of::<usize>());
            let mut buffer = vec![0usize; word_count];
            let buffer_ptr = buffer.as_mut_ptr() as *mut u8;
            unsafe {
                let inline_sid = buffer_ptr.add(header_len);
                std::ptr::copy_nonoverlapping(low_sid.0 as *const u8, inline_sid, sid_len);
                let label = TOKEN_MANDATORY_LABEL {
                    Label: SID_AND_ATTRIBUTES {
                        Sid: inline_sid as PSID,
                        Attributes: SE_GROUP_INTEGRITY,
                    },
                };
                std::ptr::write(buffer_ptr as *mut TOKEN_MANDATORY_LABEL, label);
            }
            let applied = unsafe {
                SetTokenInformation(
                    restricted_token.0,
                    TokenIntegrityLevel,
                    buffer_ptr as *const c_void,
                    total_bytes as u32,
                )
            };
            if applied == 0 {
                let error = unsafe { GetLastError() };
                return Err(format!(
                    "SetTokenInformation(TokenIntegrityLevel=Low) failed (win32={error})"
                ));
            }
        }

        Ok(restricted_token)
    }

    fn job_active_process_count(job: HANDLE) -> Result<u32, String> {
        let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
        let queried = unsafe {
            QueryInformationJobObject(
                job,
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as *mut c_void,
                std::mem::size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                null_mut(),
            )
        };
        if queried == 0 {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "QueryInformationJobObject(active-process-zero) failed (win32={error})"
            ));
        }
        Ok(info.ActiveProcesses)
    }

    fn cancellation_requested(cancel_file: &str) -> bool {
        std::path::Path::new(cancel_file).exists()
    }

    /// Creation-time process identity in the exact format the runtime's
    /// process-occurrence observer computes, so a successor process can prove
    /// this process dead without any live settlement handshake.
    fn process_instance_id(process: HANDLE) -> Result<String, String> {
        let mut creation: FILETIME = unsafe { std::mem::zeroed() };
        let mut exit: FILETIME = unsafe { std::mem::zeroed() };
        let mut kernel: FILETIME = unsafe { std::mem::zeroed() };
        let mut user: FILETIME = unsafe { std::mem::zeroed() };
        let queried =
            unsafe { GetProcessTimes(process, &mut creation, &mut exit, &mut kernel, &mut user) };
        if queried == 0 {
            let error = unsafe { GetLastError() };
            return Err(format!("GetProcessTimes failed (win32={error})"));
        }
        let filetime = ((creation.dwHighDateTime as u64) << 32) | creation.dwLowDateTime as u64;
        const DOTNET_EPOCH_OFFSET: u64 = 504_911_232_000_000_000;
        Ok(format!("win32:{}", filetime + DOTNET_EPOCH_OFFSET))
    }

    fn terminate_job_once(job: HANDLE, cancellation_applied: &mut bool) -> Result<(), String> {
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

    fn wait_for_job_active_process_zero(
        job: HANDLE,
        cancel_file: &str,
        owner: Option<HANDLE>,
        cancellation_applied: &mut bool,
    ) -> Result<(), String> {
        loop {
            if job_active_process_count(job)? == 0 {
                return Ok(());
            }
            let owner_dead = owner
                .map(|handle| unsafe { WaitForSingleObject(handle, 0) } == WAIT_OBJECT_0)
                .unwrap_or(false);
            if owner_dead || cancellation_requested(cancel_file) {
                terminate_job_once(job, cancellation_applied)?;
            }
            unsafe { Sleep(10) };
        }
    }

    /// Windows `CreateProcessW` / `CreateProcessAsUserW` rejects `lpCommandLine`
    /// longer than 32,767 UTF-16 code units (including the terminating NUL) with
    /// `win32=206` (`ERROR_FILENAME_EXCED_RANGE`).
    const WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16: usize = 32_767;

    fn exceeds_windows_command_line_limit(command_line: &str) -> bool {
        wide_null(command_line).len() > WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16
    }

    fn write_shell_script(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
        use std::io::Write;
        let mut file = fs::File::create(path)
            .map_err(|error| format!("create shell command script failed: {error}"))?;
        file.write_all(bytes)
            .map_err(|error| format!("write shell command script failed: {error}"))?;
        file.sync_all()
            .map_err(|error| format!("flush shell command script failed: {error}"))?;
        Ok(())
    }

    fn materialize_shell_script_args(
        shell: &str,
        command: &str,
        ready_file: &str,
    ) -> Result<Vec<String>, String> {
        let request_dir = std::path::Path::new(ready_file)
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .ok_or_else(|| {
                "Windows shell request directory is unavailable for oversized command".to_string()
            })?;
        let name = PathBuf::from(shell)
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match name.as_str() {
            "powershell" | "pwsh" => {
                let script_path = request_dir.join("shell-command.ps1");
                // Windows PowerShell 5.1 defaults to the system ANSI code page
                // when reading `.ps1` files without a UTF-8 BOM; both 5.1 and
                // pwsh 7+ read exact UTF-8 when the BOM is present.
                let mut bytes = Vec::with_capacity(command.len() + 3);
                if !command.starts_with('\u{FEFF}') {
                    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
                }
                bytes.extend_from_slice(command.as_bytes());
                write_shell_script(&script_path, &bytes)?;
                Ok(vec![
                    "-NoProfile".into(),
                    "-ExecutionPolicy".into(),
                    "Bypass".into(),
                    "-File".into(),
                    script_path.to_string_lossy().into_owned(),
                ])
            }
            "cmd" => {
                let script_path = request_dir.join("shell-command.cmd");
                let normalized = command.replace("\r\n", "\n").replace('\n', "\r\n");
                let mut content = String::with_capacity(13 + normalized.len());
                content.push_str("@echo off\r\n");
                content.push_str(&normalized);
                if !content.ends_with("\r\n") {
                    content.push_str("\r\n");
                }
                write_shell_script(&script_path, content.as_bytes())?;
                Ok(vec![
                    "/d".into(),
                    "/s".into(),
                    "/c".into(),
                    "call".into(),
                    script_path.to_string_lossy().into_owned(),
                ])
            }
            _ if uses_wsl_arguments(shell) => {
                let script_path = request_dir.join("shell-command.sh");
                write_shell_script(&script_path, command.as_bytes())?;
                let script = script_path.to_string_lossy().into_owned();
                let quoted_path = quote_target_argument(&script, true);
                let loader = format!(
                    "script=$(wslpath -u {quoted_path}) && exec \"${{BASH:-/bin/bash}}\" -- \"$script\""
                );
                Ok(vec!["-c".into(), loader])
            }
            _ => {
                let script_path = request_dir.join("shell-command.sh");
                write_shell_script(&script_path, command.as_bytes())?;
                Ok(vec!["--".into(), script_path.to_string_lossy().into_owned()])
            }
        }
    }

    fn build_shell_launch(
        shell: &str,
        args: &[String],
        literal_posix: bool,
        start_gate_runtime: Option<&ShellStartGateRuntime>,
    ) -> (String, String, bool) {
        let target_line = target_command_line(shell, args, literal_posix);
        if let Some(runtime) = start_gate_runtime {
            // The existing gate keeps its process identity and start
            // admission. Native argv encoding has this single owner.
            let plan = serde_json::json!({
                "executable": shell,
                "argv0": quote_arg(shell),
                "args": args.iter().map(|arg| quote_target_argument(arg, literal_posix)).collect::<Vec<_>>(),
                "windowsVerbatimArguments": true,
            });
            let runtime_args = vec!["-e".into(), runtime.script.clone(), plan.to_string()];
            let wrapper_line = target_command_line(&runtime.executable, &runtime_args, false);
            let exceeds = exceeds_windows_command_line_limit(&target_line)
                || exceeds_windows_command_line_limit(&wrapper_line);
            (runtime.executable.clone(), wrapper_line, exceeds)
        } else {
            let exceeds = exceeds_windows_command_line_limit(&target_line);
            (shell.to_string(), target_line, exceeds)
        }
    }

    fn launch_shell_request(
        request: ShellRequest,
        start_gate_runtime: Option<ShellStartGateRuntime>,
    ) -> Result<LaunchRequest, String> {
        let ShellRequest {
            command,
            terminate_children_on_root_exit,
            sandbox_profile,
            shell,
            cwd,
            cancel_file,
            ready_file,
            launch_failed_file,
            settled_file,
            request_id,
            owner_pid,
            owner_process_instance_id,
            runtime_occurrence_id,
        } = request;
        let args = shell_args(&shell, &command);
        let literal_posix = prepare_literal_arguments(&shell);
        let (application, command_line, exceeds) =
            build_shell_launch(&shell, &args, literal_posix, start_gate_runtime.as_ref());
        let (application, command_line) = if exceeds {
            let script_args = materialize_shell_script_args(&shell, &command, &ready_file)?;
            let (script_app, script_line, _) = build_shell_launch(
                &shell,
                &script_args,
                literal_posix,
                start_gate_runtime.as_ref(),
            );
            (script_app, script_line)
        } else {
            (application, command_line)
        };
        Ok(LaunchRequest {
            application,
            terminate_children_on_root_exit,
            sandbox_profile,
            command_line,
            cwd,
            cancel_file,
            ready_file,
            launch_failed_file,
            settled_file,
            request_id,
            owner_pid,
            owner_process_instance_id,
            runtime_occurrence_id,
            detached: false,
        })
    }

    fn launch_request(request: Request) -> Result<LaunchRequest, String> {
        match request {
            Request::Shell(request) => launch_shell_request(request, None),
            Request::GatedShell { request, start_gate_runtime } => {
                launch_shell_request(request, Some(start_gate_runtime))
            }
            Request::Command {
                executable,
                terminate_children_on_root_exit,
                sandbox_profile,
                args,
                detached,
                cwd,
                cancel_file,
                ready_file,
                launch_failed_file,
                settled_file,
                request_id,
                owner_pid,
                owner_process_instance_id,
                runtime_occurrence_id,
            } => {
                let literal_posix = prepare_literal_arguments(&executable);
                let command_line = target_command_line(&executable, &args, literal_posix);
                Ok(LaunchRequest {
                    application: executable,
                    terminate_children_on_root_exit,
                    sandbox_profile,
                    command_line,
                    cwd,
                    cancel_file,
                    ready_file,
                    launch_failed_file,
                    settled_file,
                    request_id,
                    owner_pid,
                    owner_process_instance_id,
                    runtime_occurrence_id,
                    detached,
                })
            }
        }
    }

    fn create_suspended_target(
        request: &LaunchRequest,
        standard_handles: Option<&StandardHandles>,
    ) -> Result<SuspendedTarget, String> {
        if request.detached && request.sandbox_profile.is_some() {
            return Err("Detached Windows requests cannot combine with a sandbox profile".into());
        }
        let job = if request.detached {
            None
        } else {
            Some(create_job(request.sandbox_profile)?)
        };
        let (process, thread, pid) =
            create_suspended_process(request, standard_handles, job.as_ref().map(|job| job.0))?;
        Ok(SuspendedTarget {
            job,
            process,
            thread,
            pid,
        })
    }

    fn create_suspended_process(
        request: &LaunchRequest,
        standard_handles: Option<&StandardHandles>,
        job: Option<HANDLE>,
    ) -> Result<(Handle, Handle, u32), String> {
        let attributes = job.map(ProcessThreadAttributeList::for_job).transpose()?;
        let mut command_line_w = wide_null(&request.command_line);
        let application_w = wide_null(&request.application);
        let cwd_w = request.cwd.as_deref().map(wide_null);
        let mut startup: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
        startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        if let Some(handles) = standard_handles {
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = handles.input;
            startup.StartupInfo.hStdOutput = handles.output;
            startup.StartupInfo.hStdError = handles.error;
        }
        startup.lpAttributeList = attributes
            .as_ref()
            .map(|attributes| attributes.pointer)
            .unwrap_or(null_mut());

        let creation_flags = CREATE_SUSPENDED
            | CREATE_NO_WINDOW
            | CREATE_UNICODE_ENVIRONMENT
            | if job.is_none() {
                CREATE_BREAKAWAY_FROM_JOB
            } else {
                EXTENDED_STARTUPINFO_PRESENT
            };

        let mut process_info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
        let created = if let Some(profile) = request.sandbox_profile {
            let sandbox_token = create_sandbox_token(profile)?;
            unsafe {
                CreateProcessAsUserW(
                    sandbox_token.0,
                    application_w.as_ptr(),
                    command_line_w.as_mut_ptr(),
                    null(),
                    null(),
                    i32::from(standard_handles.is_some()),
                    creation_flags,
                    null(),
                    cwd_w.as_ref().map(|v| v.as_ptr()).unwrap_or(null()),
                    &startup.StartupInfo,
                    &mut process_info,
                )
            }
        } else {
            unsafe {
                CreateProcessW(
                    application_w.as_ptr(),
                    command_line_w.as_mut_ptr(),
                    null(),
                    null(),
                    i32::from(standard_handles.is_some()),
                    creation_flags,
                    null_mut(),
                    cwd_w.as_ref().map(|v| v.as_ptr()).unwrap_or(null()),
                    &startup.StartupInfo,
                    &mut process_info,
                )
            }
        };
        if created == 0 {
            let err = unsafe { GetLastError() };
            let api = if request.sandbox_profile.is_some() {
                "CreateProcessAsUserW"
            } else {
                "CreateProcessW"
            };
            return Err(format!(
                "{api} failed for {} (win32={err})",
                request.application
            ));
        }

        Ok((
            Handle(process_info.hProcess),
            Handle(process_info.hThread),
            process_info.dwProcessId,
        ))
    }

    fn prepare_target(request: &LaunchRequest) -> Result<(Handle, SuspendedTarget, String), String> {
        let helper_pid = unsafe { GetCurrentProcessId() };
        let helper_instance_id = process_instance_id(unsafe { GetCurrentProcess() })?;
        publish_helper_marker(request, helper_pid, &helper_instance_id)?;
        let helper_parent_pid = current_parent_pid()?;
        if helper_parent_pid != request.owner_pid {
            return Err(format!(
                "Windows supervisor owner PID {} does not match helper parent {}",
                request.owner_pid, helper_parent_pid
            ));
        }
        let owner_handle = unsafe {
            OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                request.owner_pid,
            )
        };
        if owner_handle.is_null() || owner_handle == INVALID_HANDLE_VALUE {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "OpenProcess(runtime owner {}) failed (win32={error})",
                request.owner_pid
            ));
        }
        let owner = Handle(owner_handle);
        let observed_owner_instance_id = process_instance_id(owner.0)?;
        if observed_owner_instance_id != request.owner_process_instance_id {
            return Err(format!(
                "Windows supervisor owner process instance {} does not match requested {}",
                observed_owner_instance_id, request.owner_process_instance_id
            ));
        }
        if request.detached {
            let mut contained = 0;
            if unsafe { IsProcessInJob(GetCurrentProcess(), null_mut(), &mut contained) } == 0 {
                return Err("Detached helper inherited Job containment could not be observed".into());
            }
            if contained != 0 {
                return Err("Detached helper remains inside an inherited containing Job".into());
            }
        }
        let standard_handles = inherited_standard_handles()?;
        let target = create_suspended_target(request, Some(&standard_handles))?;
        Ok((owner, target, helper_instance_id))
    }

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

    fn run_request(request: Request) -> Result<u32, String> {
        let (launch_failed_file, request_id, runtime_occurrence_id) = pre_target_identity(&request);
        let request = match launch_request(request) {
            Ok(request) => request,
            Err(primary) => {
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
        if request.runtime_occurrence_id.is_empty() || request.owner_process_instance_id.is_empty()
        {
            return Err("runtime owner occurrence identity is missing".into());
        }
        let (owner, target, helper_instance_id) = match prepare_target(&request) {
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
            Err(error) => return Err(settle_target_after_failure(error, &request, &target)),
        };

        if let Err(error) = publish_ready_marker(
            &request.ready_file,
            &request.request_id,
            &request.runtime_occurrence_id,
            target.pid,
            &target_instance_id,
            request.terminate_children_on_root_exit,
            request.sandbox_profile,
            request.detached,
        ) {
            return Err(settle_target_after_failure(error, &request, &target));
        }

        let resumed = unsafe { ResumeThread(target.thread.0) };
        if resumed == u32::MAX {
            return Err(settle_target_after_failure(
                "ResumeThread failed".into(),
                &request,
                &target,
            ));
        }

        let mut cancellation_applied = false;
        let mut transferred = false;
        loop {
            let waited = unsafe { WaitForSingleObject(target.process.0, 20) };
            if waited == WAIT_OBJECT_0 {
                break;
            }
            if waited != WAIT_TIMEOUT {
                let error = unsafe { GetLastError() };
                return Err(settle_target_after_failure(
                    format!("WaitForSingleObject failed for target process (win32={error})"),
                    &request,
                    &target,
                ));
            }
            if transferred { continue; }
            let owner_dead = unsafe { WaitForSingleObject(owner.0, 0) } == WAIT_OBJECT_0;
            if owner_dead || cancellation_requested(&request.cancel_file) {
                if let Some(job) = target.job.as_ref() {
                    terminate_job_once(job.0, &mut cancellation_applied)?;
                } else {
                    terminate_process_handle(target.process.0, target.pid)?;
                    cancellation_applied = true;
                }
            } else if !cancellation_applied {
                transferred = match commit_transfer_if_requested(&request, &target, &target_instance_id, &helper_instance_id) {
                    Ok(committed) => committed,
                    Err(error) => return Err(settle_target_after_failure(error, &request, &target)),
                };
            }
        }
        let mut code = 1u32;
        let read_exit_code = unsafe { GetExitCodeProcess(target.process.0, &mut code) };
        if read_exit_code == 0 {
            let error = unsafe { GetLastError() };
            return Err(settle_target_after_failure(
                format!("GetExitCodeProcess failed for target process (win32={error})"),
                &request,
                &target,
            ));
        }
        if let Some(job) = target.job.as_ref() {
            if request.terminate_children_on_root_exit {
                terminate_job_once(job.0, &mut cancellation_applied)?;
            }
            if let Err(error) = wait_for_job_active_process_zero(
                job.0,
                &request.cancel_file,
                Some(owner.0),
                &mut cancellation_applied,
            ) {
                return Err(settle_target_after_failure(error, &request, &target));
            }
        }
        publish_settlement_marker(&request, target.pid)?;
        drop(target);
        Ok(code)
    }

    fn helper_marker_file(ready_file: &str) -> String {
        std::path::Path::new(ready_file)
            .with_file_name("helper.json")
            .to_string_lossy()
            .into_owned()
    }

    /// Published before any target exists so a successor can always prove this
    /// helper occurrence dead, even when the helper is killed mid-request.
    fn publish_helper_marker(
        request: &LaunchRequest,
        helper_pid: u32,
        helper_process_instance_id: &str,
    ) -> Result<(), String> {
        let helper_file = helper_marker_file(&request.ready_file);
        let temporary_file = format!("{helper_file}.{helper_pid}.tmp");
        let marker = HelperMarker {
            protocol: 1,
            request_id: &request.request_id,
            helper_pid,
            helper_process_instance_id,
            runtime_occurrence_id: &request.runtime_occurrence_id,
        };
        let mut file = fs::File::create(&temporary_file)
            .map_err(|error| format!("create helper marker failed: {error}"))?;
        if let Err(error) = serde_json::to_writer(&mut file, &marker) {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("serialize helper marker failed: {error}"));
        }
        if let Err(error) = file.sync_all() {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("flush helper marker failed: {error}"));
        }
        drop(file);
        if let Err(error) = fs::rename(&temporary_file, &helper_file) {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("publish helper marker failed: {error}"));
        }
        Ok(())
    }

    fn publish_ready_marker(
        ready_file: &str,
        request_id: &str,
        runtime_occurrence_id: &str,
        target_pid: u32,
        target_process_instance_id: &str,
        terminate_children_on_root_exit: bool,
        sandbox_profile: Option<SandboxProfile>,
        detached: bool,
    ) -> Result<(), String> {
        let helper_pid = unsafe { GetCurrentProcessId() };
        let temporary_file = format!("{ready_file}.{helper_pid}.tmp");
        let marker = ReadyMarker {
            protocol: READY_PROTOCOL,
            detached,
            request_id,
            helper_pid,
            target_pid,
            target_process_instance_id,
            runtime_occurrence_id,
            terminate_children_on_root_exit: terminate_children_on_root_exit.then_some(true),
            sandbox_profile,
        };
        let mut file = fs::File::create(&temporary_file)
            .map_err(|error| format!("create ready marker failed: {error}"))?;
        if let Err(error) = serde_json::to_writer(&mut file, &marker) {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("serialize ready marker failed: {error}"));
        }
        if let Err(error) = file.sync_all() {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("flush ready marker failed: {error}"));
        }
        drop(file);
        if let Err(error) = fs::rename(&temporary_file, ready_file) {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("publish ready marker failed: {error}"));
        }
        Ok(())
    }

    fn publish_settlement_marker(request: &LaunchRequest, target_pid: u32) -> Result<(), String> {
        let helper_pid = unsafe { GetCurrentProcessId() };
        let temporary_file = format!("{}.{}.tmp", request.settled_file, helper_pid);
        let marker = SettlementMarker {
            protocol: 1,
            request_id: &request.request_id,
            helper_pid,
            target_pid,
            active_processes: 0,
            runtime_occurrence_id: &request.runtime_occurrence_id,
        };
        let mut file = fs::File::create(&temporary_file)
            .map_err(|error| format!("create settlement marker failed: {error}"))?;
        if let Err(error) = serde_json::to_writer(&mut file, &marker) {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("serialize settlement marker failed: {error}"));
        }
        if let Err(error) = file.sync_all() {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("flush settlement marker failed: {error}"));
        }
        drop(file);
        if let Err(error) = fs::rename(&temporary_file, &request.settled_file) {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!("publish settlement marker failed: {error}"));
        }
        Ok(())
    }

    fn publish_pre_target_settlement_marker(request: &LaunchRequest) -> Result<(), String> {
        publish_pre_target_settlement_marker_fields(
            &request.launch_failed_file,
            &request.request_id,
            &request.runtime_occurrence_id,
        )
    }

    fn publish_pre_target_settlement_marker_fields(
        launch_failed_file: &str,
        request_id: &str,
        runtime_occurrence_id: &str,
    ) -> Result<(), String> {
        let helper_pid = unsafe { GetCurrentProcessId() };
        let temporary_file = format!("{}.{}.tmp", launch_failed_file, helper_pid);
        let marker = PreTargetSettlementMarker {
            protocol: 1,
            request_id,
            helper_pid,
            stage: "target_not_created",
            active_processes: 0,
            runtime_occurrence_id,
        };
        let mut file = fs::File::create(&temporary_file)
            .map_err(|error| format!("create pre-target settlement marker failed: {error}"))?;
        if let Err(error) = serde_json::to_writer(&mut file, &marker) {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!(
                "serialize pre-target settlement marker failed: {error}"
            ));
        }
        if let Err(error) = file.sync_all() {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!(
                "flush pre-target settlement marker failed: {error}"
            ));
        }
        drop(file);
        if let Err(error) = fs::rename(&temporary_file, launch_failed_file) {
            let _ = fs::remove_file(&temporary_file);
            return Err(format!(
                "publish pre-target settlement marker failed: {error}"
            ));
        }
        Ok(())
    }

    fn settle_target_after_failure(
        primary: String,
        request: &LaunchRequest,
        target: &SuspendedTarget,
    ) -> String {
        let cleanup = if let Some(job) = target.job.as_ref() {
            let mut cancellation_applied = false;
            terminate_job_once(job.0, &mut cancellation_applied)
                .and_then(|()| {
                    wait_for_job_active_process_zero(job.0, "", None, &mut cancellation_applied)
                })
                .and_then(|()| publish_settlement_marker(request, target.pid))
        } else {
            terminate_process_handle(target.process.0, target.pid)
                .and_then(|()| publish_settlement_marker(request, target.pid))
        };
        match cleanup {
            Ok(()) => primary,
            Err(cleanup) => format!("{primary}; managed physical settlement failed: {cleanup}"),
        }
    }

    fn terminate_process_handle(process: HANDLE, pid: u32) -> Result<(), String> {
        let initial_state = unsafe { WaitForSingleObject(process, 0) };
        if initial_state == WAIT_OBJECT_0 {
            return Ok(());
        }
        let terminated = unsafe { TerminateProcess(process, 1) };
        if terminated == 0 {
            let error = unsafe { GetLastError() };
            let next_state = unsafe { WaitForSingleObject(process, 0) };
            if next_state == WAIT_OBJECT_0 {
                return Ok(());
            }
            return Err(format!(
                "TerminateProcess failed for pid {pid} (win32={error})"
            ));
        }
        let waited = unsafe { WaitForSingleObject(process, 1000) };
        if waited != WAIT_OBJECT_0 {
            return Err(format!(
                "process {pid} did not exit after TerminateProcess (wait={waited})"
            ));
        }
        Ok(())
    }

    fn current_parent_pid() -> Result<u32, String> {
        type QueryInformation =
            unsafe extern "system" fn(HANDLE, i32, *mut c_void, u32, *mut u32) -> NTSTATUS;
        // Ntdll is loaded for this process's lifetime; this is a borrowed module.
        let module = unsafe { GetModuleHandleW(wide_null("ntdll.dll").as_ptr()) };
        if module.is_null() {
            return Err(format!(
                "GetModuleHandleW(ntdll.dll) failed (win32={})",
                unsafe { GetLastError() }
            ));
        }
        let address = unsafe { GetProcAddress(module, b"NtQueryInformationProcess\0".as_ptr()) }
            .ok_or_else(|| {
                format!(
                    "NtQueryInformationProcess is unavailable (win32={})",
                    unsafe { GetLastError() }
                )
            })?;
        // The SDK supplies PROCESS_BASIC_INFORMATION; only the documented dynamic
        // entry point needs a function-pointer signature here.
        let query: QueryInformation = unsafe { std::mem::transmute(address) };
        let mut information: PROCESS_BASIC_INFORMATION = unsafe { std::mem::zeroed() };
        let expected_length = std::mem::size_of_val(&information) as u32;
        let mut returned_length = 0;
        let status = unsafe {
            query(
                GetCurrentProcess(),
                0,
                &mut information as *mut _ as *mut c_void,
                expected_length,
                &mut returned_length,
            )
        };
        if status < 0 {
            return Err(format!("NtQueryInformationProcess(ProcessBasicInformation) failed (ntstatus=0x{status:08x})"));
        }
        if returned_length != expected_length {
            return Err(format!("Windows parent process query returned {returned_length} bytes; expected {expected_length}"));
        }
        let helper_pid = unsafe { GetCurrentProcessId() };
        if information.UniqueProcessId != helper_pid as usize {
            return Err(format!(
                "Windows parent process query identity {} does not match helper {helper_pid}",
                information.UniqueProcessId
            ));
        }
        let parent_pid = u32::try_from(information.InheritedFromUniqueProcessId)
            .map_err(|_| "Windows parent process identifier is out of range".to_string())?;
        if parent_pid == 0 {
            return Err("Windows supervisor helper parent process is unavailable".into());
        }
        Ok(parent_pid)
    }

    fn snapshot_processes() -> Result<Vec<ProcessInfo>, String> {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            let err = unsafe { GetLastError() };
            return Err(format!("CreateToolhelp32Snapshot failed (win32={err})"));
        }
        let snapshot = Handle(snapshot);
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

        let first = unsafe { Process32FirstW(snapshot.0, &mut entry) };
        if first == 0 {
            let err = unsafe { GetLastError() };
            return Err(format!("Process32FirstW failed (win32={err})"));
        }

        let mut processes = Vec::new();
        loop {
            processes.push(ProcessInfo {
                pid: entry.th32ProcessID,
                parent_pid: entry.th32ParentProcessID,
            });
            let next = unsafe { Process32NextW(snapshot.0, &mut entry) };
            if next == 0 {
                let error = unsafe { GetLastError() };
                if error == ERROR_NO_MORE_FILES {
                    break;
                }
                return Err(format!("Process32NextW failed (win32={error})"));
            }
        }
        Ok(processes)
    }

    fn descendant_pids(root_pid: u32, processes: &[ProcessInfo]) -> Vec<u32> {
        let mut result = Vec::new();
        let mut stack = vec![root_pid];
        while let Some(parent_pid) = stack.pop() {
            for process in processes
                .iter()
                .filter(|process| process.parent_pid == parent_pid)
            {
                if process.pid == root_pid || result.contains(&process.pid) {
                    continue;
                }
                result.push(process.pid);
                stack.push(process.pid);
            }
        }
        result
    }

    fn open_terminable_process(pid: u32) -> Result<Option<Handle>, String> {
        let handle = unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            let err = unsafe { GetLastError() };
            if err == ERROR_INVALID_PARAMETER {
                return Ok(None);
            }
            return Err(format!("OpenProcess failed for pid {pid} (win32={err})"));
        }
        Ok(Some(Handle(handle)))
    }

    fn terminate_pid(pid: u32) -> Result<(), String> {
        let Some(process) = open_terminable_process(pid)? else {
            return Ok(());
        };

        terminate_process_handle(process.0, pid)
    }

    fn terminate_process_tree(pid: u32) -> Result<(), String> {
        let processes = snapshot_processes()?;
        let mut descendants = descendant_pids(pid, &processes);
        descendants.reverse();
        // Terminate the owner first so it cannot create more descendants while
        // cleanup walks the immutable snapshot. The remaining snapshotted
        // descendants are then terminated deepest-first.
        let mut targets = vec![pid];
        targets.extend(descendants);
        let failures = targets
            .into_iter()
            .filter_map(|target| terminate_pid(target).err())
            .collect::<Vec<_>>();
        if !failures.is_empty() {
            return Err(format!(
                "failed to terminate one or more process-tree members: {}",
                failures.join("; ")
            ));
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{
            process::Command,
            thread,
            time::{Duration, Instant},
        };

        #[test]
        fn direct_parent_query_matches_the_independent_current_process_graph() {
            let helper_pid = unsafe { GetCurrentProcessId() };
            let observed = snapshot_processes()
                .expect("observe independent system process graph")
                .into_iter()
                .find(|process| process.pid == helper_pid)
                .expect("observe this current process");
            assert_eq!(
                current_parent_pid().expect("query current parent"),
                observed.parent_pid
            );
        }

        #[test]
        fn owner_admission_refusals_publish_correlated_pre_target_settlement() {
            let helper_pid = unsafe { GetCurrentProcessId() };
            let parent_pid = snapshot_processes()
                .expect("observe current process graph")
                .into_iter()
                .find(|process| process.pid == helper_pid)
                .expect("observe this test process")
                .parent_pid;
            let parent_handle =
                unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, parent_pid) };
            assert!(!parent_handle.is_null());
            let parent_identity =
                process_instance_id(Handle(parent_handle).0).expect("observe parent birth");
            let temporary =
                fs::canonicalize(env::temp_dir()).expect("resolve owned test temporary root");
            for (kind, owner_pid, owner_identity, expected_error) in [
                ("pid", helper_pid, "native-test-owner".to_string(), format!("Windows supervisor owner PID {helper_pid} does not match helper parent {parent_pid}")),
                ("birth", parent_pid, "win32:0".to_string(), format!("Windows supervisor owner process instance {parent_identity} does not match requested win32:0")),
            ] {
                let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).expect("current time").as_nanos();
                let directory = temporary.join(format!("opencorvus-parent-admission-{helper_pid}-{kind}-{nonce}"));
                fs::create_dir(&directory).expect("create exact owned test directory");
                let request_id = format!("owner-admission-{kind}");
                let outcome = (|| -> Result<(String, serde_json::Value), String> {
                    let request: Request = serde_json::from_value(serde_json::json!({
                        "kind":"command", "executable":"cmd.exe", "args":["/d","/s","/c","exit","0"],
                        "cwd":null, "cancel_file":directory.join("cancel"), "ready_file":directory.join("ready.json"),
                        "launch_failed_file":directory.join("launch-failed.json"), "settled_file":directory.join("settled.json"),
                        "request_id":request_id, "owner_pid":owner_pid, "owner_process_instance_id":owner_identity,
                        "runtime_occurrence_id":"native-parent-admission"
                    })).map_err(|error| error.to_string())?;
                    let error = run_request(request).err().ok_or_else(|| "Expected the declared owner admission error".to_string())?;
                    let marker = fs::read_to_string(directory.join("launch-failed.json")).map_err(|error| error.to_string())?;
                    let marker = serde_json::from_str(&marker).map_err(|error| error.to_string())?;
                    Ok((error, marker))
                })();
                assert_eq!(directory.parent(), Some(temporary.as_path()));
                fs::remove_dir_all(&directory).expect("remove exact owned test directory after native call returns");
                let (error, marker) = outcome.expect("owner refusal and original correlated pre-target fact");
                assert_eq!(error, expected_error);
                assert_eq!(marker, serde_json::json!({
                    "protocol":1, "request_id":request_id, "helper_pid":helper_pid,
                    "stage":"target_not_created", "active_processes":0,
                    "runtime_occurrence_id":"native-parent-admission"
                }));
            }
        }

        #[test]
        fn transfer_codecs_preserve_canonical_process_occurrence_id_fields() {
            let owner = serde_json::json!({"occurrenceID":"old-runtime","pid":41,"processInstanceID":"win32:101"});
            let successor = serde_json::json!({"occurrenceID":"new-runtime","pid":42,"processInstanceID":"win32:102"});
            let request: TransferRequest = serde_json::from_value(serde_json::json!({
                "protocol":1,"request_id":"request-1","expected_owner":owner,"successor":successor
            })).expect("decode current transfer request");
            assert_eq!(request.expected_owner, ProcessOwner { occurrence_id:"old-runtime".into(), pid:41, process_instance_id:"win32:101".into() });
            let ready: RestartReady = serde_json::from_value(serde_json::json!({
                "protocol":1,"request_id":"request-1","successor":successor,"url":"http://127.0.0.1:17888"
            })).expect("decode current application Ready");
            assert_eq!(ready.successor, request.successor);
            let receipt = TransferReceipt { protocol:1, request_id:"request-1", outcome:"committed",
                previous_owner:&request.expected_owner, successor:&request.successor,
                helper:TransferHelper { pid:43, process_instance_id:"win32:103" } };
            assert_eq!(serde_json::to_value(receipt).expect("encode committed receipt"), serde_json::json!({
                "protocol":1,"request_id":"request-1","outcome":"committed","previous_owner":owner,
                "successor":successor,"helper":{"pid":43,"processInstanceID":"win32:103"}
            }));
        }

        #[test]
        fn dropping_job_terminates_target_before_resume() {
            let executable = env::current_exe().expect("resolve current test executable");
            let request = LaunchRequest {
                application: executable.to_string_lossy().into_owned(),
                terminate_children_on_root_exit: false,
                sandbox_profile: None,
                command_line: quote_arg(&executable.to_string_lossy()),
                cwd: None,
                cancel_file: String::new(),
                ready_file: String::new(),
                launch_failed_file: String::new(),
                settled_file: String::new(),
                request_id: "native-job-ownership-test".into(),
                owner_pid: unsafe { GetCurrentProcessId() },
                owner_process_instance_id: "native-test-owner".into(),
                runtime_occurrence_id: "native-test-occurrence".into(),
                detached: false,
            };
            let target = create_suspended_target(&request, None)
                .expect("create suspended target atomically assigned to job");
            let SuspendedTarget {
                job,
                process,
                thread,
                pid,
            } = target;
            drop(thread);
            drop(job.expect("managed target owns a cleanup job"));

            let waited = unsafe { WaitForSingleObject(process.0, 2_000) };
            if waited != WAIT_OBJECT_0 {
                let cleanup = terminate_process_handle(process.0, pid);
                panic!(
                    "suspended target did not exit when its job closed (wait={waited}, cleanup={cleanup:?})"
                );
            }
        }

        #[test]
        fn managed_job_settles_only_after_every_assigned_process_exits() {
            let job = create_job(None).expect("create managed test job");
            let command = env::var("COMSPEC").expect("resolve Windows command interpreter");
            let root_request = LaunchRequest {
                application: command.clone(),
                terminate_children_on_root_exit: false,
                sandbox_profile: None,
                command_line: format!("{} /d /s /c exit 7", quote_arg(&command)),
                cwd: None,
                cancel_file: String::new(),
                ready_file: String::new(),
                launch_failed_file: String::new(),
                settled_file: String::new(),
                request_id: "native-job-root-test".into(),
                owner_pid: unsafe { GetCurrentProcessId() },
                owner_process_instance_id: "native-test-owner".into(),
                runtime_occurrence_id: "native-test-occurrence".into(),
                detached: false,
            };
            let descendant_request = LaunchRequest {
                application: command.clone(),
                terminate_children_on_root_exit: false,
                sandbox_profile: None,
                command_line: format!("{} /d /s /c ping 127.0.0.1 -n 2 >NUL", quote_arg(&command)),
                cwd: None,
                cancel_file: String::new(),
                ready_file: String::new(),
                launch_failed_file: String::new(),
                settled_file: String::new(),
                request_id: "native-job-descendant-test".into(),
                owner_pid: unsafe { GetCurrentProcessId() },
                owner_process_instance_id: "native-test-owner".into(),
                runtime_occurrence_id: "native-test-occurrence".into(),
                detached: false,
            };
            let (root, root_thread, root_pid) =
                create_suspended_process(&root_request, None, Some(job.0))
                    .expect("create managed root");
            let (descendant, descendant_thread, descendant_pid) =
                create_suspended_process(&descendant_request, None, Some(job.0))
                    .expect("create managed descendant");
            assert_ne!(unsafe { ResumeThread(root_thread.0) }, u32::MAX);
            assert_ne!(unsafe { ResumeThread(descendant_thread.0) }, u32::MAX);
            assert_eq!(
                unsafe { WaitForSingleObject(root.0, 2_000) },
                WAIT_OBJECT_0,
                "managed root {root_pid} did not exit"
            );
            let active_after_root =
                job_active_process_count(job.0).expect("query managed Job membership");
            assert!(
                active_after_root >= 1,
                "managed descendant {descendant_pid} must retain the Job after root exit; active={active_after_root}"
            );
            let mut cancellation_applied = false;
            wait_for_job_active_process_zero(job.0, "", None, &mut cancellation_applied)
                .expect("wait for managed Job active-process-zero");
            assert_eq!(
                unsafe { WaitForSingleObject(descendant.0, 0) },
                WAIT_OBJECT_0
            );
        }

        #[test]
        fn terminate_tree_reclaims_owner_and_snapshotted_descendants() {
            let mut owner = Command::new("cmd.exe")
                .args(["/C", "ping 127.0.0.1 -n 60 >NUL"])
                .spawn()
                .expect("spawn process-tree owner");
            let owner_pid = owner.id();
            let deadline = Instant::now() + Duration::from_secs(3);
            let descendants = loop {
                let processes = snapshot_processes().expect("snapshot spawned process tree");
                let descendants = descendant_pids(owner_pid, &processes);
                if !descendants.is_empty() || Instant::now() >= deadline {
                    break descendants;
                }
                thread::sleep(Duration::from_millis(20));
            };
            assert!(
                !descendants.is_empty(),
                "cmd process-tree owner did not publish a descendant"
            );

            terminate_process_tree(owner_pid).expect("terminate owner and descendants");
            let owner_status = owner.wait().expect("wait for terminated owner");
            assert_eq!(
                owner_status.code(),
                Some(1),
                "terminated owner must expose the TerminateProcess exit code"
            );
            for descendant in descendants {
                let state =
                    open_terminable_process(descendant).expect("inspect terminated descendant");
                if let Some(process) = state {
                    assert_eq!(
                        unsafe { WaitForSingleObject(process.0, 0) },
                        WAIT_OBJECT_0,
                        "descendant {descendant} remains running"
                    );
                }
            }
        }

        #[test]
        fn low_integrity_sandbox_reads_medium_files_and_denies_writes_in_kernel() {
            let temporary =
                fs::canonicalize(env::temp_dir()).expect("resolve owned test temporary root");
            let nonce = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("current time")
                .as_nanos();
            let dir = temporary.join(format!("opencorvus-low-il-{}-{nonce}", unsafe {
                GetCurrentProcessId()
            }));
            fs::create_dir(&dir).expect("create test dir");
            let readable = dir.join("read-me.txt");
            let blocked_target = dir.join("blocked-write.txt");
            fs::write(&readable, "hello-from-medium-il").expect("seed medium-IL file");

            let command = env::var("COMSPEC").expect("resolve Windows command interpreter");
            let run_cmd = |profile: SandboxProfile, script: String| -> u32 {
                let request = LaunchRequest {
                    application: command.clone(),
                    terminate_children_on_root_exit: true,
                    sandbox_profile: Some(profile),
                    command_line: format!("{} /d /s /c {script}", quote_arg(&command)),
                    cwd: Some(dir.to_string_lossy().into_owned()),
                    cancel_file: String::new(),
                    ready_file: String::new(),
                    launch_failed_file: String::new(),
                    settled_file: String::new(),
                    request_id: "native-sandbox-test".into(),
                    owner_pid: unsafe { GetCurrentProcessId() },
                    owner_process_instance_id: "native-test-owner".into(),
                    runtime_occurrence_id: "native-test-occurrence".into(),
                    detached: false,
                };
                let target = create_suspended_target(&request, None)
                    .expect("spawn target under Windows sandbox profile");
                assert_ne!(unsafe { ResumeThread(target.thread.0) }, u32::MAX);
                assert_eq!(
                    unsafe { WaitForSingleObject(target.process.0, 5_000) },
                    WAIT_OBJECT_0
                );
                let mut exit_code = 1u32;
                assert_ne!(
                    unsafe { GetExitCodeProcess(target.process.0, &mut exit_code) },
                    0
                );
                exit_code
            };

            let read_exit = run_cmd(
                SandboxProfile::LowIntegrityReadOnly,
                format!("type \"{}\" >NUL", readable.display()),
            );
            let write_exit = run_cmd(
                SandboxProfile::LowIntegrityReadOnly,
                format!("echo blocked > \"{}\"", blocked_target.display()),
            );
            let restricted_exit = run_cmd(
                SandboxProfile::RestrictedToken,
                "exit 0".to_string(),
            );
            let blocked_exists = blocked_target.exists();
            let _ = fs::remove_dir_all(&dir);

            assert_eq!(read_exit, 0, "Low-IL child must read Medium-IL files");
            assert_ne!(
                write_exit, 0,
                "Windows kernel Mandatory Integrity Control must block Low-IL write to Medium-IL dir"
            );
            assert!(
                !blocked_exists,
                "Low-IL write attempt must not create target file on disk"
            );
            assert_eq!(
                restricted_exit, 0,
                "RestrictedToken child must run cleanly inside UI-restricted Job"
            );
        }

        #[test]
        fn oversized_shell_commands_materialize_request_scoped_scripts_within_create_process_limit() {
            let temporary =
                fs::canonicalize(env::temp_dir()).expect("resolve owned test temporary root");
            let nonce = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("current time")
                .as_nanos();
            let dir = temporary.join(format!("opencorvus-oversized-shell-{}-{nonce}", unsafe {
                GetCurrentProcessId()
            }));
            fs::create_dir(&dir).expect("create owned request dir");
            let ready_file = dir.join("ready.json").to_string_lossy().into_owned();
            let oversized = format!("echo start\n# {}\necho done\n", "a".repeat(36_000));
            let base_request = |shell: &str, command: String| ShellRequest {
                command,
                terminate_children_on_root_exit: true,
                sandbox_profile: None,
                shell: shell.to_string(),
                cwd: None,
                cancel_file: dir.join("cancel").to_string_lossy().into_owned(),
                ready_file: ready_file.clone(),
                launch_failed_file: dir.join("launch-failed.json").to_string_lossy().into_owned(),
                settled_file: dir.join("settled.json").to_string_lossy().into_owned(),
                request_id: "oversized-shell-test".into(),
                owner_pid: unsafe { GetCurrentProcessId() },
                owner_process_instance_id: "native-test-owner".into(),
                runtime_occurrence_id: "native-test-occurrence".into(),
            };

            let outcome = (|| -> Result<(), String> {
                let bash = launch_shell_request(
                    base_request(r"C:\Program Files\Git\bin\bash.exe", oversized.clone()),
                    None,
                )?;
                assert!(
                    wide_null(&bash.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
                    "materialized bash command_line must fit CreateProcessW"
                );
                assert_eq!(
                    fs::read_to_string(dir.join("shell-command.sh")).map_err(|e| e.to_string())?,
                    oversized
                );

                let gated = launch_shell_request(
                    base_request(r"C:\Program Files\Git\bin\bash.exe", oversized.clone()),
                    Some(ShellStartGateRuntime {
                        executable: r"C:\bun\bun.exe".into(),
                        script: "process.exit(0)".into(),
                    }),
                )?;
                assert!(
                    wide_null(&gated.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
                    "materialized gated shell command_line must fit CreateProcessW"
                );

                let pwsh_body = format!("Write-Output '中文'\n# {}\n", "p".repeat(36_000));
                let pwsh = launch_shell_request(
                    base_request(
                        r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
                        pwsh_body.clone(),
                    ),
                    None,
                )?;
                assert!(
                    wide_null(&pwsh.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
                    "materialized PowerShell command_line must fit CreateProcessW"
                );
                let ps1_bytes = fs::read(dir.join("shell-command.ps1")).map_err(|e| e.to_string())?;
                assert_eq!(&ps1_bytes[..3], &[0xEF, 0xBB, 0xBF], "PowerShell script must include UTF-8 BOM");
                assert_eq!(std::str::from_utf8(&ps1_bytes[3..]).map_err(|e| e.to_string())?, pwsh_body);

                let cmd_body = format!("echo one\nrem {}\necho two", "c".repeat(36_000));
                let cmd = launch_shell_request(
                    base_request(r"C:\Windows\System32\cmd.exe", cmd_body),
                    None,
                )?;
                assert!(
                    wide_null(&cmd.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
                    "materialized cmd command_line must fit CreateProcessW"
                );
                assert!(
                    fs::read_to_string(dir.join("shell-command.cmd"))
                        .map_err(|e| e.to_string())?
                        .starts_with("@echo off\r\n")
                );
                Ok(())
            })();

            let _ = fs::remove_dir_all(&dir);
            outcome.expect("oversized shell materialization contract");
        }
    }

    pub fn main() {
        let mut args = env::args().skip(1);
        match (args.next().as_deref(), args.next()) {
            (Some("--detached-capability"), None) => {
                let mut contained = 0;
                let observed = unsafe { IsProcessInJob(GetCurrentProcess(), null_mut(), &mut contained) };
                let containment = if observed == 0 { "unobservable" } else if contained != 0 { "contained" } else { "independent" };
                println!("{}", serde_json::json!({ "protocol": READY_PROTOCOL, "containment": containment }));
                std::process::exit(0);
            }
            (Some("--version"), None) => {
                println!("{}", env!("CARGO_PKG_VERSION"));
                std::process::exit(0);
            }
            (Some("--request"), Some(request_path)) => {
                let body = match fs::read_to_string(&request_path) {
                    Ok(body) => body,
                    Err(err) => {
                        eprintln!("read request failed: {err}");
                        std::process::exit(2);
                    }
                };
                let request: Request = match serde_json::from_str(&body) {
                    Ok(request) => request,
                    Err(err) => {
                        eprintln!("parse request failed: {err}");
                        std::process::exit(2);
                    }
                };
                match run_request(request) {
                    Ok(code) => std::process::exit(code as i32),
                    Err(err) => {
                        eprintln!("opencorvus process supervisor failed: {err}");
                        std::process::exit(125);
                    }
                }
            }
            (Some("--process-instance-id"), Some(pid)) => {
                let pid = match pid.parse::<u32>() {
                    Ok(pid) if pid > 0 => pid,
                    _ => {
                        eprintln!("invalid process id for --process-instance-id");
                        std::process::exit(2);
                    }
                };
                let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
                if process.is_null() || process == INVALID_HANDLE_VALUE {
                    let error = unsafe { GetLastError() };
                    eprintln!("OpenProcess(identity {pid}) failed (win32={error})");
                    std::process::exit(125);
                }
                match process_instance_id(Handle(process).0) {
                    Ok(identity) => {
                        println!("{identity}");
                        std::process::exit(0);
                    }
                    Err(err) => {
                        eprintln!("read process identity failed: {err}");
                        std::process::exit(125);
                    }
                }
            }
            (Some("--kill-tree"), Some(pid)) => {
                let pid = match pid.parse::<u32>() {
                    Ok(pid) if pid > 0 => pid,
                    _ => {
                        eprintln!("invalid process id for --kill-tree");
                        std::process::exit(2);
                    }
                };
                match terminate_process_tree(pid) {
                    Ok(()) => std::process::exit(0),
                    Err(err) => {
                        eprintln!("opencorvus process tree cleanup failed: {err}");
                        std::process::exit(125);
                    }
                }
            }
            _ => {
                eprintln!(
                    "usage: opencorvus-process-supervisor --version | --request <json> | --process-instance-id <pid> | --kill-tree <pid>"
                );
                std::process::exit(2);
            }
        }
    }
}

#[cfg(windows)]
fn main() {
    windows_helper::main();
}

#[cfg(not(windows))]
fn main() {
    eprintln!("opencorvus-process-supervisor is only supported on Windows");
    std::process::exit(125);
}
