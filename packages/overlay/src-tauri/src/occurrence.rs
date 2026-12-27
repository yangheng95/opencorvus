use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
#[cfg(target_os = "macos")]
use std::process::Command;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone)]
pub(crate) struct ManagedProcessOccurrence {
    pub(crate) id: String,
    pub(crate) supervisor_observation_id: String,
    pub(crate) path: PathBuf,
    pub(crate) started_at_ms: u128,
    pub(crate) parent_pid: u32,
    pub(crate) port: Option<u16>,
    pub(crate) host: &'static str,
    pub(crate) pid: Option<u32>,
    pub(crate) predecessor_id: Option<String>,
    pub(crate) predecessor_path: Option<PathBuf>,
    pub(crate) executable_path: PathBuf,
    pub(crate) sidecar_log_path: PathBuf,
    pub(crate) shutdown_request_path: PathBuf,
}

impl ManagedProcessOccurrence {
    pub(crate) fn startup_receipt_path(&self) -> PathBuf {
        self.path.with_extension("startup.json")
    }
}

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

#[derive(Serialize, Deserialize)]
struct ManagedProcessOccurrenceLocator {
    schema_version: u8,
    process_occurrence_id: String,
    envelope_path: String,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum ShutdownPhase {
    Admitted,
    Settled,
    Failed,
}

#[derive(Deserialize)]
struct ManagedProcessShutdownRequest {
    schema_version: u8,
    process_occurrence_id: String,
    source: String,
    reason: String,
    requested_at_ms: u128,
    phase: ShutdownPhase,
}

fn unix_time_millis() -> Result<u128, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .map_err(|err| format!("system clock is before Unix epoch: {err}"))
}

fn read_optional(path: &Path, id: &str, kind: &str) -> Result<Option<Vec<u8>>, String> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!(
            "cannot read {kind} for occurrence {id} at {}: {error}",
            path.display()
        )),
    }
}

pub(crate) fn identity_path(path: &Path) -> Result<&str, String> {
    path.to_str()
        .ok_or_else(|| format!("Process occurrence path is not valid UTF-8: {path:?}"))
}

pub(crate) fn prepare_managed_process_occurrence(
    data_dir: &Path,
    port: u16,
    executable_path: &Path,
    log_dir: &Path,
) -> Result<ManagedProcessOccurrence, String> {
    identity_path(data_dir)?;
    identity_path(executable_path)?;
    identity_path(log_dir)?;
    let started_at_ms = unix_time_millis()?;
    let parent_pid = std::process::id();
    static NEXT_LAUNCH: AtomicU64 = AtomicU64::new(0);
    let sequence = NEXT_LAUNCH.fetch_add(1, Ordering::Relaxed);
    let id = format!("process_{parent_pid}_{started_at_ms}_{port}_{sequence}");
    let directory = data_dir.join("process-occurrences");
    crate::paths::ensure_private_dir(&directory).map_err(|err| {
        format!(
            "cannot create process occurrence directory {}: {err}",
            directory.display()
        )
    })?;
    let locator_path = directory.join("supervisor-current.json");
    let predecessor = if let Some(bytes) =
        read_optional(&locator_path, &id, "supervisor process occurrence locator")?
    {
        let locator: ManagedProcessOccurrenceLocator =
            serde_json::from_slice(&bytes).map_err(|err| {
                format!(
                    "invalid supervisor process occurrence locator {}: {err}",
                    locator_path.display()
                )
            })?;
        if locator.schema_version != 1 {
            return Err(format!(
                "unsupported supervisor process occurrence locator schema {}",
                locator.schema_version
            ));
        }
        let previous = locator.process_occurrence_id;
        let envelope = PathBuf::from(locator.envelope_path);
        if previous.trim_matches(crate::paths::path_space).is_empty()
            || previous.contains(['/', '\\', ':', '\0'])
            || !envelope.is_absolute()
            || envelope != directory.join(format!("{previous}.json"))
        {
            return Err(format!("invalid supervisor process occurrence locator {}: expected a predecessor ID and its absolute managed envelope path", locator_path.display()));
        }
        Some((previous, envelope))
    } else {
        None
    };
    let occurrence = ManagedProcessOccurrence {
        path: directory.join(format!("{id}.json")),
        shutdown_request_path: directory.join(format!("{id}.shutdown.json")),
        supervisor_observation_id: format!(
            "observation_{parent_pid}_{started_at_ms}_{port}_{sequence}"
        ),
        sidecar_log_path: log_dir.join(format!("sidecar-{id}.log")),
        id,
        started_at_ms,
        parent_pid,
        port: (port != 0).then_some(port),
        host: crate::contracts::LOCAL_SERVER_HOST,
        pid: None,
        predecessor_id: predecessor.as_ref().map(|value| value.0.clone()),
        predecessor_path: predecessor.map(|value| value.1),
        executable_path: executable_path.to_path_buf(),
    };
    Ok(occurrence)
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

pub(crate) struct TerminalEvidence {
    pub(crate) occurrence: ManagedProcessOccurrence,
    pub(crate) observed_state: &'static str,
    pub(crate) shutdown_source: Option<&'static str>,
    pub(crate) settlement: crate::platform::TreeSettlement,
    pub(crate) observed_at: SystemTime,
}

impl TerminalEvidence {
    pub(crate) fn publish(&self) -> Result<&'static str, String> {
        publish_terminal(
            &self.occurrence,
            self.observed_state,
            self.shutdown_source,
            Some(self.settlement),
            self.observed_at,
        )
    }
}

