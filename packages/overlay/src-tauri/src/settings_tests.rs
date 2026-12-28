use super::*;

#[test]
fn settings_blank_fields_follow_javascript_whitespace() {
    let mut settings = overlay_test_settings();
    settings.server_url = "\u{feff}".into();
    assert_eq!(
        validate_overlay_settings(settings.clone()),
        Err("overlay settings field `serverUrl` must not be blank".into())
    );
    settings.server_url = "\u{85}".into();
    assert_eq!(validate_overlay_settings(settings.clone()), Ok(settings));
}

#[test]
fn overlay_settings_filename_is_jsonc() {
    assert_eq!(overlay_settings_filename(), "overlay.jsonc");
}

pub(crate) fn overlay_test_settings() -> OverlaySettings {
    OverlaySettings {
        server_url: "http://127.0.0.1:7878".to_string(),
        auto_server: false,
        password: "secret".to_string(),
        username: "opencorvus".to_string(),
        init_git: true,
        sidebar_collapsed: true,
        sidebar_width: Some(280),
        right_dock_width: Some(420),
        work_ledger_organization: "by-project".to_string(),
        work_ledger_sort: "updated".to_string(),
        zoom: 1.25,
        theme: "dark".to_string(),
        locale: NativeLocale::ZhCn,
        directory: Some("C:/repo".to_string()),
        project_editor: "cursor".to_string(),
        workspace_task_id: Some("tsk_settings".to_string()),
        workspace_directory: Some("C:/repo/workspace".to_string()),
        desktop_notifications: false,
        last_selected_model: Some("openai/gpt-5".to_string()),
        last_selected_variant: Some("high".to_string()),
        project_composer_intents: None,
    }
}

