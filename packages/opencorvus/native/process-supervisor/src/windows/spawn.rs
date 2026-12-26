use super::handles::{
    inherited_standard_handles, wide_null, Handle, ProcessThreadAttributeList, StandardHandles,
    SuspendedTarget,
};
use super::identity::{current_parent_pid, process_instance_id};
use super::job::create_job;
use super::protocol::LaunchRequest;
use super::receipts::publish_helper_marker;
use super::token::create_sandbox_token;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{GetLastError, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::JobObjects::IsProcessInJob;
use windows_sys::Win32::System::Threading::{
    CreateProcessAsUserW, CreateProcessW, GetCurrentProcess, GetCurrentProcessId, OpenProcess,
    CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT,
    PROCESS_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

pub(super) fn create_suspended_target(
    request: &LaunchRequest,
    standard_handles: Option<&StandardHandles>,
) -> Result<SuspendedTarget, String> {
    if request.detached && request.sandbox_profile.is_some() {
        return Err("Detached Windows requests cannot combine with a sandbox profile".into());
    }
    let job = create_job(request.sandbox_profile)?;
    let (process, thread, pid) = create_suspended_process(request, standard_handles, job.0)?;
    Ok(SuspendedTarget {
        job,
        process,
        thread,
        pid,
    })
}

pub(super) fn create_suspended_process(
    request: &LaunchRequest,
    standard_handles: Option<&StandardHandles>,
    job: HANDLE,
) -> Result<(Handle, Handle, u32), String> {
    let attributes = ProcessThreadAttributeList::for_job(job, standard_handles)?;
    let mut command_line_w = wide_null(&request.command_line)?;
    let application_w = wide_null(&request.application)?;
    let cwd_w = request.cwd.as_deref().map(wide_null).transpose()?;
    let mut startup: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
    if let Some(handles) = standard_handles {
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = handles.input;
        startup.StartupInfo.hStdOutput = handles.output;
        startup.StartupInfo.hStdError = handles.error;
    }
    startup.lpAttributeList = attributes.pointer;
    let creation_flags = CREATE_SUSPENDED
        | CREATE_NO_WINDOW
        | CREATE_UNICODE_ENVIRONMENT
        | EXTENDED_STARTUPINFO_PRESENT;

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

pub(super) fn prepare_target(
    request: &LaunchRequest,
) -> Result<(Handle, SuspendedTarget, String), String> {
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
