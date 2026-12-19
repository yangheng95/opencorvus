use crate::contracts::deserialize_present_value;
use crate::paths::overlay_runtime_paths;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Runtime};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OverlaySettings {
    pub(crate) server_url: String,
    pub(crate) auto_server: bool,
    password: String,
    pub(crate) username: String,
    init_git: bool,
    sidebar_collapsed: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present_value"
    )]
    sidebar_width: Option<u64>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present_value"
    )]
    right_dock_width: Option<u64>,
    work_ledger_organization: String,
    work_ledger_sort: String,
    zoom: f64,
    pub(crate) theme: String,
    pub(crate) locale: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present_value"
    )]
    directory: Option<String>,
    project_editor: String,
    #[serde(
        rename = "workspaceTaskID",
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present_value"
    )]
    workspace_task_id: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present_value"
    )]
    workspace_directory: Option<String>,
    desktop_notifications: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present_value"
    )]
    last_selected_model: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_present_value"
    )]
    pub(crate) project_composer_intents: Option<Vec<ProjectComposerIntent>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProjectComposerIntent {
    pub(crate) server_url: String,
    pub(crate) directory: String,
    pub(crate) product_pillar: String,
    pub(crate) conversation_target: String,
}

pub(crate) fn overlay_settings_filename() -> &'static str {
    "overlay.jsonc"
}

fn validate_overlay_settings(settings: OverlaySettings) -> Result<OverlaySettings, String> {
    if let Some(entries) = &settings.project_composer_intents {
        for entry in entries {
            if entry.server_url.trim().is_empty()
                || entry.directory.trim().is_empty()
                || !["code", "work"].contains(&entry.product_pillar.as_str())
                || !["chat", "mission"].contains(&entry.conversation_target.as_str())
            {
                return Err("overlay settings projectComposerIntents entry is invalid".to_string());
            }
        }
    }
    for (name, value) in [
        ("serverUrl", settings.server_url.as_str()),
        ("theme", settings.theme.as_str()),
        ("locale", settings.locale.as_str()),
    ] {
        if value.trim().is_empty() {
            return Err(format!("overlay settings field `{name}` must not be blank"));
        }
    }
    if !["dark", "light", "system"].contains(&settings.theme.as_str()) {
        return Err("overlay settings theme is invalid".to_string());
    }
    if !["by-project", "one-list"].contains(&settings.work_ledger_organization.as_str()) {
        return Err("overlay settings workLedgerOrganization is invalid".to_string());
    }
    if !["priority", "updated", "manual"].contains(&settings.work_ledger_sort.as_str()) {
        return Err("overlay settings workLedgerSort is invalid".to_string());
    }
    if !["vscode", "pycharm", "webstorm", "intellij", "cursor"]
        .contains(&settings.project_editor.as_str())
    {
        return Err("overlay settings field `projectEditor` contains an invalid editor id".into());
    }
    if !settings.zoom.is_finite() || !(0.8..=1.6).contains(&settings.zoom) {
        return Err("overlay settings zoom must be finite and between 0.8 and 1.6".to_string());
    }
    for (name, value) in [
        ("sidebarWidth", settings.sidebar_width),
        ("rightDockWidth", settings.right_dock_width),
    ] {
        if value.is_some_and(|width| !(1..=u32::MAX as u64).contains(&width)) {
            return Err(format!(
                "overlay settings field `{name}` must be a positive unsigned 32-bit integer"
            ));
        }
    }
    for (name, value) in [
        ("directory", settings.directory.as_deref()),
        ("workspaceTaskID", settings.workspace_task_id.as_deref()),
        ("lastSelectedModel", settings.last_selected_model.as_deref()),
        (
            "workspaceDirectory",
            settings.workspace_directory.as_deref(),
        ),
    ] {
        if value.is_some_and(|candidate| candidate.trim().is_empty()) {
            return Err(format!("overlay settings field `{name}` must not be blank"));
        }
    }
    Ok(settings)
}

pub(crate) fn parse_overlay_settings_text(text: &str) -> Result<(OverlaySettings, bool), String> {
    // v3 is identified by the document shape. Migrate only historical disk input;
    // native saves deserialize directly into the strict current schema.
    let mut document: serde_json::Value = json5::from_str(text).map_err(|err| err.to_string())?;
    let upgraded_editor = document
        .as_object_mut()
        .and_then(|fields| fields.remove("preferredProjectEditor"))
        .is_some();
    let mut settings: OverlaySettings =
        serde_json::from_value(document).map_err(|err| err.to_string())?;
    let replacement = match settings.theme.as_str() {
        "vscode-dark" | "graphite-violet" => Some("dark"),
        "ivory" | "sage" | "mist-blue" => Some("light"),
        _ => None,
    };
    if let Some(theme) = replacement {
        settings.theme = theme.to_owned();
    }
    Ok((
        validate_overlay_settings(settings)?,
        upgraded_editor || replacement.is_some(),
    ))
}

pub(crate) fn format_overlay_settings_text(settings: &OverlaySettings) -> Result<String, String> {
    serde_json::to_string_pretty(settings).map_err(|err| err.to_string())
}