#[test]
fn external_save_requires_retirement_and_preserves_the_managed_document_on_refusal() {
    use crate::{
        contracts::LOCAL_SERVER_HOST,
        process_http::tests::{http_response, respond_once},
        supervisor::tests::with_live_child,
    };
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(overlay_settings_filename());
    let listener = std::net::TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(
        listener.local_addr().unwrap().port(),
        |server, info, launch| {
            let mut managed = overlay_test_settings();
            managed.auto_server = true;
            managed.server_url = info.url.clone();
            save_overlay_settings(&path, managed.clone()).unwrap();
            let ready = ManagedServerOutcome::Ready(info);
            server.record_attempt(&ready).unwrap();
            let mut external = managed.clone();
            external.server_url = "https://remote.invalid".into();
            external.auto_server = false;
            let save = |payload| {
                mutate_overlay_settings(
                    &path,
                    OverlaySettingsMutation {
                        payload,
                        fields: vec!["serverUrl".to_owned()],
                        project_composer_intent: None,
                    },
                    server,
                    || Err("unexpected recovery".into()),
                )
            };
            let mut zero = external.clone();
            zero.server_url = "http://localhost:0".into();
            assert_eq!(
                save(zero).unwrap_err(),
                "[ServerBaseUrlError:invalid_port] Server URL port must be positive."
            );
            assert_eq!(load_overlay_settings(&path), Ok(Some(managed.clone())));
            assert_eq!(server.current_outcome(), Ok(ready.clone()));
            let shutdown = respond_once(listener, http_response("409 Conflict", r#"{"ok":false}"#));
            assert_eq!(
                save(external.clone()).unwrap_err(),
                "shutdown refused: HTTP 409: supervisor occurrence identity mismatch"
            );
            shutdown.join().unwrap();
            assert_eq!(load_overlay_settings(&path), Ok(Some(managed)));
            assert_eq!(server.current_outcome(), Ok(ready));
            let settlement = serde_json::json!({
                "schema_version": 1, "process_occurrence_id": launch.id,
                "source": "internal-restart", "reason": "completed",
                "requested_at_ms": launch.started_at_ms, "phase": "settled",
            });
            fs::write(&launch.shutdown_request_path, settlement.to_string()).unwrap();
            crate::supervisor::tests::exit_live_child(server);
            assert_eq!(save(external.clone()), Ok(external.clone()));
            assert_eq!(load_overlay_settings(&path), Ok(Some(external)));
            assert_eq!(server.current_outcome(), Ok(ManagedServerOutcome::External));
            let evidence: serde_json::Value =
                serde_json::from_slice(&fs::read(&launch.path).unwrap()).unwrap();
            assert_eq!(evidence["state"], "graceful_exit");
        },
    );
}

#[test]
fn disk_locale_upgrade_preserves_the_complete_document_and_other_migrations() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(overlay_settings_filename());
    for (legacy, locale) in [("en", NativeLocale::EnUs), ("zh", NativeLocale::ZhCn)] {
        let mut expected = overlay_test_settings();
        expected.locale = locale;
        expected.theme = "light".into();
        let mut document = serde_json::to_value(&expected).unwrap();
        document["locale"] = legacy.into();
        assert!(serde_json::from_value::<OverlaySettings>(document.clone())
            .unwrap_err()
            .to_string()
            .contains("unknown variant"));
        document["theme"] = "ivory".into();
        document["preferredProjectEditor"] = "cursor".into();
        fs::write(&path, document.to_string()).unwrap();
        assert_eq!(load_overlay_settings(&path), Ok(Some(expected.clone())));
        let durable = fs::read_to_string(&path).unwrap();
        assert_eq!(parse_overlay_settings_text(&durable), Ok((expected, false)));
    }
}

#[test]
fn unsupported_locales_return_the_canonical_vocabulary_error() {
    for locale in ["en-GB", "zh-TW", "en-US ", "EN", "fr", ""] {
        let mut document = serde_json::to_value(overlay_test_settings()).unwrap();
        document["locale"] = locale.into();
        let error = parse_overlay_settings_text(&document.to_string()).unwrap_err();
        assert_eq!(
            error,
            format!("unknown variant `{locale}`, expected `en-US` or `zh-CN`")
        );
    }
}

#[test]
fn field_mutations_commit_the_locked_document_and_merge_project_keys() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(overlay_settings_filename());
    let baseline = overlay_test_settings();
    let mut latest = baseline.clone();
    latest.locale = NativeLocale::EnUs;
    latest.username = "updated".into();
    save_overlay_settings(&path, latest.clone()).unwrap();
    let commit = |payload, field: &str, intent| {
        mutate_overlay_settings(
            &path,
            OverlaySettingsMutation {
                payload,
                fields: vec![field.to_string()],
                project_composer_intent: intent,
            },
            &Server::default(),
            || Err("unexpected recovery".into()),
        )
    };
    let mut selection = latest.clone();
    selection.last_selected_variant = Some("low".into());
    latest.last_selected_variant = Some("low".into());
    assert_eq!(
        commit(selection, "lastSelectedVariant", None),
        Ok(latest.clone())
    );
    let mut layout = baseline.clone();
    layout.sidebar_width = None;
    latest.sidebar_width = None;
    assert_eq!(commit(layout, "sidebarWidth", None), Ok(latest.clone()));
    assert_eq!(
        commit(baseline.clone(), "workspaceTaskID", None),
        Err("settings.concurrent_connection_changed".into())
    );
    for directory in [
        "C:/repo",
        "D:/other",
        r"\\?\UNC\server\one\..\repo",
        r"\\?\UNC\server\two\..\repo",
        "//?/unc/SERVER/one/sub/../REPO",
        "C:/repo\u{85}",
        "c:/one/../REPO/\u{feff}",
    ] {
        let mut payload = baseline.clone();
        let intent = ProjectComposerIntent {
            directory: directory.into(),
            server_url: if directory.ends_with('\u{feff}') {
                format!("\u{feff}{}", baseline.server_url)
            } else {
                baseline.server_url.clone()
            },
            product_pillar: "code".into(),
            conversation_target: "chat".into(),
        };
        payload.project_composer_intents = Some(vec![intent.clone()]);
        latest = commit(payload, "projectComposerIntents", Some(intent)).unwrap();
    }
    assert_eq!(
        latest
            .project_composer_intents
            .as_ref()
            .unwrap()
            .iter()
            .map(|e| e.directory.as_str())
            .collect::<Vec<_>>(),
        [
            "D:/other",
            r"\\?\UNC\server\two\..\repo",
            "//?/unc/SERVER/one/sub/../REPO",
            "C:/repo\u{85}",
            "c:/one/../REPO/\u{feff}"
        ]
    );
    assert_eq!(latest.locale, NativeLocale::EnUs);
    assert_eq!(load_overlay_settings(&path), Ok(Some(latest)));
}

