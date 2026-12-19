#[cfg(unix)]
use crate::platform::kill;
#[cfg(windows)]
use crate::platform::{job_object, CREATE_NO_WINDOW};
use crate::{
    contracts::{
        ManagedServerOutcome, NativeLocale, OverlayServerInfo, StartupProgress,
        DEFAULT_SERVER_PORT, LOCAL_SERVER_HOST,
    },
    occurrence::{
        current_process_instance_id, managed_parent_arguments, prepare_managed_process_occurrence,
        publish_managed_process_occurrence_locator, terminalize_managed_process_occurrence,
        write_managed_process_occurrence, ManagedProcessOccurrence,
    },
    paths::{overlay_runtime_paths, OverlayRuntimePaths},
    payload::{
        embedded_payload_total_bytes, ensure_embedded_server_path, EmbeddedPayloadLease,
        ResolvedEmbeddedServer,
    },
    process_http::{
        probe_server_health, request_server_shutdown, server_shutdown_authorization, ServerHealth,
        SERVER_HEALTH_ATTEMPT_TIMEOUT,
    },
};
#[cfg(windows)]
use std::os::windows::{io::AsRawHandle, process::CommandExt};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    net::{TcpListener, ToSocketAddrs},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Runtime};

pub(crate) const SERVER_HEALTH_READINESS_TIMEOUT: Duration = Duration::from_secs(30);
const SERVER_HEALTH_RETRY_INTERVAL: Duration = Duration::from_millis(100);
const SIDECAR_STARTUP_FAILURE_TAIL_BYTES: u64 = 16 * 1024;

#[derive(Default)]
struct ServerState {
    child: Option<Child>,
    port: Option<u16>,
    sidecar_log_path: Option<PathBuf>,
    payload_lease: Option<EmbeddedPayloadLease>,
    process_occurrence: Option<ManagedProcessOccurrence>,
    /// Windows: Job Object that auto-kills all job members on drop.
    #[cfg(windows)]
    job: Option<job_object::JobObject>,
    /// Unix: process group ID of the server (== child PID after process_group(0)).
    #[cfg(unix)]
    pgid: Option<u32>,
}

pub(crate) struct Server {
    state: Mutex<ServerState>,
    pub(crate) operation: Mutex<()>,
    pub(crate) worker: StartupWorker,
}

impl Default for Server {
    fn default() -> Self {
        Self {
            state: Mutex::new(ServerState::default()),
            operation: Mutex::new(()),
            worker: StartupWorker::default(),
        }
    }
}

#[derive(Default)]
pub(crate) struct StartupWorker(Mutex<Option<ManagedServerOutcome>>);

impl StartupWorker {
    pub(crate) fn execute<T>(
        &self,
        operation: impl FnOnce(&mut Option<ManagedServerOutcome>) -> T,
    ) -> T {
        let mut receipt = self.0.lock().unwrap();
        operation(&mut receipt)
    }

    pub(crate) fn confirmed(&self) -> Result<ManagedServerOutcome, String> {
        self.0
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "managed startup has not completed".into())
    }
}

pub(crate) fn with_prepared_server<C: ?Sized, P, T>(
    server: &Server,
    context: &mut C,
    prepare: impl FnOnce(&mut C) -> Result<P, String>,
    publish: impl FnOnce(&mut C, P) -> Result<T, String>,
) -> Result<T, String> {
    let prepared = prepare(context)?;
    let _operation = server.operation.lock().unwrap();
    publish(context, prepared)
}

fn server_info_with_pid_and_log(
    port: u16,
    pid: u32,
    sidecar_log_path: Option<PathBuf>,
) -> OverlayServerInfo {
    OverlayServerInfo {
        port,
        url: format!("http://{LOCAL_SERVER_HOST}:{port}"),
        pid: Some(pid),
        sidecar_log_path: sidecar_log_path.map(|path| path.to_string_lossy().to_string()),
    }
}

fn next_server_port() -> Result<u16, String> {
    if let Ok(listener) = TcpListener::bind((LOCAL_SERVER_HOST, DEFAULT_SERVER_PORT)) {
        return listener
            .local_addr()
            .map(|addr| addr.port())
            .map_err(|err| err.to_string());
    }

    for port in (DEFAULT_SERVER_PORT + 1)..=(DEFAULT_SERVER_PORT + 32) {
        if let Ok(listener) = TcpListener::bind((LOCAL_SERVER_HOST, port)) {
            return listener
                .local_addr()
                .map(|addr| addr.port())
                .map_err(|err| err.to_string());
        }
    }

    TcpListener::bind((LOCAL_SERVER_HOST, 0))
        .map_err(|err| err.to_string())?
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|err| err.to_string())
}

