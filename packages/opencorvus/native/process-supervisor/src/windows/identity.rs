use super::handles::wide_null;
use std::ffi::c_void;
use windows_sys::Win32::Foundation::{GetLastError, FILETIME, HANDLE, NTSTATUS};
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, GetProcessTimes, PROCESS_BASIC_INFORMATION,
};

/// Creation-time process identity in the exact format the runtime's
/// process-occurrence observer computes, so a successor process can prove
/// this process dead without any live settlement handshake.
pub(super) fn process_instance_id(process: HANDLE) -> Result<String, String> {
    Ok(format!("win32:{}", process_lifetime(process)?.0))
}

#[derive(Debug, Clone, Copy)]
pub(super) struct ProcessIdentity {
    pub pid: u32,
    pub creation_time: u64,
}

pub(super) fn process_lifetime(process: HANDLE) -> Result<(u64, Option<u64>), String> {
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
    let ended = ((exit.dwHighDateTime as u64) << 32) | exit.dwLowDateTime as u64;
    Ok((
        filetime + DOTNET_EPOCH_OFFSET,
        (ended != 0).then_some(ended + DOTNET_EPOCH_OFFSET),
    ))
}

pub(super) fn current_parent_pid() -> Result<u32, String> {
    process_parent_pid(unsafe { GetCurrentProcess() }, unsafe {
        GetCurrentProcessId()
    })
}

pub(super) fn process_parent_pid(process: HANDLE, pid: u32) -> Result<u32, String> {
    type QueryInformation =
        unsafe extern "system" fn(HANDLE, i32, *mut c_void, u32, *mut u32) -> NTSTATUS;
    // Ntdll is loaded for this process's lifetime; this is a borrowed module.
    let module = unsafe { GetModuleHandleW(wide_null("ntdll.dll")?.as_ptr()) };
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
            process,
            0,
            &mut information as *mut _ as *mut c_void,
            expected_length,
            &mut returned_length,
        )
    };
    if status < 0 {
        return Err(format!(
            "NtQueryInformationProcess(ProcessBasicInformation) failed (ntstatus=0x{status:08x})"
        ));
    }
    if returned_length != expected_length {
        return Err(format!("Windows parent process query returned {returned_length} bytes; expected {expected_length}"));
    }
    if information.UniqueProcessId != pid as usize {
        return Err(format!(
            "Windows parent process query identity {} does not match process {pid}",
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
