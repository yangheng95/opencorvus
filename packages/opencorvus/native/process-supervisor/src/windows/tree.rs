use super::handles::Handle;
use super::identity::{process_lifetime, process_parent_pid, ProcessIdentity};
use super::protocol::ProcessInfo;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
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

#[derive(Clone, Copy)]
pub(super) struct CleanupDeadline(Instant);

impl CleanupDeadline {
    pub(super) fn from_unix_ms(deadline_ms: u64) -> Result<Self, String> {
        let start = Instant::now();
        let elapsed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?;
        let remaining = Duration::from_millis(deadline_ms).saturating_sub(elapsed);
        start
            .checked_add(remaining)
            .map(Self)
            .ok_or_else(|| "Invalid cleanup deadline".into())
    }

    fn remaining_ms(self) -> Result<u32, String> {
        let ms = self.0.saturating_duration_since(Instant::now()).as_millis();
        if ms == 0 {
            return Err("Process tree membership unresolved at cleanup deadline".into());
        }
        Ok(ms.min(u128::from(u32::MAX - 1)) as u32)
    }
}

fn terminate_handle_until(
    process: HANDLE,
    pid: u32,
    deadline: CleanupDeadline,
) -> Result<(), String> {
    deadline.remaining_ms()?;
    let initial_state = unsafe { WaitForSingleObject(process, 0) };
    if initial_state == WAIT_OBJECT_0 {
        return Ok(());
    }
    deadline.remaining_ms()?;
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
    let wait_ms = deadline.remaining_ms()?;
    let waited = unsafe { WaitForSingleObject(process, wait_ms) };
    if waited != WAIT_OBJECT_0 {
        return Err(format!(
            "process {pid} did not exit after TerminateProcess (wait={waited})"
        ));
    }
    Ok(())
}

fn snapshot_until(deadline: CleanupDeadline) -> Result<Vec<ProcessInfo>, String> {
    deadline.remaining_ms()?;
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        let err = unsafe { GetLastError() };
        return Err(format!("CreateToolhelp32Snapshot failed (win32={err})"));
    }
    let snapshot = Handle(snapshot);
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

    deadline.remaining_ms()?;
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
        deadline.remaining_ms()?;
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

#[cfg(test)]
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
    let handle = unsafe {
        OpenProcess(
            windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION
                | PROCESS_TERMINATE
                | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    };
    if handle.is_null() {
        let err = unsafe { GetLastError() };
        if err == ERROR_INVALID_PARAMETER {
            return Ok(None);
        }
        return Err(format!("OpenProcess failed for pid {pid} (win32={err})"));
    }
    Ok(Some(Handle(handle)))
}

#[derive(Debug, PartialEq)]
pub(super) enum CleanupError {
    OwnerIdentityMismatch,
    Unresolved(String),
}

impl From<String> for CleanupError {
    fn from(error: String) -> Self {
        Self::Unresolved(error)
    }
}

pub(super) fn terminate_tree_until(
    owner: ProcessIdentity,
    deadline: CleanupDeadline,
) -> Result<(), CleanupError> {
    deadline.remaining_ms()?;
    let pid = owner.pid;
    let root = open_terminable_process(pid)?.ok_or_else(|| format!("owner {pid} unavailable"))?;
    if process_lifetime(root.0)?.0 != owner.creation_time {
        return Err(CleanupError::OwnerIdentityMismatch);
    }
    // A snapshot supplies candidates only. Pin each edge from an already
    // owned parent and check the opened child's parent and lifetime. Never
    // traverse an unverified intermediate PID, even on a later pass.
    let mut owned = std::collections::BTreeMap::from([(pid, root)]);
    let mut empty_passes = 0;
    loop {
        let mut children = std::collections::HashMap::<u32, Vec<u32>>::new();
        for candidate in snapshot_until(deadline)? {
            deadline.remaining_ms()?;
            children
                .entry(candidate.parent_pid)
                .or_default()
                .push(candidate.pid);
        }
        let mut queue: Vec<_> = owned.keys().copied().collect();
        while let Some(parent) = queue.pop() {
            deadline.remaining_ms()?;
            let Some(candidates) = children.remove(&parent) else {
                continue;
            };
            for member in candidates {
                deadline.remaining_ms()?;
                if owned.contains_key(&member) {
                    continue;
                }
                let Some(handle) = open_terminable_process(member)? else {
                    continue;
                };
                if process_parent_pid(handle.0, member)? != parent {
                    continue;
                }
                let born = process_lifetime(handle.0)?.0;
                let (start, end) = process_lifetime(owned[&parent].0)?;
                if born < start || end.is_some_and(|end| born > end) {
                    continue;
                }
                owned.insert(member, handle);
                queue.push(member);
            }
        }
        let mut found = false;
        for (&member, handle) in &owned {
            deadline.remaining_ms()?;
            if unsafe { WaitForSingleObject(handle.0, 0) } != WAIT_OBJECT_0 {
                terminate_handle_until(handle.0, member, deadline)?;
                found = true;
            }
        }
        deadline.remaining_ms()?;
        empty_passes = if found { 0 } else { empty_passes + 1 };
        if empty_passes >= 2 {
            return Ok(());
        }
        let sleep_ms = deadline.remaining_ms()?.min(20);
        unsafe { Sleep(sleep_ms) };
    }
}

// Unit-test entry points supply their own budget in place of the CLI caller.
#[cfg(test)]
fn test_deadline() -> CleanupDeadline {
    CleanupDeadline(Instant::now() + Duration::from_secs(5))
}

#[cfg(test)]
pub(super) fn snapshot_processes() -> Result<Vec<ProcessInfo>, String> {
    snapshot_until(test_deadline())
}

#[cfg(test)]
pub(super) fn terminate_process_handle(process: HANDLE, pid: u32) -> Result<(), String> {
    terminate_handle_until(process, pid, test_deadline())
}

#[cfg(test)]
pub(super) fn terminate_process_tree(owner: ProcessIdentity) -> Result<(), CleanupError> {
    terminate_tree_until(owner, test_deadline())
}

#[cfg(test)]
mod deadline_tests {
    use super::*;

    #[test]
    fn elapsed_budget_reports_unresolved_membership_before_enumeration() {
        let expired = CleanupDeadline::from_unix_ms(1).unwrap();
        assert_eq!(
            snapshot_until(expired).err().as_deref(),
            Some("Process tree membership unresolved at cleanup deadline")
        );
    }
}
