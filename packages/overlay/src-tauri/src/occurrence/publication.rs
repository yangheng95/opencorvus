use super::{identity_path, ManagedProcessOccurrence, ManagedProcessOccurrenceLocator};
use serde::Serialize;
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
use std::{fs, path::Path};

#[derive(Serialize)]
struct ManagedProcessOccurrenceEnvelope {
    schema_version: u8,
    supervisor_observation_id: String,
    process_occurrence_id: String,
    predecessor_process_occurrence_id: Option<String>,
    predecessor_envelope_path: Option<String>,
    parent_pid: u32,
    port: Option<u16>,
    pid: Option<u32>,
    started_at_ms: u128,
    executable_path: String,
    build_identity: String,
    sidecar_log_path: String,
    state: String,
    shutdown_source: Option<String>,
    shutdown_reason: Option<String>,
    exit_code: Option<i32>,
    exit_signal: Option<i32>,
    terminal_at_ms: Option<u128>,
}

fn replace_file_atomically(temporary: &Path, target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };
        let source: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
        let destination: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
        let moved = unsafe {
            MoveFileExW(
                source.as_ptr(),
                destination.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if moved == 0 {
            return Err(format!(
                "cannot atomically replace {}: {}",
                target.display(),
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        fs::rename(temporary, target)
            .map_err(|err| format!("cannot atomically replace {}: {err}", target.display()))
    }
}

pub(crate) fn write_managed_process_occurrence(
    occurrence: &ManagedProcessOccurrence,
    state: &str,
    terminal_at_ms: Option<u128>,
    shutdown_source: Option<&str>,
    shutdown_reason: Option<&str>,
    exit_code: Option<i32>,
    exit_signal: Option<i32>,
) -> Result<(), String> {
    let envelope = ManagedProcessOccurrenceEnvelope {
        schema_version: 2,
        supervisor_observation_id: occurrence.supervisor_observation_id.clone(),
        process_occurrence_id: occurrence.id.clone(),
        predecessor_process_occurrence_id: occurrence.predecessor_id.clone(),
        predecessor_envelope_path: occurrence
            .predecessor_path
            .as_deref()
            .map(identity_path)
            .transpose()?
            .map(str::to_owned),
        parent_pid: occurrence.parent_pid,
        port: occurrence.port,
        pid: occurrence.pid,
        started_at_ms: occurrence.started_at_ms,
        executable_path: identity_path(&occurrence.executable_path)?.to_owned(),
        build_identity: env!("CARGO_PKG_VERSION").to_string(),
        sidecar_log_path: identity_path(&occurrence.sidecar_log_path)?.to_owned(),
        state: state.to_string(),
        shutdown_source: shutdown_source.map(str::to_string),
        shutdown_reason: shutdown_reason.map(str::to_string),
        exit_code,
        exit_signal,
        terminal_at_ms,
    };
    let bytes = serde_json::to_vec_pretty(&envelope).map_err(|err| err.to_string())?;
    let temporary = occurrence.path.with_extension("json.tmp");
    fs::write(&temporary, bytes).map_err(|err| {
        format!(
            "cannot write process occurrence {}: {err}",
            temporary.display()
        )
    })?;
    crate::paths::harden_private_file(&temporary).map_err(|err| {
        format!(
            "cannot harden process occurrence {}: {err}",
            temporary.display()
        )
    })?;
    replace_file_atomically(&temporary, &occurrence.path)
}

pub(crate) fn publish_managed_process_occurrence_locator(
    occurrence: &ManagedProcessOccurrence,
) -> Result<(), String> {
    let target = occurrence
        .path
        .parent()
        .ok_or("managed occurrence path has no parent")?
        .join("supervisor-current.json");
    let temporary = target.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(&ManagedProcessOccurrenceLocator {
        schema_version: 1,
        process_occurrence_id: occurrence.id.clone(),
        envelope_path: identity_path(&occurrence.path)?.to_owned(),
    })
    .map_err(|err| err.to_string())?;
    fs::write(&temporary, bytes)
        .map_err(|err| format!("cannot write supervisor locator: {err}"))?;
    crate::paths::harden_private_file(&temporary)
        .map_err(|err| format!("cannot harden supervisor locator: {err}"))?;
    replace_file_atomically(&temporary, &target)
}