#[test]
fn v3_migrates_complete_legacy_settings_atomically_and_keeps_the_active_editor() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join(overlay_settings_filename());
    let mut expected = overlay_test_settings();
    expected.project_editor = "cursor".into();
    expected.project_composer_intents = Some(vec![ProjectComposerIntent {
        server_url: expected.server_url.clone(),
        directory: "C:/工作".into(),
        product_pillar: "work".into(),
        conversation_target: "mission".into(),
    }]);
    let mut legacy = serde_json::to_value(&expected).unwrap();
    legacy["preferredProjectEditor"] = "pycharm".into();
    fs::write(&path, format!("// v2\n{legacy}")).unwrap();
    assert_eq!(load_overlay_settings(&path), Ok(Some(expected.clone())));
    let durable = fs::read_to_string(&path).unwrap();
    assert_eq!(durable, format_overlay_settings_text(&expected).unwrap());
    assert_eq!(parse_overlay_settings_text(&durable), Ok((expected, false)));
}

#[test]
fn overlay_settings_parser_accepts_complete_jsonc_settings() {
    let text = format_overlay_settings_text(&overlay_test_settings())
        .expect("test settings should serialize")
        .replacen('{', "{\n  // Desktop overlay settings.", 1);
    let parsed = parse_overlay_settings_text(&text).expect("overlay JSONC settings should parse");
    assert_eq!(parsed, (overlay_test_settings(), false));
}

#[test]
fn overlay_settings_writer_round_trips_empty_authentication_fields() {
    let directory = tempfile::tempdir().expect("settings test directory");
    let path = directory.path().join(overlay_settings_filename());
    let mut settings = overlay_test_settings();
    settings.username.clear();
    settings.password.clear();
    settings.server_url = "https://example.invalid/proxy/%E4%B8%AD/".to_string();
    assert_eq!(
        save_overlay_settings(&path, settings.clone()),
        Ok(settings.clone())
    );
    assert_eq!(
        parse_overlay_settings_text(&fs::read_to_string(&path).expect("read saved settings")),
        Ok((settings, false))
    );
}

#[test]
fn overlay_settings_operational_base_cases_use_real_writer() {
    #[derive(Deserialize)]
    struct Cases {
        schema: String,
        cases: Vec<Case>,
    }
    #[derive(Deserialize)]
    struct Case {
        id: String,
        input: String,
        expected: serde_json::Value,
    }
    let cases: Cases = serde_json::from_str(include_str!(
        "../../../../specs/artifacts/2026-10-05-server-base-url-contract/operational-base-cases.json"
    ))
    .expect("shared authored operational base cases");
    assert_eq!(cases.schema, "opencorvus.server-base-url-cases.v1");
    let directory = tempfile::tempdir().expect("settings golden directory");
    let path = directory.path().join(overlay_settings_filename());
    let baseline = overlay_test_settings();
    for case in cases.cases {
        assert_eq!(
            save_overlay_settings(&path, baseline.clone()),
            Ok(baseline.clone())
        );
        let mut submitted = baseline.clone();
        submitted.server_url = case.input.clone();
        let expected_saved = if let Some(url) = case.expected["url"].as_str() {
            assert_eq!(
                parse_overlay_server_base_url(&case.input).map(|value| value.to_string()),
                Ok(url.to_string()),
                "{}: mature parser output",
                case.id
            );
            assert_eq!(
                save_overlay_settings(&path, submitted.clone()),
                Ok(submitted.clone()),
                "{}",
                case.id
            );
            submitted
        } else {
            let reason = case.expected["reason"].as_str().expect("authored reason");
            let message = case.expected["message"]
                .as_str()
                .expect("authored safe message");
            let error = format!("[ServerBaseUrlError:{reason}] {message}");
            assert_eq!(
                parse_overlay_server_base_url(&case.input),
                Err(error.clone()),
                "{}",
                case.id
            );
            let save_error = if case.input.trim().is_empty() {
                "overlay settings field `serverUrl` must not be blank".to_string()
            } else {
                error
            };
            assert_eq!(
                save_overlay_settings(&path, submitted),
                Err(save_error),
                "{}",
                case.id
            );
            baseline.clone()
        };
        assert_eq!(
            parse_overlay_settings_text(
                &fs::read_to_string(&path).expect("read actual saved file")
            ),
            Ok((expected_saved, false)),
            "{}: complete durable document",
            case.id
        );
    }
}

