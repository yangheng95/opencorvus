use super::{
    constants::MANAGED_SHUTDOWN_TIMEOUT,
    state::{server_info_with_pid_and_log, Server, ServerState},
};
use crate::{
    contracts::{
        NativeLocale, OverlayServerInfo, StartupProgress, DEFAULT_SERVER_PORT, LOCAL_SERVER_HOST,
    },
    occurrence::{
        current_process_instance_id, managed_parent_arguments, prepare_managed_process_occurrence,
        publish_managed_process_occurrence_locator, terminalize_managed_process_occurrence,
        write_managed_process_occurrence,
    },
    paths::{overlay_runtime_paths, OverlayRuntimePaths},
    payload::{embedded_payload_total_bytes, ensure_embedded_server_path, ResolvedEmbeddedServer},
    platform::Sidecar,
};
use std::{
    fs,
    net::TcpListener,
    path::Path,
    process::{Command, Stdio},
};
use tauri::{AppHandle, Manager, Runtime};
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
pub(super) fn ensure_sidecar_cwd_dir(sidecar_cwd: &Path) -> Result<(), String> {
    crate::paths::ensure_private_dir(sidecar_cwd).map_err(|err| {
        format!(
            "failed to create sidecar cwd {}: {err}",
            sidecar_cwd.to_string_lossy()
        )
    })
}
/// Build (stdout, stderr) targets for the managed sidecar. Both streams use a
/// single per-launch file so startup failures remain observable in event order.
pub(super) fn sidecar_stdio_targets(path: &Path) -> Result<(Stdio, Stdio), String> {
    let log_dir = path.parent().ok_or("sidecar log path has no parent")?;
    crate::paths::ensure_private_dir(log_dir).map_err(|err| {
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
    crate::paths::harden_private_file(path).map_err(|err| {
        format!(
            "cannot harden sidecar log {}: {err}",
            path.to_string_lossy()
        )
    })?;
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
        .arg("--startup-receipt")
        .arg(process_occurrence.startup_receipt_path())
        .arg("--startup-occurrence")
        .arg(&process_occurrence.id)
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

    cmd.env(
        "OPENCORVUS_MANAGED_SHUTDOWN_TIMEOUT_MS",
        MANAGED_SHUTDOWN_TIMEOUT.as_millis().to_string(),
    );
    // Establish writable ownership before creating a child, even on lock failure.
    let state = app.state::<Server>();
    let mut lock = state.owner()?;
    let sidecar = Sidecar::spawn(&mut cmd).map_err(|err| {
        let evidence_error = terminalize_managed_process_occurrence(
            &process_occurrence,
            "spawn_failed",
            Some("spawn"),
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

    let pid = sidecar.child.id();
    process_occurrence.pid = Some(pid);
    let info = server_info_with_pid_and_log(
        port,
        pid,
        &process_occurrence.id,
        Some(sidecar_log_path.clone()),
    );
    lock.current = None;
    lock.port = Some(port);
    lock.sidecar_log_path = Some(sidecar_log_path);
    lock.process_occurrence = Some(process_occurrence.clone());
    lock.payload_lease = Some(resolved_server.lease);
    let owner = lock.sidecar.insert(sidecar);
    let launch = owner
        .start()
        .map_err(|error| ("ownership_failed", error))
        .and_then(|()| {
            write_managed_process_occurrence(
                &process_occurrence,
                "running",
                None,
                None,
                None,
                None,
                None,
            )
            .and_then(|_| publish_managed_process_occurrence_locator(&process_occurrence))
            .map_err(|error| ("occurrence_publish_failed", error))
        });
    if let Err((stage, error)) = launch {
        let settlement = owner
            .settle()
            .map_err(|cleanup| format!("{error}; {cleanup}"))?;
        terminalize_managed_process_occurrence(
            &process_occurrence,
            stage,
            Some("supervisor-publish"),
            Some(settlement),
        )
        .map_err(|e| format!("{error}; {e}"))?;
        *lock = ServerState::default();
        return Err(error);
    }
    Ok(info)
}
