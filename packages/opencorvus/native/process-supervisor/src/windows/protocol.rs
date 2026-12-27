use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum SandboxProfile {
    RestrictedToken,
    LowIntegrityReadOnly,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ShellStartGateRuntime {
    pub(super) executable: String,
    pub(super) script: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ShellRequest {
    pub(super) command: String,
    #[serde(default)]
    pub(super) terminate_children_on_root_exit: bool,
    #[serde(default)]
    pub(super) sandbox_profile: Option<SandboxProfile>,
    pub(super) shell: String,
    pub(super) cwd: Option<String>,
    pub(super) cancel_file: String,
    pub(super) ready_file: String,
    pub(super) launch_failed_file: String,
    pub(super) settled_file: String,
    pub(super) request_id: String,
    pub(super) owner_pid: u32,
    pub(super) owner_process_instance_id: String,
    pub(super) runtime_occurrence_id: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Shell(ShellRequest),
    GatedShell {
        #[serde(flatten)]
        request: ShellRequest,
        start_gate_runtime: ShellStartGateRuntime,
    },
    Command {
        executable: String,
        #[serde(default)]
        terminate_children_on_root_exit: bool,
        #[serde(default)]
        sandbox_profile: Option<SandboxProfile>,
        args: Vec<String>,
        #[serde(default)]
        windows_verbatim_arguments: bool,
        detached: bool,
        cwd: Option<String>,
        cancel_file: String,
        ready_file: String,
        launch_failed_file: String,
        settled_file: String,
        request_id: String,
        owner_pid: u32,
        owner_process_instance_id: String,
        runtime_occurrence_id: String,
    },
}

pub(super) struct LaunchRequest {
    pub(super) application: String,
    pub(super) terminate_children_on_root_exit: bool,
    pub(super) sandbox_profile: Option<SandboxProfile>,
    pub(super) command_line: String,
    pub(super) cwd: Option<String>,
    pub(super) cancel_file: String,
    pub(super) ready_file: String,
    pub(super) launch_failed_file: String,
    pub(super) settled_file: String,
    pub(super) request_id: String,
    pub(super) owner_pid: u32,
    pub(super) owner_process_instance_id: String,
    pub(super) runtime_occurrence_id: String,
    pub(super) detached: bool,
}

#[derive(Serialize)]
pub(super) struct HelperMarker<'a> {
    pub(super) protocol: u32,
    pub(super) request_id: &'a str,
    pub(super) helper_pid: u32,
    pub(super) helper_process_instance_id: &'a str,
    pub(super) runtime_occurrence_id: &'a str,
}

#[derive(Serialize)]
pub(super) struct ReadyMarker<'a> {
    pub(super) protocol: u32,
    pub(super) detached: bool,
    pub(super) request_id: &'a str,
    pub(super) helper_pid: u32,
    pub(super) target_pid: u32,
    pub(super) target_process_instance_id: &'a str,
    pub(super) runtime_occurrence_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) terminate_children_on_root_exit: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) sandbox_profile: Option<SandboxProfile>,
}

pub(super) const READY_PROTOCOL: u32 = 3;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ProcessOwner {
    #[serde(rename = "occurrenceID")]
    pub(super) occurrence_id: String,
    pub(super) pid: u32,
    #[serde(rename = "processInstanceID")]
    pub(super) process_instance_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TransferRequest {
    pub(super) protocol: u32,
    pub(super) request_id: String,
    pub(super) expected_owner: ProcessOwner,
    pub(super) successor: ProcessOwner,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RestartReady {
    pub(super) protocol: u32,
    pub(super) request_id: String,
    pub(super) successor: ProcessOwner,
    pub(super) url: String,
}

#[derive(Serialize)]
pub(super) struct TransferReceipt<'a> {
    pub(super) protocol: u32,
    pub(super) request_id: &'a str,
    pub(super) outcome: &'static str,
    pub(super) previous_owner: &'a ProcessOwner,
    pub(super) successor: &'a ProcessOwner,
    pub(super) helper: TransferHelper<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TransferHelper<'a> {
    pub(super) pid: u32,
    #[serde(rename = "processInstanceID")]
    pub(super) process_instance_id: &'a str,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum TerminalOutcome<'a> {
    TargetExit {
        #[serde(skip_serializing_if = "Option::is_none")]
        cancellation_reason: Option<&'static str>,
    },
    CancelledBeforeExecution {
        reason: &'static str,
    },
    SupervisorFailure {
        operation: &'static str,
        message: &'a str,
    },
}

#[derive(Serialize)]
pub(super) struct RootExit<'a> {
    pub(super) protocol: u32,
    pub(super) request_id: &'a str,
    pub(super) runtime_occurrence_id: &'a str,
    pub(super) helper_pid: u32,
    pub(super) target_pid: u32,
    pub(super) target_process_instance_id: &'a str,
    pub(super) exit_code: u32,
}

#[derive(Serialize)]
pub(super) struct SettlementMarker<'a> {
    pub(super) stage: &'static str,
    pub(super) target_process_instance_id: Option<&'a str>,
    pub(super) terminal: TerminalOutcome<'a>,
    pub(super) protocol: u32,
    pub(super) request_id: &'a str,
    pub(super) helper_pid: u32,
    pub(super) target_pid: u32,
    pub(super) active_processes: u32,
    pub(super) runtime_occurrence_id: &'a str,
}

#[derive(Serialize)]
pub(super) struct PreTargetSettlementMarker<'a> {
    pub(super) protocol: u32,
    pub(super) request_id: &'a str,
    pub(super) helper_pid: u32,
    pub(super) stage: &'static str,
    pub(super) active_processes: u32,
    pub(super) runtime_occurrence_id: &'a str,
}

#[derive(Clone)]
pub(super) struct ProcessInfo {
    pub(super) pid: u32,
    pub(super) parent_pid: u32,
}

#[cfg(test)]
mod launch_tests {
    use super::Request;
    use serde_json::json;

    #[test]
    fn command_and_gated_shell_wire_contracts() {
        let mut wire = json!({
            "kind":"command", "executable":"cmd.exe", "args":[], "detached":false,
            "cancel_file":"cancel", "ready_file":"ready", "launch_failed_file":"failed",
            "settled_file":"settled", "request_id":"request", "owner_pid":1,
            "owner_process_instance_id":"win32:1", "runtime_occurrence_id":"runtime"
        });
        assert!(matches!(
            serde_json::from_value(wire.clone()),
            Ok(Request::Command {
                detached: false,
                ..
            })
        ));
        let fields = wire.as_object_mut().unwrap();
        fields.remove("detached");
        let error = serde_json::from_value::<Request>(wire.clone())
            .err()
            .unwrap();
        assert!(error.to_string().contains("missing field `detached`"));
        let fields = wire.as_object_mut().unwrap();
        fields.remove("args");
        fields.remove("executable");
        wire["kind"] = json!("shell");
        wire["shell"] = json!("cmd.exe");
        wire["command"] = json!("echo ok");
        assert!(matches!(
            serde_json::from_value(wire.clone()),
            Ok(Request::Shell(_))
        ));
        wire["kind"] = json!("gated_shell");
        wire["start_gate_runtime"] = json!({"executable":"node.exe", "script":"gate.js"});
        assert!(matches!(
            serde_json::from_value(wire.clone()),
            Ok(Request::GatedShell { .. })
        ));
        wire["extra"] = json!(true);
        let error = serde_json::from_value::<Request>(wire).err().unwrap();
        assert!(error.to_string().contains("unknown field `extra`"));
    }
}