#[test]
fn overlay_settings_structurally_invalid_legacy_file_reports_current_error() {
    let directory = tempfile::tempdir().expect("legacy settings directory");
    let path = directory.path().join(overlay_settings_filename());
    let mut settings = overlay_test_settings();
    settings.zoom = 2.0;
    fs::write(
        &path,
        format_overlay_settings_text(&settings).expect("legacy settings text"),
    )
    .expect("seed structurally invalid old settings");
    assert_eq!(
        parse_overlay_settings_text(&fs::read_to_string(&path).expect("read old settings")),
        Err("overlay settings zoom must be finite and between 0.8 and 1.6".to_string())
    );
}

#[test]
fn overlay_settings_legacy_address_is_readable_and_correctable_through_writer() {
    let directory = tempfile::tempdir().expect("settings test directory");
    let path = directory.path().join(overlay_settings_filename());
    let mut legacy = overlay_test_settings();
    legacy.server_url = "not a url".to_string();
    legacy.theme = "dark".to_string();
    legacy.project_composer_intents = Some(vec![ProjectComposerIntent {
        server_url: "historical invalid address".to_string(),
        directory: "C:/owned-legacy-project".to_string(),
        product_pillar: "work".to_string(),
        conversation_target: "mission".to_string(),
    }]);
    fs::write(
        &path,
        format_overlay_settings_text(&legacy).expect("legacy document"),
    )
    .expect("seed old settings file");
    let (loaded, _) =
        parse_overlay_settings_text(&fs::read_to_string(&path).expect("read old file"))
            .expect("structurally valid legacy settings remain readable");
    assert_eq!(loaded, legacy);
    assert_eq!(
        save_overlay_settings(&path, loaded.clone()),
        Err("[ServerBaseUrlError:malformed] Server URL is not a valid absolute URL.".to_string())
    );
    assert_eq!(
        parse_overlay_settings_text(&fs::read_to_string(&path).expect("read retained legacy file")),
        Ok((legacy, false))
    );
    let mut corrected = loaded;
    corrected.server_url = "http://[::1]:17882/owned/prefix/".to_string();
    assert_eq!(
        save_overlay_settings(&path, corrected.clone()),
        Ok(corrected.clone())
    );
    assert_eq!(
        parse_overlay_settings_text(&fs::read_to_string(&path).expect("read corrected file")),
        Ok((corrected, false))
    );
}

#[test]
fn overlay_settings_project_composer_intents_round_trip() {
    let mut settings = overlay_test_settings();
    settings.project_composer_intents = Some(vec![
        ProjectComposerIntent {
            server_url: "http://127.0.0.1:7878".to_string(),
            directory: "C:/project-a".to_string(),
            product_pillar: "work".to_string(),
            conversation_target: "chat".to_string(),
        },
        ProjectComposerIntent {
            server_url: "http://127.0.0.1:7878".to_string(),
            directory: "C:/project-b".to_string(),
            product_pillar: "code".to_string(),
            conversation_target: "mission".to_string(),
        },
    ]);
    let text = format_overlay_settings_text(&settings).expect("serialize project preferences");
    assert_eq!(
        parse_overlay_settings_text(&text).expect("parse project preferences"),
        (settings.clone(), false)
    );
    // Saving settings applies private permissions to the parent directory.
    let directory = tempfile::tempdir().expect("composer settings test directory");
    let path = directory.path().join("composer-settings.jsonc");
    write_overlay_settings_text(&path, &text).expect("persist project preferences");
    let (restored, _) =
        parse_overlay_settings_text(&fs::read_to_string(&path).expect("read project preferences"))
            .expect("restore project preferences");
    assert_eq!(
        restored.project_composer_intents,
        settings.project_composer_intents
    );
}

