use super::handles::Handle;
use super::protocol::ProcessInfo;
use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, HANDLE, INVALID_HANDLE_VALUE,
    WAIT_OBJECT_0,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, Sleep, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    PROCESS_TERMINATE,
};

pub(super) fn terminate_process_handle(process: HANDLE, pid: u32) -> Result<(), String> {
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

pub(super) fn snapshot_processes() -> Result<Vec<ProcessInfo>, String> {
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

pub(super) fn descendant_pids(root_pid: u32, processes: &[ProcessInfo]) -> Vec<u32> {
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

pub(super) fn open_terminable_process(pid: u32) -> Result<Option<Handle>, String> {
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

pub(super) fn terminate_process_tree(pid: u32) -> Result<(), String> {
    // Pin opened process objects across scans. A terminated member's PID
    // remains an ancestry link for children born during the previous pass.
    let mut owned = std::collections::BTreeMap::<u32, Handle>::new();
    let mut roots = vec![pid];
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(4);
    let mut empty_passes = 0;
    loop {
        let snapshot = snapshot_processes()?;
        let mut candidates = roots.clone();
        for root in &roots {
            for member in descendant_pids(*root, &snapshot) {
                if !candidates.contains(&member) {
                    candidates.push(member);
                }
            }
        }
        let mut found = false;
        for member in candidates {
            if std::time::Instant::now() >= deadline {
                return Err(format!(
                    "Process tree {pid} membership unresolved at {member}"
                ));
            }
            if let std::collections::btree_map::Entry::Vacant(entry) = owned.entry(member) {
                let Some(handle) = open_terminable_process(member)? else {
                    continue;
                };
                entry.insert(handle);
                if member != pid {
                    roots.push(member);
                }
            }
            let handle = owned[&member].0;
            if unsafe { WaitForSingleObject(handle, 0) } != WAIT_OBJECT_0 {
                terminate_process_handle(handle, member)?;
                found = true;
            }
        }
        empty_passes = if found { 0 } else { empty_passes + 1 };
        if empty_passes >= 2 {
            return Ok(());
        }
        unsafe { Sleep(20) };
    }
}
