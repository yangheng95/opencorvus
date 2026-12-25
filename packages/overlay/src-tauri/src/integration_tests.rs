use crate::{
    contracts::{ManagedServerOutcome, NativeLocale, StartupProgress, LOCAL_SERVER_HOST},
    lifecycle::{start_configured_server, terminal_progress},
    process_http::tests::{http_response, respond_once},
    settings::{
        format_overlay_settings_text, load_overlay_settings, overlay_settings_filename,
        parse_overlay_settings_text, save_overlay_settings, settings_tests::overlay_test_settings,
        OverlaySettings, ProjectComposerIntent,
    },
    supervisor::{tests::with_live_child, Server},
};
use std::{fs, net::TcpListener};

#[test]
fn retired_themes_upgrade_the_complete_document_once_before_external_startup() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(overlay_settings_filename());
    for (old, theme) in [
        ("vscode-dark", "dark"),
        ("graphite-violet", "dark"),
        ("ivory", "light"),
        ("sage", "light"),
        ("mist-blue", "light"),
    ] {
        let mut saved = overlay_test_settings();
        saved.theme = old.into();
        saved.server_url = "http://127.0.0.1:9080/owned/%E4%B8%AD/".into();
        saved.username = " user ".into();
        saved.project_composer_intents = Some(vec![ProjectComposerIntent {
            server_url: saved.server_url.clone(),
            directory: "C:/项目/工作区".into(),
            product_pillar: "work".into(),
            conversation_target: "mission".into(),
        }]);
        let text = format_overlay_settings_text(&saved).unwrap();
        fs::write(&path, format!("// historical preferences\n{text}")).unwrap();
        let startup = start_configured_server(
            &Server::default(),
            load_overlay_settings(&path),
            |_| Err("managed payload unavailable".into()),
            |_| Err("unexpected diagnostic".into()),
        )
        .unwrap();
        assert_eq!(startup, ManagedServerOutcome::External);
        assert_eq!(
            terminal_progress(&startup, NativeLocale::EnUs, 0, 1234),
            StartupProgress::ready(0, "External server connection mode")
        );
        saved.theme = theme.into();
        let durable = fs::read_to_string(&path).unwrap();
        assert_eq!(
            serde_json::from_str::<OverlaySettings>(&durable).unwrap(),
            saved
        );
        assert_eq!(
            parse_overlay_settings_text(&durable),
            Ok((saved.clone(), false))
        );
        assert_eq!(load_overlay_settings(&path), Ok(Some(saved)));
    }
}

#[test]
fn read_only_migration_reports_the_path_and_retains_the_external_preferences() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(overlay_settings_filename());
    let mut saved = overlay_test_settings();
    saved.theme = "mist-blue".into();
    saved.server_url = "https://example.invalid/proxy/".into();
    let original = format_overlay_settings_text(&saved).unwrap();
    fs::write(&path, &original).unwrap();
    let permissions = fs::metadata(&path).unwrap().permissions();
    let mut read_only = permissions.clone();
    read_only.set_readonly(true);
    fs::set_permissions(&path, read_only).unwrap();
    let result = load_overlay_settings(&path);
    fs::set_permissions(&path, permissions).unwrap();
    assert_eq!(
        result,
        Err(format!(
            "cannot persist overlay settings migration at {}: file is read-only",
            path.display()
        ))
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    let startup = start_configured_server(
        &Server::default(),
        load_overlay_settings(&path),
        |_| Err("managed payload unavailable".into()),
        |_| Err("unexpected diagnostic".into()),
    )
    .unwrap();
    assert_eq!(startup, ManagedServerOutcome::External);
    assert_eq!(
        terminal_progress(&startup, NativeLocale::EnUs, 0, 100),
        StartupProgress::ready(0, "External server connection mode")
    );
    saved.theme = "light".into();
    assert_eq!(load_overlay_settings(&path), Ok(Some(saved)));
}

#[test]
fn clean_and_managed_starts_require_health_of_the_owned_process() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(overlay_settings_filename());
    for saved in [false, true] {
        if saved {
            let mut settings = overlay_test_settings();
            settings.auto_server = true;
            save_overlay_settings(&path, settings).unwrap();
        }
        let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
        with_live_child(listener.local_addr().unwrap().port(), |server, info, _| {
            let worker = respond_once(listener, http_response("200 OK", r#"{"healthy":true}"#));
            let ready = {
                let _worker = server.worker.acquire().unwrap();
                start_configured_server(
                    server,
                    load_overlay_settings(&path),
                    |_| Ok(info.clone()),
                    |_| Err("unexpected diagnostic".into()),
                )
                .unwrap()
            };
            worker.join().unwrap();
            assert_eq!(
                terminal_progress(&ready, NativeLocale::EnUs, 0, 100),
                StartupProgress::ready(100, "Backend ready")
            );
            assert_eq!(ready, ManagedServerOutcome::Ready(info));
            assert_eq!(server.current_outcome(), Ok(ready));
        });
    }
}