pub(crate) fn stop_server_state(server: &Server) -> Result<(), String> {
    let mut lock = server.state.lock().unwrap();
    let process_occurrence = lock.process_occurrence.clone();
    let mut observed_exit_status = None;

    let exited_gracefully = if let (Some(port), Some(child)) = (lock.port, lock.child.as_mut()) {
        match request_server_shutdown(
            port,
            process_occurrence
                .as_ref()
                .map(|occurrence| occurrence.id.as_str()),
        ) {
            Ok(()) => match wait_for_child_exit(child, Duration::from_secs(5)) {
                Ok(status) => {
                    observed_exit_status = status;
                    observed_exit_status.is_some()
                }
                Err(err) => return Err(format!("failed while observing graceful shutdown: {err}")),
            },
            Err(err) => {
                eprintln!("overlay: graceful shutdown request failed: {err}");
                if let Some(path) = lock.sidecar_log_path.as_ref() {
                    if let Err(write_err) =
                        fs::OpenOptions::new()
                            .append(true)
                            .open(path)
                            .and_then(|mut log| {
                                writeln!(log, "\noverlay: graceful shutdown request failed: {err}")
                            })
                    {
                        eprintln!("overlay: cannot record shutdown diagnostic: {write_err}");
                    }
                }
                false
            }
        }
    } else {
        false
    };

    let process_was_already_terminal = if exited_gracefully {
        false
    } else if let Some(child) = lock.child.as_mut() {
        match child.try_wait() {
            Ok(Some(status)) => {
                observed_exit_status = Some(status);
                true
            }
            Ok(None) => false,
            Err(err) => {
                return Err(format!(
                    "failed to observe server process before termination: {err}"
                ))
            }
        }
    } else {
        true
    };
    let forced_termination = !exited_gracefully && !process_was_already_terminal;

    // Windows: drop the Job Object handle 鈫?KILL_ON_JOB_CLOSE terminates every
    // process in the job (direct child + all grandchildren).
    #[cfg(windows)]
    {
        if forced_termination {
            lock.job = None;
        }
    }

    // Unix: SIGKILL the entire process group — reaches direct child and all
    // grandchildren that inherited the group (PTY shells, JSON-RPC helpers, etc.).
    #[cfg(unix)]
    if let Some(pgid) = lock.pgid.take() {
        if forced_termination && pgid > 1 {
            // SAFETY: kill(2) is always safe to call; SIGKILL = 9.
            unsafe {
                kill(-(pgid as i32), 9);
            }
        }
    }

    // Reap the direct child (may already be dead from the above).
    if let Some(child) = lock.child.as_mut() {
        if forced_termination {
            let _ = child.kill(); // Ignore error — process may already be gone.
        }
        if observed_exit_status.is_none() {
            observed_exit_status = Some(
                child
                    .wait()
                    .map_err(|err| format!("failed to wait on server process: {err}"))?,
            );
        }
    }

    if let Some(occurrence) = process_occurrence.as_ref() {
        terminalize_managed_process_occurrence(
            occurrence,
            "early_exit",
            forced_termination.then_some("tauri-supervisor"),
            forced_termination,
            observed_exit_status.as_ref(),
        )?;
    }

    *lock = ServerState::default();
    Ok(())
}