fn parse_overlay_server_base_url(value: &str) -> Result<tauri::Url, String> {
    let failure = |reason: &str, message: &str| format!("[ServerBaseUrlError:{reason}] {message}");
    let url = tauri::Url::parse(value.trim())
        .map_err(|_| failure("malformed", "Server URL is not a valid absolute URL."))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(failure(
            "unsupported_protocol",
            "Server URL must use HTTP or HTTPS.",
        ));
    }
    if url.query().is_some() {
        return Err(failure("query", "Server URL must not include a query."));
    }
    if url.fragment().is_some() {
        return Err(failure(
            "fragment",
            "Server URL must not include a fragment.",
        ));
    }
    if !url.username().is_empty() || url.password().is_some_and(|password| !password.is_empty()) {
        return Err(failure(
            "user_info",
            "Use the username and password fields instead of credentials in the server URL.",
        ));
    }
    Ok(url)
}

fn write_overlay_settings_text_with<F>(path: &Path, text: &str, write: F) -> Result<(), String>
where
    F: FnOnce(&mut fs::File, &[u8]) -> std::io::Result<()>,
{
    let parent = path
        .parent()
        .ok_or_else(|| "overlay settings path has no parent directory".to_string())?;
    fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|err| err.to_string())?;
    write(temporary.as_file_mut(), text.as_bytes()).map_err(|err| err.to_string())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|err| err.to_string())?;
    temporary
        .persist(path)
        .map_err(|err| err.error.to_string())?;
    Ok(())
}

fn write_overlay_settings_text(path: &Path, text: &str) -> Result<(), String> {
    write_overlay_settings_text_with(path, text, |file, bytes| file.write_all(bytes))
}

// Keep a migration's read / validate / replace atomic with respect to native saves.
static OVERLAY_SETTINGS_IO: Mutex<()> = Mutex::new(());

pub(crate) fn load_overlay_settings(path: &Path) -> Result<Option<OverlaySettings>, String> {
    let _guard = OVERLAY_SETTINGS_IO.lock().unwrap();
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(format!(
                "cannot read overlay settings {}: {err}",
                path.display()
            ))
        }
    };
    let (settings, migrated) = parse_overlay_settings_text(&text)?;
    if migrated {
        // A historical address can still require correction in Network settings.
        // This upgrade preserves all active preferences, including the address.
        let permissions = fs::metadata(path)
            .map_err(|err| format!("cannot inspect overlay settings {}: {err}", path.display()))?
            .permissions();
        if permissions.readonly() {
            return Err(format!(
                "cannot persist overlay settings migration at {}: file is read-only",
                path.display()
            ));
        }
        let canonical = format_overlay_settings_text(&settings)?;
        write_overlay_settings_text(path, &canonical).map_err(|err| {
            format!(
                "cannot persist overlay settings migration at {}: {err}",
                path.display()
            )
        })?;
    }
    Ok(Some(settings))
}

pub(crate) fn save_overlay_settings(
    path: &Path,
    settings: OverlaySettings,
) -> Result<bool, String> {
    let settings = validate_overlay_settings(settings)?;
    parse_overlay_server_base_url(&settings.server_url)?;
    let text = format_overlay_settings_text(&settings)?;
    let _guard = OVERLAY_SETTINGS_IO.lock().unwrap();
    write_overlay_settings_text(path, &text)?;
    Ok(true)
}

pub(crate) fn overlay_settings_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    overlay_runtime_paths(app).map(|paths| paths.config_dir.join(overlay_settings_filename()))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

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
            locale: "zh-CN".to_string(),
            directory: Some("C:/repo".to_string()),
            project_editor: "cursor".to_string(),
            workspace_task_id: Some("tsk_settings".to_string()),
            workspace_directory: Some("C:/repo/workspace".to_string()),
            desktop_notifications: false,
            last_selected_model: Some("openai/gpt-5".to_string()),
            project_composer_intents: None,
        }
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
        let parsed =
            parse_overlay_settings_text(&text).expect("overlay JSONC settings should parse");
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
        assert_eq!(save_overlay_settings(&path, settings.clone()), Ok(true));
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
            assert_eq!(save_overlay_settings(&path, baseline.clone()), Ok(true));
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
                    Ok(true),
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
            Err(
                "[ServerBaseUrlError:malformed] Server URL is not a valid absolute URL."
                    .to_string()
            )
        );
        assert_eq!(
            parse_overlay_settings_text(
                &fs::read_to_string(&path).expect("read retained legacy file")
            ),
            Ok((legacy, false))
        );
        let mut corrected = loaded;
        corrected.server_url = "http://[::1]:17882/owned/prefix/".to_string();
        assert_eq!(save_overlay_settings(&path, corrected.clone()), Ok(true));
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
        let path = std::env::temp_dir().join(format!(
            "opencorvus-composer-settings-{}.jsonc",
            std::process::id()
        ));
        write_overlay_settings_text(&path, &text).expect("persist project preferences");
        let (restored, _) = parse_overlay_settings_text(
            &fs::read_to_string(&path).expect("read project preferences"),
        )
        .expect("restore project preferences");
        assert_eq!(
            restored.project_composer_intents,
            settings.project_composer_intents
        );
        fs::remove_file(path).expect("remove test preferences");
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
            let mut value =
                serde_json::to_value(overlay_test_settings()).expect("test settings value");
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
            let error = parse_overlay_settings_text(&value.to_string())
                .expect_err("explicit null type error");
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

        let error =
            write_overlay_settings_text_with(&path, "replacement settings", |file, bytes| {
                file.write_all(&bytes[..4])?;
                Err(std::io::Error::other("injected write failure"))
            })
            .expect_err("injected write failure must be visible");

        assert!(error.contains("injected write failure"), "{error}");
        assert_eq!(
            fs::read_to_string(&path).expect("confirmed file should remain readable"),
            "confirmed settings"
        );
    }
}
