use super::handles::SuspendedTarget;
use super::job::{configure_successor_job, grant_job_lifetime};
use super::protocol::{
    LaunchRequest, ProcessOwner, RestartReady, TransferHelper, TransferReceipt, TransferRequest,
};
use super::receipts::publish;
use super::settlement::cancellation_reason;
use std::fs;
use std::path::Path;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;

#[derive(Debug)]
pub(super) enum TransferError {
    Cancelled(&'static str),
    Prepare(String),
    PreCommitRelease(String),
    Publish(String),
}

impl From<String> for TransferError {
    fn from(value: String) -> Self {
        Self::Prepare(value)
    }
}
impl From<&str> for TransferError {
    fn from(value: &str) -> Self {
        Self::Prepare(value.to_owned())
    }
}
impl std::fmt::Display for TransferError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled(reason) => f.write_str(reason),
            Self::Prepare(error) => f.write_str(error),
            Self::PreCommitRelease(error) => write!(f, "Pre-commit Job release failed: {error}"),
            Self::Publish(error) => write!(f, "Commit transfer receipt failed: {error}"),
        }
    }
}

pub(super) fn check_predecessor(
    predecessor: HANDLE,
    cancel_file: &str,
) -> Result<(), TransferError> {
    match cancellation_reason(predecessor, cancel_file)? {
        Some(reason) => Err(TransferError::Cancelled(reason)),
        None => Ok(()),
    }
}

pub(super) fn commit_transfer_if_requested(
    request: &LaunchRequest,
    target: &SuspendedTarget,
    target_identity: &str,
    helper_identity: &str,
    predecessor: HANDLE,
) -> Result<bool, TransferError> {
    if !request.detached {
        return Ok(false);
    }
    let root = Path::new(&request.ready_file)
        .parent()
        .ok_or_else(|| "Transfer request root is unavailable".to_string())?;
    let body = match fs::read(root.join("transfer-request.json")) {
        Ok(body) => body,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(format!("Read transfer request failed: {error}").into()),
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
    commit_receipt(root, target.job.0, target.process.0, &receipt, || {
        check_predecessor(predecessor, &request.cancel_file)
    })?;
    Ok(true)
}

pub(super) fn prepare_transfer(
    root: &Path,
    job: HANDLE,
    target: HANDLE,
    receipt: &TransferReceipt<'_>,
    check_owner: impl Fn() -> Result<(), TransferError>,
) -> Result<(), TransferError> {
    let pending = root.join("transfer-pending.json");
    if pending.try_exists().map_err(|e| e.to_string())?
        || root
            .join("transfer-receipt.json")
            .try_exists()
            .map_err(|e| e.to_string())?
    {
        return Err("Transfer already prepared before native commit".into());
    }
    let mut intent = serde_json::to_value(receipt).map_err(|e| e.to_string())?;
    intent["outcome"] = serde_json::json!("pending");
    publish(&pending.to_string_lossy(), &intent)?;
    configure_successor_job(job).map_err(TransferError::PreCommitRelease)?;
    // Only a fully configured Job may survive the helper through the target.
    check_owner()?;
    grant_job_lifetime(job, target).map_err(TransferError::PreCommitRelease)
}

pub(super) fn commit_receipt(
    root: &Path,
    job: HANDLE,
    target: HANDLE,
    receipt: &TransferReceipt<'_>,
    check_owner: impl Fn() -> Result<(), TransferError>,
) -> Result<(), TransferError> {
    prepare_transfer(root, job, target, receipt, &check_owner)?;
    check_owner()?;
    publish(
        &root.join("transfer-receipt.json").to_string_lossy(),
        receipt,
    )
    .map_err(TransferError::Publish)?;
    // From publication onward only the committed receipt has authority.
    // A crash before unlink is harmless, recovery checks the receipt first.
    let _ = fs::remove_file(root.join("transfer-pending.json"));
    Ok(())
}