pub(crate) fn terminalize_managed_process_occurrence(
    occurrence: &ManagedProcessOccurrence,
    observed_state: &'static str,
    shutdown_source: Option<&str>,
    settlement: Option<crate::platform::TreeSettlement>,
) -> Result<&'static str, String> {
    publish_terminal(
        occurrence,
        observed_state,
        shutdown_source,
        settlement,
        SystemTime::now(),
    )
}

fn publish_terminal(
    occurrence: &ManagedProcessOccurrence,
    observed_state: &'static str,
    shutdown_source: Option<&str>,
    settlement: Option<crate::platform::TreeSettlement>,
    observed_at: SystemTime,
) -> Result<&'static str, String> {
    let terminal_at_ms = observed_at
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis();
    let exit_status = settlement.map(|result| result.root.status());
    #[cfg(unix)]
    let exit_signal = exit_status.and_then(|status| {
        use std::os::unix::process::ExitStatusExt;
        status.signal()
    });
    #[cfg(not(unix))]
    let exit_signal = None;
    let shutdown_request = read_managed_process_shutdown_request(occurrence)?;
    let (observed_source, observed_reason) = shutdown_request
        .as_ref()
        .map(|request| (Some(request.source.as_str()), Some(request.reason.as_str())))
        .unwrap_or((shutdown_source, None));
    let state = managed_process_terminal_state(
        observed_state,
        occurrence.port.is_some(),
        shutdown_request.as_ref().map(|request| request.phase),
        exit_status.is_some_and(|status| status.success()),
        settlement.is_some_and(|result| result.root.forced()),
    );
    // The v2 backend decoder rejects additional keys. Keep the original root
    // classification and append the cleanup fact to its diagnostic reason.
    let cleanup_reason = settlement
        .filter(|result| result.descendants_forced)
        .map(|_| match observed_reason {
            Some(reason) => format!("{reason}; descendants_forced=true"),
            None => "descendants_forced=true".to_owned(),
        });
    write_managed_process_occurrence(
        occurrence,
        state,
        Some(terminal_at_ms),
        observed_source,
        cleanup_reason.as_deref().or(observed_reason),
        exit_status.and_then(|status| status.code()),
        exit_signal,
    )?;
    Ok(state)
}

fn managed_process_terminal_state(
    observed_state: &'static str,
    listener_published: bool,
    phase: Option<ShutdownPhase>,
    successful_exit: bool,
    forced_termination: bool,
) -> &'static str {
    if forced_termination {
        "forced_exit"
    } else if listener_published && phase == Some(ShutdownPhase::Settled) && successful_exit {
        "graceful_exit"
    } else if phase.is_some() {
        "shutdown_failed"
    } else {
        observed_state
    }
}

fn read_managed_process_shutdown_request(
    occurrence: &ManagedProcessOccurrence,
) -> Result<Option<ManagedProcessShutdownRequest>, String> {
    let Some(bytes) = read_optional(
        &occurrence.shutdown_request_path,
        &occurrence.id,
        "managed process shutdown request",
    )?
    else {
        return Ok(None);
    };
    let request: ManagedProcessShutdownRequest = serde_json::from_slice(&bytes).map_err(|err| {
        format!(
            "invalid managed process shutdown request {}: {err}",
            occurrence.shutdown_request_path.display()
        )
    })?;
    if request.schema_version != 1
        || request.process_occurrence_id != occurrence.id
        || request.requested_at_ms < occurrence.started_at_ms
        || request.reason.trim().is_empty()
        || !matches!(
            request.source.as_str(),
            "tauri-supervisor"
                | "managed-parent-watchdog"
                | "http-client"
                | "internal-restart"
                | "process-signal"
        )
    {
        return Err(format!(
            "managed process shutdown request does not match occurrence {}",
            occurrence.id
        ));
    }
    Ok(Some(request))
}

