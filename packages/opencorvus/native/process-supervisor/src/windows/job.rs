use super::handles::Handle;
use super::protocol::SandboxProfile;
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JobObjectBasicAccountingInformation, JobObjectBasicUIRestrictions,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_BASIC_UI_RESTRICTIONS,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, JOB_OBJECT_UILIMIT_DESKTOP,
    JOB_OBJECT_UILIMIT_DISPLAYSETTINGS, JOB_OBJECT_UILIMIT_EXITWINDOWS,
    JOB_OBJECT_UILIMIT_GLOBALATOMS, JOB_OBJECT_UILIMIT_HANDLES, JOB_OBJECT_UILIMIT_READCLIPBOARD,
    JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS, JOB_OBJECT_UILIMIT_WRITECLIPBOARD,
};

pub(super) fn create_job(sandbox_profile: Option<SandboxProfile>) -> Result<Handle, String> {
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

pub(super) fn job_active_process_count(job: HANDLE) -> Result<u32, String> {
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

// This is the dedicated successor Job. Existing members remain contained;
// children created from this point may break away, even before publication.
pub(super) fn configure_successor_job(job: HANDLE) -> Result<(), String> {
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    limits.BasicLimitInformation.LimitFlags =
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
    if unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const c_void,
            std::mem::size_of_val(&limits) as u32,
        )
    } == 0
    {
        return Err(format!(
            "Cannot configure successor job: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

// Keep kill-on-close enforceable across a helper crash. The exact child owns
// a non-inheritable, zero-access lifetime reference. Only the helper can
// terminate the Job, including on publication failure. The kernel closes the
// lifetime reference on target exit, even when the helper has already died.
pub(super) fn grant_job_lifetime(job: HANDLE, target: HANDLE) -> Result<(), String> {
    use windows_sys::Win32::Foundation::DuplicateHandle;
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let mut lifetime = null_mut();
    if unsafe { DuplicateHandle(GetCurrentProcess(), job, target, &mut lifetime, 0, 0, 0) } == 0 {
        return Err(format!(
            "Transfer Job lifetime failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}
