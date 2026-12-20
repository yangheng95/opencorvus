use super::handles::SuspendedTarget;
use super::protocol::{
    LaunchRequest, ProcessOwner, RestartReady, TransferHelper, TransferReceipt, TransferRequest,
};
use std::fs;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;

pub(super) fn commit_transfer_if_requested(
    request: &LaunchRequest,
    target: &SuspendedTarget,
    target_identity: &str,
    helper_identity: &str,
) -> Result<bool, String> {
    if !request.detached {
        return Ok(false);
    }
    let root = std::path::Path::new(&request.ready_file)
        .parent()
        .ok_or_else(|| "Transfer request root is unavailable".to_string())?;
    let body = match fs::read(root.join("transfer-request.json")) {
        Ok(body) => body,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(format!("Read transfer request failed: {error}")),
    };
    let transfer: TransferRequest = serde_json::from_slice(&body)
        .map_err(|error| format!("Invalid transfer request: {error}"))?;
    let owner = ProcessOwner {
        occurrence_id: request.runtime_occurrence_id.clone(),
        pid: request.owner_pid,
        process_instance_id: request.owner_process_instance_id.clone(),
    };
    if transfer.protocol != 1
        || transfer.request_id != request.request_id
        || transfer.expected_owner != owner
        || transfer.successor.pid != target.pid
        || transfer.successor.process_instance_id != target_identity
        || transfer.successor.occurrence_id.is_empty()
    {
        return Err("Transfer request identity does not match its physical owner/target".into());
    }
    let ready: RestartReady = serde_json::from_slice(
        &fs::read(root.join("restart-ready.json"))
            .map_err(|error| format!("Read application Ready failed: {error}"))?,
    )
    .map_err(|error| format!("Invalid application Ready: {error}"))?;
    if ready.protocol != 1
        || ready.request_id != request.request_id
        || ready.successor != transfer.successor
        || ready.url.is_empty()
    {
        return Err("Transfer request does not match application Ready".into());
    }
    let receipt = TransferReceipt {
        protocol: 1,
        request_id: &request.request_id,
        outcome: "committed",
        previous_owner: &owner,
        successor: &transfer.successor,
        helper: TransferHelper {
            pid: unsafe { GetCurrentProcessId() },
            process_instance_id: helper_identity,
        },
    };
    let destination = root.join("transfer-receipt.json");
    if destination.exists() {
        return Err("Transfer receipt already exists before native commit".into());
    }
    let temporary = root.join(format!("transfer-receipt.{}.tmp", unsafe {
        GetCurrentProcessId()
    }));
    let mut file = fs::File::create(&temporary)
        .map_err(|error| format!("Create transfer receipt failed: {error}"))?;
    serde_json::to_writer(&mut file, &receipt)
        .map_err(|error| format!("Write transfer receipt failed: {error}"))?;
    file.sync_all()
        .map_err(|error| format!("Flush transfer receipt failed: {error}"))?;
    drop(file);
    fs::rename(temporary, destination)
        .map_err(|error| format!("Commit transfer receipt failed: {error}"))?;
    Ok(true)
}