#[cfg(windows)]
pub(crate) fn current_process_instance_id() -> Result<String, String> {
    use windows_sys::Win32::{
        Foundation::{GetLastError, FILETIME},
        System::Threading::{GetCurrentProcess, GetProcessTimes},
    };

    let mut creation = FILETIME::default();
    let mut exit = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let succeeded = unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut creation,
            &mut exit,
            &mut kernel,
            &mut user,
        )
    };
    if succeeded == 0 {
        return Err(format!(
            "cannot establish Overlay process-instance identity (win32={})",
            unsafe { GetLastError() }
        ));
    }
    let filetime = ((creation.dwHighDateTime as u64) << 32) | creation.dwLowDateTime as u64;
    Ok(windows_process_instance_id(filetime))
}

#[cfg(any(windows, test))]
fn windows_process_instance_id(filetime_ticks: u64) -> String {
    const DOTNET_EPOCH_OFFSET_TICKS: u64 = 504_911_232_000_000_000;
    format!("win32:{}", filetime_ticks + DOTNET_EPOCH_OFFSET_TICKS)
}

#[cfg(target_os = "linux")]
pub(crate) fn current_process_instance_id() -> Result<String, String> {
    let stat = fs::read_to_string("/proc/self/stat").map_err(|err| {
        format!("cannot read Overlay process identity from /proc/self/stat: {err}")
    })?;
    linux_process_instance_id(&stat)
}

#[cfg(any(target_os = "linux", test))]
fn linux_process_instance_id(stat: &str) -> Result<String, String> {
    let fields = stat
        .rsplit_once(") ")
        .map(|(_, fields)| fields.split_whitespace().collect::<Vec<_>>())
        .ok_or_else(|| "Overlay /proc/self/stat process identity is malformed".to_string())?;
    let start_ticks = fields
        .get(19)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "Overlay /proc/self/stat is missing process start ticks".to_string())?;
    Ok(format!("linux:{start_ticks}"))
}

#[cfg(target_os = "macos")]
pub(crate) fn current_process_instance_id() -> Result<String, String> {
    let output = Command::new("ps")
        .args(["-o", "lstart=", "-p", &std::process::id().to_string()])
        .output()
        .map_err(|err| format!("cannot launch ps for Overlay process identity: {err}"))?;
    if !output.status.success() {
        return Err(format!(
            "ps failed while reading Overlay process identity with status {}",
            output.status
        ));
    }
    let started = String::from_utf8(output.stdout)
        .map_err(|err| format!("ps returned non-UTF-8 Overlay process identity: {err}"))?;
    posix_process_instance_id("darwin", &started)
}

#[cfg(any(target_os = "macos", test))]
fn posix_process_instance_id(platform: &str, started: &str) -> Result<String, String> {
    let started = started.trim();
    if started.is_empty() {
        return Err("ps returned an empty Overlay process identity".to_string());
    }
    Ok(format!("{platform}:{started}"))
}