pub(crate) fn stop_server<R: Runtime>(app: &AppHandle<R>) {
    let server = app.state::<Server>();
    let _operation = server.operation.lock().unwrap();
    if let Err(err) = stop_server_state(&server) {
        eprintln!("overlay: failed to preserve managed process terminal evidence: {err}");
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ProcessDiagnostic {
    message: String,
    sidecar_log_path: Option<PathBuf>,
}

pub(crate) enum ManagedBackendProcessObservation {
    Running(OverlayServerInfo),
    Inactive,
    Terminal(ProcessDiagnostic),
    Unknown(ProcessDiagnostic),
}

fn sidecar_startup_failure_tail(path: &Path) -> Result<Option<String>, String> {
    let mut file = fs::File::open(path).map_err(|err| {
        format!(
            "cannot open managed backend startup log {}: {err}",
            path.to_string_lossy()
        )
    })?;
    let length = file
        .metadata()
        .map_err(|err| {
            format!(
                "cannot inspect managed backend startup log {}: {err}",
                path.to_string_lossy()
            )
        })?
        .len();
    if length > SIDECAR_STARTUP_FAILURE_TAIL_BYTES {
        file.seek(SeekFrom::Start(length - SIDECAR_STARTUP_FAILURE_TAIL_BYTES))
            .map_err(|err| {
                format!(
                    "cannot seek managed backend startup log {}: {err}",
                    path.to_string_lossy()
                )
            })?;
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|err| {
        format!(
            "cannot read managed backend startup log {}: {err}",
            path.to_string_lossy()
        )
    })?;
    let output = String::from_utf8_lossy(&bytes).trim().to_string();
    Ok((!output.is_empty()).then_some(output))
}

fn managed_backend_terminal_failure(
    reason: String,
    sidecar_log_path: Option<PathBuf>,
) -> ProcessDiagnostic {
    let mut message = reason;
    if let Some(path) = sidecar_log_path.as_deref() {
        if let Ok(Some(output)) = sidecar_startup_failure_tail(path) {
            message.push_str("\nmanaged backend captured output:\n");
            message.push_str(&output);
        }
    }
    ProcessDiagnostic {
        message,
        sidecar_log_path,
    }
}

pub(crate) fn observe_server_process(server: &Server) -> ManagedBackendProcessObservation {
    observe_server_process_with(server, Child::try_wait)
}

fn observe_server_process_with(
    server: &Server,
    try_wait: impl FnOnce(&mut Child) -> std::io::Result<Option<std::process::ExitStatus>>,
) -> ManagedBackendProcessObservation {
    let mut lock = server.state.lock().unwrap();
    let sidecar_log_path = lock.sidecar_log_path.clone();
    let port = lock.port;
    let Some(child) = lock.child.as_mut() else {
        return ManagedBackendProcessObservation::Inactive;
    };
    let Some(port) = port else {
        return ManagedBackendProcessObservation::Unknown(ProcessDiagnostic {
            message: format!("managed backend {} has no recorded port", child.id()),
            sidecar_log_path,
        });
    };
    match try_wait(child) {
        Ok(None) => ManagedBackendProcessObservation::Running(server_info_with_pid_and_log(
            port,
            child.id(),
            sidecar_log_path,
        )),
        Err(err) => ManagedBackendProcessObservation::Unknown(ProcessDiagnostic {
            message: format!(
                "managed backend process {} observation failed: {err}",
                child.id()
            ),
            sidecar_log_path,
        }),
        Ok(Some(status)) => {
            let mut reason = format!("managed backend exited before becoming healthy: {status}");
            if let Some(occurrence) = lock.process_occurrence.as_ref() {
                if let Err(err) = terminalize_managed_process_occurrence(
                    occurrence,
                    "early_exit",
                    Some("health-observer"),
                    false,
                    Some(&status),
                ) {
                    reason.push_str(&format!("; supervisor evidence persistence failed: {err}"));
                }
            }
            *lock = ServerState::default();
            ManagedBackendProcessObservation::Terminal(managed_backend_terminal_failure(
                reason,
                sidecar_log_path,
            ))
        }
    }
}

impl ProcessDiagnostic {
    fn diagnostic(self) -> String {
        match self.sidecar_log_path {
            Some(path) => format!("{}\nsidecar log: {}", self.message, path.display()),
            None => self.message,
        }
    }
}

impl ManagedBackendProcessObservation {
    pub(crate) fn current_server_info(self) -> Result<Option<OverlayServerInfo>, String> {
        match self {
            Self::Running(info) => Ok(Some(info)),
            Self::Inactive | Self::Terminal(_) => Ok(None),
            Self::Unknown(failure) => Err(failure.diagnostic()),
        }
    }
}

pub(crate) fn wait_for_server_health(
    server: &Server,
    expected: OverlayServerInfo,
    timeout: Duration,
) -> Result<OverlayServerInfo, String> {
    let started = Instant::now();
    let authorization = server_shutdown_authorization();
    let failure = |message: String| {
        ProcessDiagnostic {
            message,
            sidecar_log_path: expected.sidecar_log_path.as_ref().map(PathBuf::from),
        }
        .diagnostic()
    };
    let address = (LOCAL_SERVER_HOST, expected.port)
        .to_socket_addrs()
        .map_err(|err| {
            failure(format!(
                "failed to resolve managed backend health address: {err}"
            ))
        })?
        .next()
        .ok_or_else(|| failure("managed backend health address did not resolve".to_string()))?;
    // A concurrent restart may reuse the port. Only the same launch can satisfy this wait.
    let verify_owner = || match observe_server_process(server) {
        ManagedBackendProcessObservation::Running(info)
            if info.pid == expected.pid
                && info.port == expected.port
                && info.sidecar_log_path == expected.sidecar_log_path =>
        {
            Ok(())
        }
        ManagedBackendProcessObservation::Running(_) => Err(failure(
            "managed backend was replaced during health readiness".to_string(),
        )),
        ManagedBackendProcessObservation::Terminal(error)
        | ManagedBackendProcessObservation::Unknown(error) => Err(error.diagnostic()),
        ManagedBackendProcessObservation::Inactive => Err(failure(
            "managed backend process is inactive after spawn".to_string(),
        )),
    };
    loop {
        verify_owner()?;
        let last_observation = match probe_server_health(
            address,
            SERVER_HEALTH_ATTEMPT_TIMEOUT,
            authorization.as_deref(),
        ) {
            Ok(ServerHealth::Healthy) => {
                verify_owner()?;
                return Ok(expected);
            }
            Ok(ServerHealth::Unhealthy(detail)) | Err(detail) => detail,
        };
        let elapsed = started.elapsed();
        if elapsed >= timeout {
            return Err(failure(format!(
                "managed backend did not become healthy within {} seconds: {last_observation}",
                timeout.as_secs()
            )));
        }
        thread::sleep(SERVER_HEALTH_RETRY_INTERVAL.min(timeout - elapsed));
    }
}

fn wait_for_child_exit(
    child: &mut Child,
    timeout: Duration,
) -> Result<Option<std::process::ExitStatus>, String> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(Some(status)),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    return Ok(None);
                }
                thread::sleep(Duration::from_millis(100));
            }
            Err(err) => return Err(err.to_string()),
        }
    }
}