#[test]
fn overlay_settings_project_composer_intents_invalid_mode_has_explicit_error() {
    let mut settings = overlay_test_settings();
    settings.project_composer_intents = Some(vec![ProjectComposerIntent {
        server_url: "http://127.0.0.1:7878".to_string(),
        directory: "C:/project".to_string(),
        product_pillar: "invalid".to_string(),
        conversation_target: "chat".to_string(),
    }]);
    assert_eq!(
        validate_overlay_settings(settings).expect_err("invalid product mode"),
        "overlay settings projectComposerIntents entry is invalid"
    );
}

#[test]
fn overlay_settings_unknown_theme_returns_a_validation_error_with_original_document_intact() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(overlay_settings_filename());
    let mut saved = overlay_test_settings();
    saved.theme = " sage ".into();
    let text = format_overlay_settings_text(&saved).unwrap();
    fs::write(&path, &text).unwrap();
    assert_eq!(
        load_overlay_settings(&path),
        Err("overlay settings theme is invalid".into())
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), text);
    saved.theme = "ivory".into();
    assert_eq!(
        save_overlay_settings(&path, saved),
        Err("overlay settings theme is invalid".into())
    );
}

#[test]
fn overlay_settings_round_trips_supported_themes() {
    for theme in ["light", "dark", "system"] {
        let mut settings = overlay_test_settings();
        settings.theme = theme.to_string();
        let text = format_overlay_settings_text(&settings).expect("palette settings serialize");
        let parsed = parse_overlay_settings_text(&text).expect("palette settings parse");
        assert_eq!(parsed, (settings, false));
    }
}

#[test]
fn overlay_settings_saved_text_round_trips_through_jsonc_parser() {
    let settings = overlay_test_settings();

    let text = format_overlay_settings_text(&settings).expect("settings should serialize");
    let parsed = parse_overlay_settings_text(&text).expect("serialized settings should parse");

    assert_eq!(parsed, (settings, false));
    let object = serde_json::from_str::<serde_json::Value>(&text)
        .expect("serialized settings should be JSON")
        .as_object()
        .expect("serialized settings should be an object")
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(
        object,
        vec![
            "autoServer",
            "desktopNotifications",
            "directory",
            "initGit",
            "lastSelectedModel",
            "lastSelectedVariant",
            "locale",
            "password",
            "projectEditor",
            "rightDockWidth",
            "serverUrl",
            "sidebarCollapsed",
            "sidebarWidth",
            "theme",
            "username",
            "workLedgerOrganization",
            "workLedgerSort",
            "workspaceDirectory",
            "workspaceTaskID",
            "zoom",
        ]
    );
}

#[test]
fn overlay_settings_parser_reports_unknown_field_errors() {
    for (field, retired_value) in [
        ("executor", serde_json::json!("opencorvus")),
        ("sectionsWidth", serde_json::json!(320)),
    ] {
        let mut value = serde_json::to_value(overlay_test_settings()).expect("test settings value");
        value[field] = retired_value;
        let error = parse_overlay_settings_text(&value.to_string())
            .expect_err("retired settings fields must not be ignored");
        assert!(
            error.contains(&format!("unknown field `{field}`")),
            "{error}"
        );
    }
}

