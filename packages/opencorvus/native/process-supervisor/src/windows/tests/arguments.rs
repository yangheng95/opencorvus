use super::*;

#[test]
fn oversized_shell_commands_materialize_request_scoped_scripts_within_create_process_limit() {
    let temporary = fs::canonicalize(env::temp_dir()).expect("resolve owned test temporary root");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("current time")
        .as_nanos();
    let dir = temporary.join(format!("opencorvus-oversized-shell-{}-{nonce}", unsafe {
        GetCurrentProcessId()
    }));
    fs::create_dir(&dir).expect("create owned request dir");

    let oversized = format!("echo start\n# {}\necho done\n", "a".repeat(36_000));
    let base_request = |shell: &str, command| shell_request(&dir, shell, command);
    let outcome = (|| -> Result<(), String> {
        let bash = launch_shell_request(
            base_request(r"C:\Program Files\Git\bin\bash.exe", oversized.clone()),
            None,
        )?;
        assert!(
            wide_null(&bash.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
            "materialized bash command_line must fit CreateProcessW"
        );
        assert_eq!(
            fs::read_to_string(dir.join("shell-command.sh")).map_err(|e| e.to_string())?,
            oversized
        );

        let gated = launch_shell_request(
            base_request(r"C:\Program Files\Git\bin\bash.exe", oversized.clone()),
            Some(ShellStartGateRuntime {
                executable: r"C:\bun\bun.exe".into(),
                script: "process.exit(0)".into(),
            }),
        )?;
        assert!(
            wide_null(&gated.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
            "materialized gated shell command_line must fit CreateProcessW"
        );

        let pwsh_body = format!("Write-Output '中文'\n# {}\n", "p".repeat(36_000));
        let pwsh = launch_shell_request(
            base_request(
                r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
                pwsh_body.clone(),
            ),
            None,
        )?;
        assert!(
            wide_null(&pwsh.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
            "materialized PowerShell command_line must fit CreateProcessW"
        );
        let ps1_bytes = fs::read(dir.join("shell-command.ps1")).map_err(|e| e.to_string())?;
        assert_eq!(
            &ps1_bytes[..3],
            &[0xEF, 0xBB, 0xBF],
            "PowerShell script must include UTF-8 BOM"
        );
        assert_eq!(
            std::str::from_utf8(&ps1_bytes[3..]).map_err(|e| e.to_string())?,
            pwsh_body
        );

        let cmd_body = format!(
            "echo one\nrem {}\necho two",
            vec!["c".repeat(6000); 6].join("\nrem ")
        );
        let cmd =
            launch_shell_request(base_request(r"C:\Windows\System32\cmd.exe", cmd_body), None)?;
        assert!(
            wide_null(&cmd.command_line).len() <= WINDOWS_CREATE_PROCESS_COMMAND_LINE_MAX_UTF16,
            "materialized cmd command_line must fit CreateProcessW"
        );
        assert!(fs::read_to_string(dir.join("shell-command.cmd"))
            .map_err(|e| e.to_string())?
            .starts_with("@echo off\r\n"));
        Ok(())
    })();

    let _ = fs::remove_dir_all(&dir);
    outcome.expect("oversized shell materialization contract");
}

fn shell_request(dir: &std::path::Path, shell: &str, command: String) -> ShellRequest {
    ShellRequest {
        command,
        terminate_children_on_root_exit: true,
        sandbox_profile: None,
        shell: shell.to_string(),
        cwd: None,
        cancel_file: dir.join("cancel").to_string_lossy().into_owned(),
        ready_file: dir.join("ready.json").to_string_lossy().into_owned(),
        launch_failed_file: dir
            .join("launch-failed.json")
            .to_string_lossy()
            .into_owned(),
        settled_file: dir.join("settled.json").to_string_lossy().into_owned(),
        request_id: "oversized-shell-test".into(),
        owner_pid: unsafe { GetCurrentProcessId() },
        owner_process_instance_id: "native-test-owner".into(),
        runtime_occurrence_id: "native-test-occurrence".into(),
    }
}

#[test]
fn interpreter_boundary_preserves_quotes_and_rejects_unrepresentable_commands() {
    use super::super::arguments::LaunchError;
    let dir = env::temp_dir().join(format!("oc command {}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let cmd = env::var("COMSPEC").unwrap();
    let prefix = format!("{} /d /s /c \"echo \"a b\" \"", quote_arg(&cmd));
    let value = format!(
        "\"a b\" {}",
        "x".repeat(8191 - prefix.encode_utf16().count())
    );
    let req = |body| shell_request(&dir, &cmd, body);
    let launch = launch_shell_request(req(format!("echo {value}")), None).unwrap();
    assert_eq!(launch.command_line.encode_utf16().count(), 8191);
    assert_eq!(
        run_streams(&launch, b"").0,
        format!("{value}\r\n").as_bytes()
    );
    let script = launch_shell_request(req(format!("echo {value}x")), None).unwrap();
    assert_eq!(
        run_streams(&script, b"").0,
        format!("{value}x\r\n").as_bytes()
    );
    let unicode = "if \"中文 😀\"==\"中文 😀\" echo \"a b\" ";
    let padding = "z".repeat(
        8191 - format!("{} /d /s /c \"{unicode}\"", quote_arg(&cmd))
            .encode_utf16()
            .count(),
    );
    let node = env::split_paths(&env::var_os("PATH").unwrap())
        .map(|dir| dir.join("node.exe"))
        .find(|path| path.is_file())
        .unwrap();
    let runtime = ShellStartGateRuntime {
        executable:node.to_string_lossy().into_owned(),
        script:r#"const plan=JSON.parse(process.argv[1]);
const child=require("node:child_process").spawnSync(plan.executable,plan.args,{...plan,stdio:"inherit",timeout:4000});
process.exit(child.status??1)"#.replace('\n'," "),
    };
    for gate in [None, Some(runtime)] {
        let launch = launch_shell_request(req(format!("{unicode}{padding}")), gate).unwrap();
        assert_eq!(
            run_streams(&launch, b"").0,
            format!("\"a b\" {padding}\r\n").as_bytes()
        );
    }
    let line = "x".repeat(8191 - "echo ".len());
    let at_limit = launch_shell_request(req(format!("echo {line}")), None).unwrap();
    assert_eq!(
        run_streams(&at_limit, b"").0,
        format!("{line}\r\n").as_bytes()
    );
    assert!(matches!(
        launch_shell_request(req(format!("echo {line}x")), None),
        Err(LaunchError::CmdCommandUnrepresentable)
    ));
    let gate = |n| {
        Some(ShellStartGateRuntime {
            executable: "node.exe".into(),
            script: "x".repeat(n),
        })
    };
    for runtime in [None, gate(20)] {
        assert!(matches!(
            launch_shell_request(
                req(format!("echo \"中文 😀\" {}", "a".repeat(8192))),
                runtime
            ),
            Err(LaunchError::CmdCommandUnrepresentable)
        ));
    }
    assert!(matches!(
        launch_shell_request(req("echo hello".into()), gate(32768)),
        Err(LaunchError::LauncherTooLong)
    ));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn create_process_boundary_preserves_utf16_and_quoted_argv() {
    use super::super::arguments::{validate_command_line, LaunchError};
    if let Some(value) = env::args().last().filter(|s| s.starts_with("中文 😀")) {
        println!("argv=[{value}]end");
        return;
    }
    let mut request = detached_request();
    request.application = env::current_exe().unwrap().to_str().unwrap().into();
    let prefix = format!(
        "{} --exact windows::tests::arguments::create_process_boundary_preserves_utf16_and_quoted_argv --nocapture --skip ",
        quote_arg(&request.application)
    );
    let sample = "中文 😀 \"a b\" ";
    let value = format!(
        "{}{}",
        sample,
        "x".repeat(32767 - wide_null(&(prefix.clone() + &quote_arg(sample))).len())
    );
    request.command_line = prefix + &quote_arg(&value);
    assert_eq!(wide_null(&request.command_line).len(), 32767);
    validate_command_line(&request.application, &request.command_line).unwrap();
    let out = String::from_utf8(run_streams(&request, b"").0).unwrap();
    assert_eq!(
        out.split("argv=[").nth(1).unwrap().split("]end").next(),
        Some(value.as_str())
    );
    request.command_line.push('x');
    assert_eq!(
        validate_command_line(&request.application, &request.command_line),
        Err(LaunchError::LauncherTooLong)
    );
}
