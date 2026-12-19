#[cfg(target_os = "macos")]
pub(crate) mod macos_webview_keyboard;
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x08000000;
// ── Windows: Job Object with KILL_ON_JOB_CLOSE ──────────────────────────────
//
// When the overlay exits (even on crash), closing the last handle to the job
// object causes Windows to terminate every process in the job — including all
// grandchildren spawned by the Bun server (PTY shells, JSON-RPC helpers, etc.).
#[cfg(windows)]
pub(crate) mod job_object {
    use std::ffi::c_void;

    pub type HANDLE = *mut c_void;
    const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;

    // JOBOBJECTINFOCLASS::JobObjectExtendedLimitInformation = 9
    const EXTENDED_LIMIT_INFO_CLASS: u32 = 9;
    // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    const KILL_ON_CLOSE: u32 = 0x00002000;

    #[repr(C)]
    struct IoCounters {
        read_op: u64,
        write_op: u64,
        other_op: u64,
        read_xfer: u64,
        write_xfer: u64,
        other_xfer: u64,
    }

    #[repr(C)]
    struct BasicLimitInfo {
        per_process_time: i64,
        per_job_time: i64,
        limit_flags: u32,
        min_ws: usize,
        max_ws: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct ExtendedLimitInfo {
        basic: BasicLimitInfo,
        io: IoCounters,
        process_mem_limit: usize,
        job_mem_limit: usize,
        peak_process_mem: usize,
        peak_job_mem: usize,
    }

    extern "system" {
        fn CreateJobObjectW(attrs: *const c_void, name: *const u16) -> HANDLE;
        fn SetInformationJobObject(job: HANDLE, class: u32, info: *const c_void, len: u32) -> i32;
        fn AssignProcessToJobObject(job: HANDLE, process: HANDLE) -> i32;
        fn CloseHandle(handle: HANDLE) -> i32;
    }

    /// Owns a Windows Job Object handle. Dropping closes the handle, which
    /// triggers KILL_ON_JOB_CLOSE and terminates the entire process tree.
    pub struct JobObject(HANDLE);

    impl Drop for JobObject {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    // HANDLE is just a pointer but we only ever use it from within a Mutex.
    unsafe impl Send for JobObject {}
    unsafe impl Sync for JobObject {}

    fn close_failed_job(job: HANDLE, error: String) -> String {
        let closed = unsafe { CloseHandle(job) };
        if closed == 0 {
            return format!(
                "{error}; CloseHandle failed: {}",
                std::io::Error::last_os_error()
            );
        }
        error
    }

    /// Creates a kill-on-close job object and assigns `child_handle` to it.
    pub fn create_and_assign(child_handle: HANDLE) -> Result<JobObject, String> {
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() || job == INVALID_HANDLE_VALUE {
            return Err(format!(
                "CreateJobObjectW failed: {}",
                std::io::Error::last_os_error()
            ));
        }
        let info = ExtendedLimitInfo {
            basic: BasicLimitInfo {
                limit_flags: KILL_ON_CLOSE,
                // SAFETY: all other fields are zero/null, which is valid.
                ..unsafe { std::mem::zeroed() }
            },
            // SAFETY: zero-initialised remaining fields are valid.
            ..unsafe { std::mem::zeroed() }
        };
        let ok = unsafe {
            SetInformationJobObject(
                job,
                EXTENDED_LIMIT_INFO_CLASS,
                &info as *const _ as *const c_void,
                std::mem::size_of::<ExtendedLimitInfo>() as u32,
            )
        };
        if ok == 0 {
            let error = format!(
                "SetInformationJobObject failed: {}",
                std::io::Error::last_os_error()
            );
            return Err(close_failed_job(job, error));
        }
        let assigned = unsafe { AssignProcessToJobObject(job, child_handle) };
        if assigned == 0 {
            let error = format!(
                "AssignProcessToJobObject failed: {}",
                std::io::Error::last_os_error()
            );
            return Err(close_failed_job(job, error));
        }
        Ok(JobObject(job))
    }
}

// ── Unix: process-group kill ─────────────────────────────────────────────────
//
// The child is spawned with process_group(0), making it a process group leader.
// All grandchildren inherit the group. On shutdown we send SIGKILL to the
// entire group via kill(-pgid, SIGKILL).
#[cfg(unix)]
extern "C" {
    pub(crate) fn kill(pid: i32, sig: i32) -> i32;
}