#[test]
fn overlay_settings_parser_reports_required_type_and_value_errors() {
    let baseline = serde_json::to_value(overlay_test_settings()).expect("test settings value");
    for required in [
        "serverUrl",
        "autoServer",
        "password",
        "username",
        "projectEditor",
        "initGit",
        "sidebarCollapsed",
        "workLedgerOrganization",
        "workLedgerSort",
        "zoom",
        "theme",
        "locale",
        "desktopNotifications",
    ] {
        let mut value = baseline.clone();
        value
            .as_object_mut()
            .expect("settings object")
            .remove(required);
        let error =
            parse_overlay_settings_text(&value.to_string()).expect_err("required field error");
        assert!(
            error.contains(&format!("missing field `{required}`")),
            "{error}"
        );
    }
    for (optional, expected) in [
        ("sidebarWidth", "invalid type: null, expected u64"),
        ("rightDockWidth", "invalid type: null, expected u64"),
        ("directory", "invalid type: null, expected a string"),
        ("workspaceTaskID", "invalid type: null, expected a string"),
        (
            "workspaceDirectory",
            "invalid type: null, expected a string",
        ),
    ] {
        let mut value = baseline.clone();
        value[optional] = serde_json::Value::Null;
        let error =
            parse_overlay_settings_text(&value.to_string()).expect_err("explicit null type error");
        assert_eq!(error, expected, "{optional}");
    }
    for (field, invalid, expected) in [
        (
            "projectEditor",
            serde_json::json!("unknown"),
            "overlay settings field `projectEditor` contains an invalid editor id",
        ),
        (
            "zoom",
            serde_json::json!(2.0),
            "overlay settings zoom must be finite and between 0.8 and 1.6",
        ),
        (
            "sidebarWidth",
            serde_json::json!(0),
            "overlay settings field `sidebarWidth` must be a positive unsigned 32-bit integer",
        ),
        (
            "sidebarWidth",
            serde_json::json!(4_294_967_296_u64),
            "overlay settings field `sidebarWidth` must be a positive unsigned 32-bit integer",
        ),
        (
            "theme",
            serde_json::json!("garbage"),
            "overlay settings theme is invalid",
        ),
        (
            "workLedgerOrganization",
            serde_json::json!("folders"),
            "overlay settings workLedgerOrganization is invalid",
        ),
        (
            "workLedgerSort",
            serde_json::json!("alphabetical"),
            "overlay settings workLedgerSort is invalid",
        ),
        (
            "workspaceTaskID",
            serde_json::json!("   "),
            "overlay settings field `workspaceTaskID` must not be blank",
        ),
    ] {
        let mut value = baseline.clone();
        value[field] = invalid;
        assert_eq!(
            parse_overlay_settings_text(&value.to_string()),
            Err(expected.to_string())
        );
    }
}

#[test]
fn overlay_settings_atomic_write_failure_preserves_confirmed_file() {
    let directory = tempfile::tempdir().expect("settings test directory");
    let path = directory.path().join("overlay.jsonc");
    fs::write(&path, "confirmed settings").expect("confirmed file");

    let error = write_overlay_settings_text_with(
        &path,
        "replacement settings",
        |file, bytes| {
            file.write_all(&bytes[..4])?;
            Err(std::io::Error::other("injected write failure"))
        },
        || Ok(()),
    )
    .expect_err("injected write failure must be visible");

    assert!(error.contains("injected write failure"), "{error}");
    assert_eq!(
        fs::read_to_string(&path).expect("confirmed file should remain readable"),
        "confirmed settings"
    );
}

#[cfg(windows)]
#[test]
fn failed_replace_after_retirement_reconciles_confirmed_managed_settings() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(overlay_settings_filename());
    crate::supervisor::tests::with_live_child(44287, |server, info, _| {
        let mut managed = overlay_test_settings();
        managed.auto_server = true;
        save_overlay_settings(&path, managed.clone()).unwrap();
        server
            .record_attempt(&ManagedServerOutcome::Ready(info))
            .unwrap();
        crate::supervisor::tests::exit_live_child(server);
        let mut external = managed.clone();
        external.auto_server = false;
        let _lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        let error = mutate_overlay_settings(
            &path,
            OverlaySettingsMutation {
                payload: external,
                fields: vec!["autoServer".into()],
                project_composer_intent: None,
            },
            server,
            || {
                assert_eq!(load_overlay_settings(&path)?, Some(managed));
                Err("recovery diagnostic".into())
            },
        )
        .unwrap_err();
        assert!(error.starts_with("[settings_replace_failed]"), "{error}");
        assert!(
            error.ends_with("managed recovery failed: recovery diagnostic"),
            "{error}"
        );
    });
}
