use super::protocol::{
    HelperMarker, LaunchRequest, PreTargetSettlementMarker, ReadyMarker, RootExit,
    SettlementMarker, TerminalOutcome, READY_PROTOCOL,
};
use std::fs;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;

fn helper_marker_file(ready_file: &str) -> String {
    std::path::Path::new(ready_file)
        .with_file_name("helper.json")
        .to_string_lossy()
        .into_owned()
}

/// Published before any target exists so a successor can always prove this
/// helper occurrence dead, even when the helper is killed mid-request.
pub(super) fn publish_helper_marker(
    request: &LaunchRequest,
    helper_pid: u32,
    helper_process_instance_id: &str,
) -> Result<(), String> {
    let helper_file = helper_marker_file(&request.ready_file);
    let marker = HelperMarker {
        protocol: 1,
        request_id: &request.request_id,
        helper_pid,
        helper_process_instance_id,
        runtime_occurrence_id: &request.runtime_occurrence_id,
    };
    publish(&helper_file, &marker)
}

pub(super) struct ReadyMarkerSpec<'a> {
    pub(super) request: &'a LaunchRequest,
    pub(super) target_pid: u32,
    pub(super) target_process_instance_id: &'a str,
}

pub(super) fn publish_ready_marker(spec: ReadyMarkerSpec<'_>) -> Result<(), String> {
    let request = spec.request;
    let marker = ReadyMarker {
        protocol: READY_PROTOCOL,
        detached: request.detached,
        request_id: &request.request_id,
        helper_pid: unsafe { GetCurrentProcessId() },
        target_pid: spec.target_pid,
        target_process_instance_id: spec.target_process_instance_id,
        runtime_occurrence_id: &request.runtime_occurrence_id,
        terminate_children_on_root_exit: request.terminate_children_on_root_exit.then_some(true),
        sandbox_profile: request.sandbox_profile,
    };
    publish(&request.ready_file, &marker)
}

pub(super) fn publish_settlement_marker(
    request: &LaunchRequest,
    target_pid: u32,
    target_process_instance_id: Option<&str>,
    ready: bool,
    terminal: TerminalOutcome<'_>,
) -> Result<(), String> {
    let helper_pid = unsafe { GetCurrentProcessId() };
    let marker = SettlementMarker {
        protocol: 2,
        stage: if ready {
            "target_ready"
        } else {
            "target_created_before_ready"
        },
        target_process_instance_id,
        terminal,
        request_id: &request.request_id,
        helper_pid,
        target_pid,
        active_processes: 0,
        runtime_occurrence_id: &request.runtime_occurrence_id,
    };
    publish(&request.settled_file, &marker)
}

pub(super) fn publish_pre_target_settlement_marker(request: &LaunchRequest) -> Result<(), String> {
    publish_pre_target_settlement_marker_fields(
        &request.launch_failed_file,
        &request.request_id,
        &request.runtime_occurrence_id,
    )
}

pub(super) fn publish_pre_target_settlement_marker_fields(
    launch_failed_file: &str,
    request_id: &str,
    runtime_occurrence_id: &str,
) -> Result<(), String> {
    let helper_pid = unsafe { GetCurrentProcessId() };
    let marker = PreTargetSettlementMarker {
        protocol: 1,
        request_id,
        helper_pid,
        stage: "target_not_created",
        active_processes: 0,
        runtime_occurrence_id,
    };
    publish(launch_failed_file, &marker)
}

pub(super) fn publish(destination: &str, marker: &impl serde::Serialize) -> Result<(), String> {
    let temporary = format!("{destination}.{}.tmp", std::process::id());
    let publish = || -> Result<(), String> {
        let mut file = fs::File::create(&temporary).map_err(|error| error.to_string())?;
        serde_json::to_writer(&mut file, marker).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        fs::rename(&temporary, destination).map_err(|error| error.to_string())
    };
    publish().map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("publish {destination} failed: {error}")
    })
}

/// The root can exit while its Job still contains live descendants.
pub(super) fn publish_root_exit(
    request: &LaunchRequest,
    target_pid: u32,
    identity: &str,
    exit_code: u32,
) -> Result<(), String> {
    let path = std::path::Path::new(&request.ready_file).with_file_name("root-exit.json");
    publish(
        &path.to_string_lossy(),
        &RootExit {
            protocol: 2,
            request_id: &request.request_id,
            runtime_occurrence_id: &request.runtime_occurrence_id,
            helper_pid: std::process::id(),
            target_pid,
            target_process_instance_id: identity,
            exit_code,
        },
    )
}