pub(crate) fn managed_parent_arguments(pid: u32, process_instance_id: &str) -> [String; 4] {
    [
        "--parent-pid".to_string(),
        pid.to_string(),
        "--parent-process-instance-id".to_string(),
        process_instance_id.to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn predecessor_locator_links_only_its_managed_envelope() {
        let dir = tempfile::tempdir().unwrap();
        let make = || {
            prepare_managed_process_occurrence(dir.path(), 7878, Path::new("server"), dir.path())
        };
        let launch = make().unwrap();
        publish_managed_process_occurrence_locator(&launch).unwrap();
        let next = make().unwrap();
        assert_eq!(next.predecessor_id.as_ref(), Some(&launch.id));
        assert_eq!(next.predecessor_path.as_ref(), Some(&launch.path));
        let locator = launch.path.with_file_name("supervisor-current.json");
        for (id, path) in [
            ("", launch.path.as_path()),
            (&launch.id, Path::new("")),
            (&launch.id, Path::new("relative.json")),
            ("different", &launch.path),
            ("../escape", &launch.path),
        ] {
            fs::write(
                &locator,
                serde_json::to_vec(&serde_json::json!({
                    "schema_version":1,"process_occurrence_id":id,"envelope_path":path
                }))
                .unwrap(),
            )
            .unwrap();
            assert_eq!(make().err(), Some(format!("invalid supervisor process occurrence locator {}: expected a predecessor ID and its absolute managed envelope path", locator.display())));
        }
    }

    #[test]
    fn optional_observations_preserve_missing_unreadable_and_valid_shutdown() {
        let dir = tempfile::tempdir().unwrap();
        let make = || {
            prepare_managed_process_occurrence(dir.path(), 7878, Path::new("server"), dir.path())
        };
        let launch = make().unwrap();
        assert_eq!(launch.predecessor_id, None);
        let read_request = || read_managed_process_shutdown_request(&launch);
        assert!(matches!(read_request(), Ok(None)));
        let path = &launch.shutdown_request_path;
        fs::create_dir(path).unwrap();
        let Err(error) = read_request() else {
            panic!("expected observation error")
        };
        assert!(error.contains(&launch.id) && error.contains(&path.display().to_string()));
        fs::remove_dir(path).unwrap();
        fs::write(
            path,
            serde_json::to_vec(&serde_json::json!({
                "schema_version":1,"process_occurrence_id":launch.id,"source":"internal-restart",
                "requested_at_ms":launch.started_at_ms,"reason":"new version","phase":"settled"
            }))
            .unwrap(),
        )
        .unwrap();
        let request = read_request().unwrap().unwrap();
        assert_eq!(
            (request.source.as_str(), request.reason.as_str()),
            ("internal-restart", "new version")
        );
        assert!(matches!(request.phase, ShutdownPhase::Settled));
        let locator = dir
            .path()
            .join("process-occurrences")
            .join("supervisor-current.json");
        fs::create_dir(&locator).unwrap();
        let Err(error) = make() else {
            panic!("expected locator error")
        };
        assert!(
            error.contains("occurrence process_") && error.contains(&locator.display().to_string())
        );
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ProcessInstanceIDContract {
        schema_version: u32,
        windows: WindowsProcessInstanceIDVector,
        linux: LinuxProcessInstanceIDVector,
        macos: MacProcessInstanceIDVector,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct WindowsProcessInstanceIDVector {
        filetime_ticks: String,
        expected: String,
    }

    #[derive(Deserialize)]
    struct LinuxProcessInstanceIDVector {
        stat: String,
        expected: String,
    }

    #[derive(Deserialize)]
    struct MacProcessInstanceIDVector {
        lstart: String,
        expected: String,
    }

    #[test]
    fn process_instance_id_formats_match_the_shared_runtime_contract() {
        let contract: ProcessInstanceIDContract = serde_json::from_str(include_str!(
            "../../../opencorvus/test/fixture/process-instance-id-contract.json"
        ))
        .expect("shared process-instance identity contract must parse");

        assert_eq!(contract.schema_version, 1);
        assert_eq!(
            windows_process_instance_id(
                contract
                    .windows
                    .filetime_ticks
                    .parse()
                    .expect("Windows FILETIME vector must be an integer")
            ),
            contract.windows.expected
        );
        assert_eq!(
            linux_process_instance_id(&contract.linux.stat)
                .expect("Linux stat vector must contain start ticks"),
            contract.linux.expected
        );
        assert_eq!(
            posix_process_instance_id("darwin", &contract.macos.lstart)
                .expect("macOS lstart vector must be present"),
            contract.macos.expected
        );
    }

    #[test]
    fn managed_backend_receives_the_exact_overlay_process_occurrence() {
        let process_instance_id = current_process_instance_id()
            .expect("current Overlay process must have an exact identity");
        #[cfg(windows)]
        assert!(process_instance_id.starts_with("win32:"));
        #[cfg(target_os = "linux")]
        assert!(process_instance_id.starts_with("linux:"));
        #[cfg(target_os = "macos")]
        assert!(process_instance_id.starts_with("darwin:"));
        assert_eq!(
            managed_parent_arguments(4242, &process_instance_id),
            [
                "--parent-pid".to_string(),
                "4242".to_string(),
                "--parent-process-instance-id".to_string(),
                process_instance_id,
            ]
        );
    }

    #[test]
    fn managed_process_terminal_state_preserves_observed_physical_exit() {
        for (phase, success) in [
            (ShutdownPhase::Admitted, true),
            (ShutdownPhase::Failed, false),
            (ShutdownPhase::Settled, false),
        ] {
            assert_eq!(
                managed_process_terminal_state("early_exit", true, Some(phase), success, false),
                "shutdown_failed"
            );
        }
        assert_eq!(
            managed_process_terminal_state(
                "early_exit",
                true,
                Some(ShutdownPhase::Settled),
                true,
                false
            ),
            "graceful_exit"
        );
        assert_eq!(
            managed_process_terminal_state(
                "early_exit",
                true,
                Some(ShutdownPhase::Admitted),
                false,
                true
            ),
            "forced_exit"
        );
        assert_eq!(
            managed_process_terminal_state("early_exit", true, None, false, false),
            "early_exit"
        );
    }
}
