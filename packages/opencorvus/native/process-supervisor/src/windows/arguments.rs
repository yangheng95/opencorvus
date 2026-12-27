use super::protocol::{LaunchRequest, Request, ShellRequest, ShellStartGateRuntime};
use std::path::PathBuf;
use std::{env, fs};

pub(super) fn quote_arg(value: &str) -> String {
    if value.is_empty() {
        return "\"\"".to_string();
    }
    let needs_quotes = value.chars().any(|c| c.is_whitespace() || c == '"');
    if !needs_quotes {
        return value.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0;
    for ch in value.chars() {
        if ch == '\\' {
            backslashes += 1;
            continue;
        }
        if ch == '"' {
            out.push_str(&"\\".repeat(backslashes * 2 + 1));
            out.push('"');
            backslashes = 0;
            continue;
        }
        out.push_str(&"\\".repeat(backslashes));
        backslashes = 0;
        out.push(ch);
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

fn uses_msys_arguments(executable: &str) -> bool {
    let executable = PathBuf::from(executable);
    let name = executable
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    if !["bash", "sh", "dash", "zsh", "ksh"]
        .iter()
        .any(|shell| name.eq_ignore_ascii_case(shell))
    {
        return false;
    }
    let Some(directory) = executable.parent() else {
        return false;
    };
    directory.join("msys-2.0.dll").is_file()
        || (directory
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("bin"))
            && directory
                .parent()
                .is_some_and(|root| root.join("usr/bin/msys-2.0.dll").is_file()))
}

fn enable_msys_literal_arguments() {
    // MSYS must read literal argv, rather than globifying the Windows command
    // line. Its noglob parser removes matching delimiters without interpreting
    // the enclosed backslashes. This also avoids glob's short pattern limit.
    let mut setting = env::var_os("MSYS").unwrap_or_default();
    if !setting.is_empty() {
        setting.push(" ");
    }
    setting.push("noglob");
    env::set_var("MSYS", setting);
}

fn uses_wsl_arguments(executable: &str) -> bool {
    let executable = PathBuf::from(executable);
    if !executable
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("bash.exe"))
    {
        return false;
    }
    let Some(directory) = executable.parent() else {
        return false;
    };
    let Some(system_root) = env::var_os("SystemRoot") else {
        return false;
    };
    let Ok(actual_directory) = fs::canonicalize(directory) else {
        return false;
    };
    let Ok(system_directory) = fs::canonicalize(PathBuf::from(system_root).join("System32")) else {
        return false;
    };
    actual_directory
        .as_os_str()
        .eq_ignore_ascii_case(system_directory.as_os_str())
        && directory.join("wsl.exe").is_file()
        && directory.join("wslapi.dll").is_file()
}

fn prepare_literal_arguments(executable: &str) -> bool {
    if uses_msys_arguments(executable) {
        enable_msys_literal_arguments();
        return true;
    }
    // Legacy system Bash parses the remaining Windows command line through
    // an outer Linux Bash. Preserve each argv for that POSIX parser too.
    uses_wsl_arguments(executable)
}

fn quote_target_argument(argument: &str, literal_posix: bool) -> String {
    if literal_posix {
        format!("'{}'", argument.replace('\'', "'\"'\"'"))
    } else {
        quote_arg(argument)
    }
}

fn target_command_line(
    executable: &str,
    arguments: &[String],
    encode: impl Fn(&str) -> String,
) -> String {
    std::iter::once(quote_arg(executable))
        .chain(arguments.iter().map(|argument| encode(argument)))
        .collect::<Vec<_>>()
        .join(" ")
}

fn shell_args(shell: &str, command: &str) -> Vec<String> {
    let name = PathBuf::from(shell)
        .file_stem()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match name.as_str() {
        "cmd" => vec!["/d".into(), "/s".into(), "/c".into(), command.into()],
        "powershell" | "pwsh" => vec!["-NoProfile".into(), "-Command".into(), command.into()],
        _ => vec!["-c".into(), command.into()],
    }
}

/// Windows `CreateProcessW` / `CreateProcessAsUserW` rejects `lpCommandLine`
/// longer than 32,767 UTF-16 code units (including the terminating NUL) with
/// `win32=206` (`ERROR_FILENAME_EXCED_RANGE`).
pub(super) const WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16: usize = 32_767;

const CMD_MAX_UTF16: usize = 8191;

#[derive(Debug, PartialEq)]
pub(super) enum LaunchError {
    EmbeddedNul(&'static str),
    CmdCommandUnrepresentable,
    LauncherTooLong,
    Script(String),
}

impl From<String> for LaunchError {
    fn from(message: String) -> Self {
        Self::Script(message)
    }
}

impl From<LaunchError> for String {
    fn from(error: LaunchError) -> Self {
        match error {
            LaunchError::EmbeddedNul(field) => format!("EmbeddedNul: {field} contains a NUL character"),
            LaunchError::CmdCommandUnrepresentable => "CmdCommandUnrepresentable: cmd.exe requires a faithful command within 8191 UTF-16 units".into(),
            LaunchError::LauncherTooLong => "LauncherTooLong: Windows process command line exceeds 32767 UTF-16 units including NUL".into(),
            LaunchError::Script(message) => message,
        }
    }
}

fn is_cmd(path: &str) -> bool {
    std::path::Path::new(path)
        .file_stem()
        .is_some_and(|name| name.eq_ignore_ascii_case("cmd"))
}

fn exceeds_windows_command_line_limit(command_line: &str) -> bool {
    command_line.encode_utf16().count() >= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16
}

fn write_shell_script(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut file = fs::File::create(path)
        .map_err(|error| format!("create shell command script failed: {error}"))?;
    file.write_all(bytes)
        .map_err(|error| format!("write shell command script failed: {error}"))?;
    file.sync_all()
        .map_err(|error| format!("flush shell command script failed: {error}"))?;
    Ok(())
}

fn materialize_shell_script_args(
    shell: &str,
    command: &str,
    ready_file: &str,
) -> Result<Vec<String>, LaunchError> {
    let request_dir = std::path::Path::new(ready_file)
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| {
            "Windows shell request directory is unavailable for oversized command".to_string()
        })?;
    let name = PathBuf::from(shell)
        .file_stem()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match name.as_str() {
        "powershell" | "pwsh" => {
            let script_path = request_dir.join("shell-command.ps1");
            // Windows PowerShell 5.1 defaults to the system ANSI code page
            // when reading `.ps1` files without a UTF-8 BOM; both 5.1 and
            // pwsh 7+ read exact UTF-8 when the BOM is present.
            let mut bytes = Vec::with_capacity(command.len() + 3);
            if !command.starts_with('\u{FEFF}') {
                bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            bytes.extend_from_slice(command.as_bytes());
            write_shell_script(&script_path, &bytes)?;
            Ok(vec![
                "-NoProfile".into(),
                "-ExecutionPolicy".into(),
                "Bypass".into(),
                "-File".into(),
                script_path.to_string_lossy().into_owned(),
            ])
        }
        "cmd" => {
            // A BOM-less batch file is decoded under the ambient OEM code
            // page. Never silently change Unicode or positional expansion.
            if !command.is_ascii()
                || command.contains('%')
                || command.lines().any(|line| {
                    line.len() > CMD_MAX_UTF16 || line.ends_with('^') || line.contains('\r')
                })
            {
                return Err(LaunchError::CmdCommandUnrepresentable);
            }
            let script_path = request_dir.join("shell-command.cmd");
            if script_path.as_os_str().to_string_lossy().contains('%') {
                return Err(LaunchError::CmdCommandUnrepresentable);
            }
            let normalized = command.replace("\r\n", "\n").replace('\n', "\r\n");
            let mut content = String::with_capacity(13 + normalized.len());
            content.push_str("@echo off\r\n");
            content.push_str(&normalized);
            if !content.ends_with("\r\n") {
                content.push_str("\r\n");
            }
            write_shell_script(&script_path, content.as_bytes())?;
            Ok(vec![
                "/d".into(),
                "/s".into(),
                "/c".into(),
                format!("\"{}\"", script_path.display()),
            ])
        }
        _ if uses_wsl_arguments(shell) => {
            let script_path = request_dir.join("shell-command.sh");
            write_shell_script(&script_path, command.as_bytes())?;
            let script = script_path.to_string_lossy().into_owned();
            let quoted_path = quote_target_argument(&script, true);
            let loader = format!(
                "script=$(wslpath -u {quoted_path}) && exec \"${{BASH:-/bin/bash}}\" -- \"$script\""
            );
            Ok(vec!["-c".into(), loader])
        }
        _ => {
            let script_path = request_dir.join("shell-command.sh");
            write_shell_script(&script_path, command.as_bytes())?;
            Ok(vec![
                "--".into(),
                script_path.to_string_lossy().into_owned(),
            ])
        }
    }
}

fn build_shell_launch(
    shell: &str,
    args: &[String],
    literal_posix: bool,
    start_gate_runtime: Option<&ShellStartGateRuntime>,
) -> (String, String, bool) {
    // /s /c strips exactly one pair of delimiters. CRT backslash
    // escaping inside this payload would change literal quotes.
    let encoded = if is_cmd(shell) {
        vec![
            args[0].clone(),
            args[1].clone(),
            args[2].clone(),
            format!("\"{}\"", args[3]),
        ]
    } else {
        args.iter()
            .map(|arg| quote_target_argument(arg, literal_posix))
            .collect()
    };
    let target_line = format!("{} {}", quote_arg(shell), encoded.join(" "));
    let exceeds_target = validate_command_line(shell, &target_line).is_err();
    if let Some(runtime) = start_gate_runtime {
        // The existing gate keeps its process identity and start
        // admission. Native argv encoding has this single owner.
        let plan = serde_json::json!({
            "executable": shell,
            "argv0": quote_arg(shell),
            "args": encoded,
            "windowsVerbatimArguments": true,
        });
        let runtime_args = vec!["-e".into(), runtime.script.clone(), plan.to_string()];
        let wrapper_line = target_command_line(&runtime.executable, &runtime_args, quote_arg);
        let exceeds =
            exceeds_target || validate_command_line(&runtime.executable, &wrapper_line).is_err();
        (runtime.executable.clone(), wrapper_line, exceeds)
    } else {
        (shell.to_string(), target_line, exceeds_target)
    }
}

pub(super) fn validate_string(field: &'static str, value: &str) -> Result<(), LaunchError> {
    if value.contains('\0') {
        return Err(LaunchError::EmbeddedNul(field));
    }
    Ok(())
}

pub(super) fn launch_shell_request(
    request: ShellRequest,
    start_gate_runtime: Option<ShellStartGateRuntime>,
) -> Result<LaunchRequest, LaunchError> {
    let ShellRequest {
        command,
        terminate_children_on_root_exit,
        sandbox_profile,
        shell,
        cwd,
        cancel_file,
        ready_file,
        launch_failed_file,
        settled_file,
        request_id,
        owner_pid,
        owner_process_instance_id,
        runtime_occurrence_id,
    } = request;
    validate_string("shell", &shell)?;
    validate_string("command", &command)?;
    validate_string("cwd", cwd.as_deref().unwrap_or_default())?;
    if let Some(runtime) = &start_gate_runtime {
        validate_string("wrapper executable", &runtime.executable)?;
        validate_string("wrapper script", &runtime.script)?;
    }
    let args = shell_args(&shell, &command);
    let literal_posix = prepare_literal_arguments(&shell);
    let (application, command_line, exceeds) =
        build_shell_launch(&shell, &args, literal_posix, start_gate_runtime.as_ref());
    let (application, command_line) = if exceeds {
        let script_args = materialize_shell_script_args(&shell, &command, &ready_file)?;
        let (script_app, script_line, exceeds) = build_shell_launch(
            &shell,
            &script_args,
            literal_posix,
            start_gate_runtime.as_ref(),
        );
        if exceeds {
            return Err(
                if is_cmd(&shell) && !exceeds_windows_command_line_limit(&script_line) {
                    LaunchError::CmdCommandUnrepresentable
                } else {
                    LaunchError::LauncherTooLong
                },
            );
        }
        (script_app, script_line)
    } else {
        (application, command_line)
    };
    Ok(LaunchRequest {
        application,
        terminate_children_on_root_exit,
        sandbox_profile,
        command_line,
        cwd,
        cancel_file,
        ready_file,
        launch_failed_file,
        settled_file,
        request_id,
        owner_pid,
        owner_process_instance_id,
        runtime_occurrence_id,
        detached: false,
    })
}

pub(super) fn launch_request(request: Request) -> Result<LaunchRequest, LaunchError> {
    match request {
        Request::Shell(request) => launch_shell_request(request, None),
        Request::GatedShell {
            request,
            start_gate_runtime,
        } => launch_shell_request(request, Some(start_gate_runtime)),
        Request::Command {
            executable,
            terminate_children_on_root_exit,
            sandbox_profile,
            args,
            windows_verbatim_arguments,
            detached,
            cwd,
            cancel_file,
            ready_file,
            launch_failed_file,
            settled_file,
            request_id,
            owner_pid,
            owner_process_instance_id,
            runtime_occurrence_id,
        } => {
            validate_string("executable", &executable)?;
            validate_string("cwd", cwd.as_deref().unwrap_or_default())?;
            for arg in &args {
                validate_string("argument", arg)?;
            }
            let command_line = if windows_verbatim_arguments {
                target_command_line(&executable, &args, str::to_owned)
            } else {
                let literal_posix = prepare_literal_arguments(&executable);
                target_command_line(&executable, &args, |arg| {
                    quote_target_argument(arg, literal_posix)
                })
            };
            validate_command_line(&executable, &command_line)?;
            Ok(LaunchRequest {
                application: executable,
                terminate_children_on_root_exit,
                sandbox_profile,
                command_line,
                cwd,
                cancel_file,
                ready_file,
                launch_failed_file,
                settled_file,
                request_id,
                owner_pid,
                owner_process_instance_id,
                runtime_occurrence_id,
                detached,
            })
        }
    }
}

pub(super) fn validate_command_line(executable: &str, line: &str) -> Result<(), LaunchError> {
    validate_string("executable", executable)?;
    validate_string("command line", line)?;
    if is_cmd(executable) && line.encode_utf16().count() > CMD_MAX_UTF16 {
        return Err(LaunchError::CmdCommandUnrepresentable);
    }
    if exceeds_windows_command_line_limit(line) {
        return Err(LaunchError::LauncherTooLong);
    }
    Ok(())
}