fn ensure_sidecar_cwd_dir(sidecar_cwd: &Path) -> Result<(), String> {
    fs::create_dir_all(sidecar_cwd).map_err(|err| {
        format!(
            "failed to create sidecar cwd {}: {err}",
            sidecar_cwd.to_string_lossy()
        )
    })
}
/// Build (stdout, stderr) targets for the managed sidecar. Both streams use a
/// single per-launch file so startup failures remain observable in event order.
fn sidecar_stdio_targets(path: &Path) -> Result<(Stdio, Stdio), String> {
    let log_dir = path.parent().ok_or("sidecar log path has no parent")?;
    fs::create_dir_all(log_dir).map_err(|err| {
        format!(
            "cannot create sidecar log directory {}: {err}",
            log_dir.to_string_lossy()
        )
    })?;
    let file = fs::OpenOptions::new()
        .create_new(true)
        .append(true)
        .open(path)
        .map_err(|err| format!("cannot open sidecar log {}: {err}", path.to_string_lossy()))?;
    let dup = file.try_clone().map_err(|err| {
        format!(
            "cannot clone sidecar log handle {}: {err}",
            path.to_string_lossy()
        )
    })?;
    Ok((Stdio::from(file), Stdio::from(dup)))
}

pub(crate) struct PreparedServer {
    runtime_paths: OverlayRuntimePaths,
    resolved_server: ResolvedEmbeddedServer,
}

pub(crate) fn prepare_server<R: Runtime>(
    app: &AppHandle<R>,
    locale: NativeLocale,
    report_progress: &mut dyn FnMut(StartupProgress),
) -> Result<PreparedServer, String> {
    let runtime_paths = overlay_runtime_paths(app)?;
    let resolved_server = ensure_embedded_server_path(&runtime_paths, locale, report_progress)?;
    Ok(PreparedServer {
        runtime_paths,
        resolved_server,
    })
}

pub(crate) fn start_prepared_server<R: Runtime>(
    app: &AppHandle<R>,
    prepared: PreparedServer,
    locale: NativeLocale,
    report_progress: &mut dyn FnMut(StartupProgress),
) -> Result<OverlayServerInfo, String> {
    let PreparedServer {
        runtime_paths,
        resolved_server,
    } = prepared;
    let path = resolved_server.executable;
    let total_bytes = embedded_payload_total_bytes();
    report_progress(StartupProgress::starting(total_bytes, locale));
    let port = next_server_port()?;

    // W2-V35: ensure the spawned sidecar inherits a writable, predictable
    // cwd. Without this, macOS .app launched from Finder/Dock spawns the
    // sidecar with `cwd="/"`. Anything inside the sidecar that reads
    // `process.cwd()` (or did so before W2-V31 / W2-V32 removed the
    // server-side fallbacks) would then attempt to write at `/` and
    // permission-deny across every project route.
    let sidecar_cwd = runtime_paths.data_dir;
    ensure_sidecar_cwd_dir(&sidecar_cwd).map_err(|err| {
        format!(
            "{err}\nserver binary: {}\nserver cwd: {}\nserver port: {port}",
            path.to_string_lossy(),
            sidecar_cwd.to_string_lossy(),
        )
    })?;
    let parent_pid = std::process::id();
    let parent_process_instance_id = current_process_instance_id()?;
    let mut process_occurrence =
        prepare_managed_process_occurrence(&sidecar_cwd, port, &path, &runtime_paths.log_dir)?;
    // Capture failures before the backend initializes its own logging, including
    // on Windows where the packaged supervisor has no console.
    let sidecar_log_path = process_occurrence.sidecar_log_path.clone();
    let (stdout_target, stderr_target) = sidecar_stdio_targets(&sidecar_log_path)?;
    write_managed_process_occurrence(
        &process_occurrence,
        "launching",
        None,
        None,
        None,
        None,
        None,
    )?;
    let mut cmd = Command::new(&path);
    cmd.current_dir(&sidecar_cwd)
        .arg("serve")
        .arg("--hostname")
        .arg(LOCAL_SERVER_HOST)
        .arg("--port")
        .arg(port.to_string())
        .args(managed_parent_arguments(
            parent_pid,
            &parent_process_instance_id,
        ))
        .env("OPENCORVUS_VERSION", env!("CARGO_PKG_VERSION"))
        .env("OPENCORVUS_CHANNEL", "latest")
        .env("OPENCORVUS_CLIENT", "app")
        .env("OPENCORVUS_PROCESS_OCCURRENCE_ID", &process_occurrence.id)
        .env(
            "OPENCORVUS_PROCESS_OCCURRENCE_PATH",
            &process_occurrence.path,
        )
        .env(
            "OPENCORVUS_PROCESS_SHUTDOWN_REQUEST_PATH",
            &process_occurrence.shutdown_request_path,
        )
        // Overlay-launched opencorvus must always write trace files under the
        // active project's `<Instance.directory>/.opencorvus/trace/`. Inheriting
        // a stray `OPENCORVUS_AGENT_TRACE_DIR` from the launching shell (or
        // a prior benchmark run that exported it globally) would silently
        // route trace into a stale temp path instead of the project directory,
        // and the overlay's debug surfaces would never see it. Strip it before
        // spawn so the env override only applies where it's set on purpose.
        .env_remove("OPENCORVUS_AGENT_TRACE_DIR")
        .stdin(Stdio::null())
        .stdout(stdout_target)
        .stderr(stderr_target);
    cmd.env("OPENCORVUS_HOME", &runtime_paths.root);
    if let Some(predecessor_path) = process_occurrence.predecessor_path.as_ref() {
        cmd.env(
            "OPENCORVUS_PREDECESSOR_PROCESS_OCCURRENCE_PATH",
            predecessor_path,
        );
    } else {
        cmd.env_remove("OPENCORVUS_PREDECESSOR_PROCESS_OCCURRENCE_PATH");
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    // Unix: move child into its own process group so kill(-pgid) reaches all
    // grandchildren (PTY shells, JSON-RPC helpers, etc.).
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let spawned_child = cmd.spawn().map_err(|err| {
        let evidence_error = terminalize_managed_process_occurrence(
            &process_occurrence,
            "spawn_failed",
            Some("spawn"),
            false,
            None,
        )
        .err()
        .map(|failure| format!("\nsupervisor evidence persistence failed: {failure}"))
        .unwrap_or_default();
        let log = sidecar_log_path.to_string_lossy();
        format!(
            "failed to spawn bundled opencorvus server: {err}\nserver binary: {}\nserver cwd: {}\nserver port: {port}\nsidecar log: {log}{evidence_error}",
            path.to_string_lossy(),
            sidecar_cwd.to_string_lossy(),
        )
    })?;
    let mut child = spawned_child;

    // Windows: assign the child to a kill-on-close Job Object so the entire
    // process tree is terminated automatically when the overlay exits.
    #[cfg(windows)]
    let job = {
        let raw = child.as_raw_handle() as job_object::HANDLE;
        match job_object::create_and_assign(raw) {
            Ok(job) => job,
            Err(job_error) => {
                let kill_result = match child.kill() {
                    Ok(()) => "child termination requested".to_string(),
                    Err(err) => format!("child termination failed: {err}"),
                };
                let wait_result = match child.wait() {
                    Ok(status) => format!("child reaped with status {status}"),
                    Err(err) => format!("child reap failed: {err}"),
                };
                terminalize_managed_process_occurrence(
                    &process_occurrence,
                    "ownership_failed",
                    Some("ownership"),
                    true,
                    None,
                )?;
                return Err(format!(
                    "failed to establish Windows sidecar process-tree ownership: {job_error}\n{kill_result}\n{wait_result}\nsidecar log: {}",
                    sidecar_log_path.to_string_lossy()
                ));
            }
        }
    };

    // Unix: PGID == child PID because we used process_group(0).
    #[cfg(unix)]
    let pgid = child.id();

    let pid = child.id();
    process_occurrence.pid = Some(pid);
    if let Err(err) = write_managed_process_occurrence(
        &process_occurrence,
        "running",
        None,
        None,
        None,
        None,
        None,
    )
    .and_then(|_| publish_managed_process_occurrence_locator(&process_occurrence))
    {
        let _ = child.kill();
        let _ = child.wait();
        let evidence_error = terminalize_managed_process_occurrence(
            &process_occurrence,
            "occurrence_publish_failed",
            Some("supervisor-publish"),
            true,
            None,
        )
        .err()
        .map(|failure| format!("; supervisor terminal evidence persistence failed: {failure}"))
        .unwrap_or_default();
        return Err(format!("{err}{evidence_error}"));
    }
    let info = server_info_with_pid_and_log(port, pid, Some(sidecar_log_path.clone()));
    let state = app.state::<Server>();
    let mut lock = state.state.lock().unwrap();
    lock.child = Some(child);
    lock.port = Some(port);
    lock.sidecar_log_path = Some(sidecar_log_path);
    lock.process_occurrence = Some(process_occurrence);
    lock.payload_lease = Some(resolved_server.lease);
    #[cfg(windows)]
    {
        lock.job = Some(job);
    }
    #[cfg(unix)]
    {
        lock.pgid = Some(pgid);
    }
    Ok(info)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::{
        paths::tests::unique_sidecar_test_dir,
        payload::acquire_embedded_payload_lease,
        process_http::tests::{http_response, respond_once},
    };
    use std::sync::Arc;

    #[test]
    fn startup_worker_executes_each_concurrent_request_in_order() {
        let worker = Arc::new(StartupWorker::default());
        let observations = Arc::new(Mutex::new(Vec::new()));
        let (first_entered_tx, first_entered_rx) = std::sync::mpsc::channel();
        let (release_first_tx, release_first_rx) = std::sync::mpsc::channel();

        let first_worker = Arc::clone(&worker);
        let first_observations = Arc::clone(&observations);
        let first = thread::spawn(move || {
            first_worker.execute(|_| {
                first_observations.lock().unwrap().push("first-started");
                first_entered_tx.send(()).unwrap();
                release_first_rx.recv().unwrap();
                first_observations.lock().unwrap().push("first-finished");
            });
        });
        first_entered_rx.recv().unwrap();

        let second_worker = Arc::clone(&worker);
        let second_observations = Arc::clone(&observations);
        let second = thread::spawn(move || {
            second_worker.execute(|_| {
                second_observations.lock().unwrap().push("second-finished");
            });
        });

        release_first_tx.send(()).unwrap();
        first.join().unwrap();
        second.join().unwrap();

        assert_eq!(
            observations.lock().unwrap().as_slice(),
            ["first-started", "first-finished", "second-finished"]
        );
    }

    #[test]
    fn cold_payload_preparation_releases_native_server_operation_scope() {
        let server = Arc::new(Server::default());
        let (preparation_entered_tx, preparation_entered_rx) = std::sync::mpsc::channel();
        let (release_preparation_tx, release_preparation_rx) = std::sync::mpsc::channel();

        let startup_server = Arc::clone(&server);
        let startup = thread::spawn(move || {
            let mut context = ();
            with_prepared_server(
                &startup_server,
                &mut context,
                |_| {
                    preparation_entered_tx.send(()).unwrap();
                    release_preparation_rx.recv().unwrap();
                    Ok::<_, String>("prepared-payload")
                },
                |_, prepared| Ok::<_, String>(prepared),
            )
        });
        preparation_entered_rx.recv().unwrap();

        let native_operation = {
            let _operation = server.operation.lock().unwrap();
            "native-operation-completed"
        };
        release_preparation_tx.send(()).unwrap();

        assert_eq!(native_operation, "native-operation-completed");
        assert_eq!(startup.join().unwrap().unwrap(), "prepared-payload");
    }

    #[test]
    fn ensure_sidecar_cwd_dir_rejects_file_path() {
        let root = unique_sidecar_test_dir("oc-sidecar-cwd-file");
        std::fs::create_dir_all(&root).expect("test root should be created");
        let file = root.join("data");
        std::fs::write(&file, b"not a directory").expect("test file should be written");

        let error =
            ensure_sidecar_cwd_dir(&file).expect_err("file path must not be accepted as cwd");

        assert!(
            error.contains("failed to create sidecar cwd"),
            "unexpected error: {error}"
        );
        assert!(
            error.contains(&file.to_string_lossy().to_string()),
            "error should include target path: {error}"
        );
        std::fs::remove_dir_all(&root).expect("test root should be removed");
    }

    #[test]
    fn sidecar_stdio_targets_reject_file_log_directory() {
        let root = unique_sidecar_test_dir("oc-sidecar-log-file");
        std::fs::create_dir_all(&root).expect("test root should be created");
        let file = root.join("log");
        std::fs::write(&file, b"not a directory").expect("test file should be written");

        let error = sidecar_stdio_targets(&file.join("sidecar-test.log"))
            .expect_err("a file path must not be accepted as the sidecar log directory");

        assert!(
            error.contains("cannot create sidecar log directory"),
            "unexpected error: {error}"
        );
        assert!(
            error.contains(&file.to_string_lossy().to_string()),
            "error should include target path: {error}"
        );
        std::fs::remove_dir_all(&root).expect("test root should be removed");
    }

    #[test]
    fn server_info_preserves_sidecar_log_path() {
        let path = PathBuf::from("C:/opencorvus/log/sidecar-test.log");
        let info = server_info_with_pid_and_log(7878, 123, Some(path.clone()));

        assert_eq!(info.port, 7878);
        assert_eq!(info.pid, Some(123));
        assert_eq!(
            info.sidecar_log_path,
            Some(path.to_string_lossy().to_string())
        );
    }

    #[test]
    fn managed_backend_terminal_failure_preserves_complete_startup_evidence() {
        let root = unique_sidecar_test_dir("oc-sidecar-terminal-evidence");
        std::fs::create_dir_all(&root).expect("test root should be created");
        let log_path = root.join("sidecar.log");
        let captured_output = "backend startup failed after database initialization\n";
        std::fs::write(&log_path, captured_output)
            .expect("captured startup output should be written");

        let failure = managed_backend_terminal_failure(
            "managed backend exited before becoming healthy: exit code: 1".to_string(),
            Some(log_path.clone()),
        );

        assert_eq!(failure.sidecar_log_path, Some(log_path));
        assert_eq!(
            failure.message,
            format!(
                "managed backend exited before becoming healthy: exit code: 1\nmanaged backend captured output:\n{}",
                captured_output.trim()
            )
        );
        std::fs::remove_dir_all(&root).expect("test root should be removed");
    }

    #[test]
    fn logs_and_predecessors_are_bound_to_each_managed_launch() {
        let root = tempfile::tempdir().unwrap();
        let prepare = || {
            prepare_managed_process_occurrence(root.path(), 7878, Path::new("server"), root.path())
                .unwrap()
        };
        let first = prepare();
        let first_log = sidecar_stdio_targets(&first.sidecar_log_path).unwrap();
        publish_managed_process_occurrence_locator(&first).unwrap();
        let second = prepare();
        let second_log = sidecar_stdio_targets(&second.sidecar_log_path).unwrap();
        assert_eq!(second.predecessor_id.as_ref(), Some(&first.id));
        for launch in [&first, &second] {
            assert_eq!(
                launch.sidecar_log_path,
                root.path().join(format!("sidecar-{}.log", launch.id))
            );
        }
        drop((first_log, second_log));
    }

    pub(crate) fn with_live_child(
        port: u16,
        check: impl FnOnce(&Server, OverlayServerInfo, &ManagedProcessOccurrence),
    ) {
        let root = tempfile::tempdir().unwrap();
        let mut occurrence =
            prepare_managed_process_occurrence(root.path(), port, Path::new("sort"), root.path())
                .unwrap();
        let (stdout, stderr) = sidecar_stdio_targets(&occurrence.sidecar_log_path).unwrap();
        // sort waits for end of input, giving the test a real owned process without a timer.
        let mut command = Command::new("sort");
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        let child = command
            .stdin(Stdio::piped())
            .stdout(stdout)
            .stderr(stderr)
            .spawn()
            .unwrap();
        let pid = child.id();
        occurrence.pid = Some(pid);
        write_managed_process_occurrence(&occurrence, "running", None, None, None, None, None)
            .unwrap();
        let server = Server::default();
        let log = occurrence.sidecar_log_path.clone();
        *server.state.lock().unwrap() = ServerState {
            #[cfg(windows)]
            job: Some(
                job_object::create_and_assign(child.as_raw_handle() as job_object::HANDLE).unwrap(),
            ),
            #[cfg(unix)]
            pgid: Some(pid),
            child: Some(child),
            port: Some(port),
            sidecar_log_path: Some(log.clone()),
            payload_lease: Some(
                acquire_embedded_payload_lease(root.path(), "sidecar-test").unwrap(),
            ),
            process_occurrence: Some(occurrence.clone()),
        };
        check(
            &server,
            server_info_with_pid_and_log(port, pid, Some(log)),
            &occurrence,
        );
        let mut state = server.state.lock().unwrap();
        state.child.as_mut().unwrap().wait().unwrap();
    }

    #[test]
    fn unknown_observation_retains_the_live_owner_and_running_evidence() {
        with_live_child(7878, |server, info, occurrence| {
            let observation =
                observe_server_process_with(server, |_| Err(std::io::Error::other("probe failed")));
            assert_eq!(
                observation.current_server_info().unwrap_err(),
                format!(
                    "managed backend process {} observation failed: probe failed\nsidecar log: {}",
                    info.pid.unwrap(),
                    occurrence.sidecar_log_path.display()
                )
            );
            let current = observe_server_process(server)
                .current_server_info()
                .unwrap()
                .unwrap();
            assert_eq!(
                (current.pid, current.port, current.sidecar_log_path),
                (info.pid, info.port, info.sidecar_log_path)
            );
            let state = server.state.lock().unwrap();
            assert_eq!(state.process_occurrence.as_ref().unwrap().id, occurrence.id);
            assert!(state.payload_lease.is_some());
            #[cfg(windows)]
            assert!(state.job.is_some());
            #[cfg(unix)]
            assert_eq!(state.pgid, info.pid);
            let evidence: serde_json::Value =
                serde_json::from_slice(&fs::read(&occurrence.path).unwrap()).unwrap();
            assert_eq!(evidence["state"], "running");
            assert_eq!(evidence["process_occurrence_id"], occurrence.id);
        });
    }

    #[test]
    fn same_port_replacement_reports_the_superseded_launch() {
        with_live_child(7878, |server, mut expected, _| {
            expected.sidecar_log_path = Some("sidecar-previous.log".into());
            assert_eq!(
                wait_for_server_health(server, expected, Duration::ZERO).unwrap_err(),
                "managed backend was replaced during health readiness\nsidecar log: sidecar-previous.log"
            );
        });
    }

    #[test]
    fn readiness_timeout_preserves_database_details_and_the_launch_log() {
        let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
        with_live_child(
            listener.local_addr().unwrap().port(),
            |server, info, occurrence| {
                let worker = respond_once(
                    listener,
                    http_response(
                        "200 OK",
                        r#"{"healthy":false,"databaseUnavailable":{"code":"SQLITE_IOERR_VNODE","message":"disk I/O error"}}"#,
                    ),
                );
                let error = wait_for_server_health(server, info, Duration::ZERO).unwrap_err();
                worker.join().unwrap();
                assert_eq!(error, format!(
                "managed backend did not become healthy within 0 seconds: database unavailable: SQLITE_IOERR_VNODE: disk I/O error\nsidecar log: {}",
                occurrence.sidecar_log_path.display()
            ));
            },
        );
    }

    #[test]
    fn managed_backend_process_observation_returns_terminal_exit_evidence() {
        let root = unique_sidecar_test_dir("oc-sidecar-terminal-observation");
        std::fs::create_dir_all(&root).expect("test root should be created");
        let log_path = root.join("sidecar.log");
        std::fs::write(&log_path, "backend startup failure detail\n")
            .expect("captured startup output should be written");
        let mut child =
            Command::new(std::env::current_exe().expect("test executable should resolve"))
                .arg("--help")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("terminal observation child should start");
        let status = child
            .wait()
            .expect("terminal observation child should exit");
        assert!(status.success());

        let server = Server::default();
        {
            let mut state = server.state.lock().expect("server state should lock");
            state.child = Some(child);
            state.port = Some(7879);
            state.sidecar_log_path = Some(log_path.clone());
        }

        let failure = match observe_server_process(&server) {
            ManagedBackendProcessObservation::Terminal(failure) => failure,
            ManagedBackendProcessObservation::Unknown(failure) => panic!("{}", failure.message),
            ManagedBackendProcessObservation::Running(info) => {
                panic!("expected terminal observation, received running process {info:?}")
            }
            ManagedBackendProcessObservation::Inactive => {
                panic!("expected terminal observation, received inactive process")
            }
        };

        assert_eq!(failure.sidecar_log_path, Some(log_path));
        assert!(failure
            .message
            .starts_with("managed backend exited before becoming healthy:"));
        assert!(failure.message.ends_with("backend startup failure detail"));
        std::fs::remove_dir_all(&root).expect("test root should be removed");
    }
}
