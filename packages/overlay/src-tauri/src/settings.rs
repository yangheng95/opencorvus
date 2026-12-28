use crate::contracts::{deserialize_present_value, ManagedServerOutcome, NativeLocale};
use crate::paths::overlay_runtime_paths;
use crate::paths::path_space;
use crate::supervisor::Server;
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
    pub(crate) locale: NativeLocale,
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
    last_selected_variant: Option<String>,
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
            if entry.server_url.trim_matches(path_space).is_empty()
                || entry.directory.trim_matches(path_space).is_empty()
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
    ] {
        if value.trim_matches(path_space).is_empty() {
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
            "lastSelectedVariant",
            settings.last_selected_variant.as_deref(),
        ),
        (
            "workspaceDirectory",
            settings.workspace_directory.as_deref(),
        ),
    ] {
        if value.is_some_and(|candidate| candidate.trim_matches(path_space).is_empty()) {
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
    let legacy_locale = match document.get("locale").and_then(serde_json::Value::as_str) {
        Some("en") => Some(NativeLocale::EnUs),
        Some("zh") => Some(NativeLocale::ZhCn),
        _ => None,
    };
    if let Some(locale) = legacy_locale {
        document["locale"] = serde_json::json!(locale);
    }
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
        upgraded_editor || replacement.is_some() || legacy_locale.is_some(),
    ))
}

pub(crate) fn format_overlay_settings_text(settings: &OverlaySettings) -> Result<String, String> {
    serde_json::to_string_pretty(settings).map_err(|err| err.to_string())
}

fn parse_overlay_server_base_url(value: &str) -> Result<tauri::Url, String> {
    let failure = |reason: &str, message: &str| format!("[ServerBaseUrlError:{reason}] {message}");
    let url = tauri::Url::parse(value.trim_matches(path_space))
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
    if url.port() == Some(0) {
        return Err(failure("invalid_port", "Server URL port must be positive."));
    }
    Ok(url)
}

fn write_overlay_settings_text_with<F>(
    path: &Path,
    text: &str,
    write: F,
    before_replace: impl FnOnce() -> Result<(), String>,
) -> Result<(), String>
where
    F: FnOnce(&mut fs::File, &[u8]) -> std::io::Result<()>,
{
    let parent = path
        .parent()
        .ok_or_else(|| "overlay settings path has no parent directory".to_string())?;
    crate::paths::ensure_private_dir(parent).map_err(|err| err.to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|err| err.to_string())?;
    write(temporary.as_file_mut(), text.as_bytes()).map_err(|err| err.to_string())?;
    crate::paths::harden_private_file(temporary.path()).map_err(|err| err.to_string())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|err| err.to_string())?;
    before_replace()?;
    temporary
        .persist(path)
        .map_err(|err| err.error.to_string())?;
    Ok(())
}

fn write_overlay_settings_text(path: &Path, text: &str) -> Result<(), String> {
    write_overlay_settings_text_with(path, text, |file, bytes| file.write_all(bytes), || Ok(()))
}

// Keep a migration's read / validate / replace atomic with respect to native saves.
static OVERLAY_SETTINGS_IO: Mutex<()> = Mutex::new(());

pub(crate) fn load_overlay_settings(path: &Path) -> Result<Option<OverlaySettings>, String> {
    let _guard = crate::lock_state(&OVERLAY_SETTINGS_IO, "overlay settings")?;
    read_settings_locked(path)
}

fn read_settings_locked(path: &Path) -> Result<Option<OverlaySettings>, String> {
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OverlaySettingsMutation {
    payload: OverlaySettings,
    fields: Vec<String>,
    project_composer_intent: Option<ProjectComposerIntent>,
}

// Project keys use the server path's syntax even for a remote project.
fn project_key(intent: &ProjectComposerIntent) -> (&str, String) {
    let path = intent.directory.trim_matches(path_space);
    let drive = path.as_bytes().get(1) == Some(&b':') && path.as_bytes()[0].is_ascii_alphabetic();
    let unc = path.starts_with(r"\\") && !path.starts_with(r"\\\")
        || path.starts_with("//") && !path.starts_with("///");
    let windows = drive || unc;
    let path = if windows {
        path.replace('\\', "/").to_lowercase()
    } else {
        path.to_owned()
    };
    let (prefix, rest) = if drive {
        path.split_at(2)
    } else {
        ("", path.as_str())
    };
    let absolute = rest.starts_with('/');
    let mut segments = Vec::new();
    let protected = if path.starts_with("//?/unc/") {
        4
    } else if unc {
        2
    } else {
        0
    };
    for part in rest.split('/') {
        match part {
            "" | "." => {}
            ".." if segments.len() > protected && segments.last() != Some(&"..") => {
                segments.pop();
            }
            ".." if absolute => {}
            _ => segments.push(part),
        }
    }
    let separator = if unc {
        "//"
    } else if absolute {
        "/"
    } else {
        ""
    };
    (
        intent
            .server_url
            .trim_matches(path_space)
            .trim_end_matches('/'),
        format!("{prefix}{separator}{}", segments.join("/")),
    )
}

pub(crate) fn mutate_overlay_settings(
    path: &Path,
    mutation: OverlaySettingsMutation,
    server: &Server,
    recover: impl FnOnce() -> Result<ManagedServerOutcome, String>,
) -> Result<OverlaySettings, String> {
    let OverlaySettingsMutation {
        payload,
        fields,
        project_composer_intent,
    } = mutation;
    let payload = validate_overlay_settings(payload)?;
    let requested = parse_overlay_server_base_url(&payload.server_url)?;
    let mut selected = fields
        .iter()
        .map(String::as_str)
        .collect::<std::collections::BTreeSet<_>>();
    if selected.is_empty() {
        return Err("settings.save requires an owned field".into());
    }
    if selected.remove("projectComposerIntents") != project_composer_intent.is_some() {
        return Err("A project composer setting requires its authored project intent".into());
    }
    // Lock in startup order. Credentials-only saves never own the mode.
    let external =
        !payload.auto_server && (selected.contains("serverUrl") || selected.contains("autoServer"));
    let _worker = external.then(|| server.worker.acquire()).transpose()?;
    let _guard = crate::lock_state(&OVERLAY_SETTINGS_IO, "overlay settings")?;
    let confirmed = read_settings_locked(path)?;
    let managed = confirmed
        .as_ref()
        .is_none_or(|settings| settings.auto_server);
    let mut next = confirmed.unwrap_or_else(|| payload.clone());
    const CONNECTION: [&str; 4] = ["serverUrl", "autoServer", "username", "password"];
    if selected.contains("serverUrl") {
        selected.extend(CONNECTION);
    } else {
        let workspace = [
            "directory",
            "workspaceTaskID",
            "workspaceDirectory",
            "lastSelectedModel",
            "lastSelectedVariant",
        ]
        .iter()
        .any(|field| selected.contains(field));
        let connection = CONNECTION.iter().any(|field| selected.contains(field));
        if (workspace && (next.username != payload.username || next.password != payload.password))
            || ((workspace || connection)
                && parse_overlay_server_base_url(&next.server_url)?
                    .as_str()
                    .trim_end_matches('/')
                    != requested.as_str().trim_end_matches('/'))
        {
            return Err("settings.concurrent_connection_changed".into());
        }
    }
    if let Some(intent) = project_composer_intent {
        if !payload
            .project_composer_intents
            .as_ref()
            .is_some_and(|entries| entries.contains(&intent))
        {
            return Err("Project composer intent does not match the settings payload".into());
        }
        let entries = next.project_composer_intents.get_or_insert_with(Vec::new);
        entries.retain(|entry| project_key(entry) != project_key(&intent));
        entries.push(intent);
    }
    for field in selected {
        match field {
            "serverUrl" => next.server_url = payload.server_url.clone(),
            "autoServer" => next.auto_server = payload.auto_server,
            "password" => next.password = payload.password.clone(),
            "username" => next.username = payload.username.clone(),
            "projectEditor" => next.project_editor = payload.project_editor.clone(),
            "initGit" => next.init_git = payload.init_git,
            "sidebarCollapsed" => next.sidebar_collapsed = payload.sidebar_collapsed,
            "sidebarWidth" => next.sidebar_width = payload.sidebar_width,
            "rightDockWidth" => next.right_dock_width = payload.right_dock_width,
            "workLedgerOrganization" => {
                next.work_ledger_organization = payload.work_ledger_organization.clone()
            }
            "workLedgerSort" => next.work_ledger_sort = payload.work_ledger_sort.clone(),
            "zoom" => next.zoom = payload.zoom,
            "theme" => next.theme = payload.theme.clone(),
            "locale" => next.locale = payload.locale,
            "directory" => next.directory = payload.directory.clone(),
            "workspaceTaskID" => next.workspace_task_id = payload.workspace_task_id.clone(),
            "workspaceDirectory" => next.workspace_directory = payload.workspace_directory.clone(),
            "desktopNotifications" => next.desktop_notifications = payload.desktop_notifications,
            "lastSelectedModel" => next.last_selected_model = payload.last_selected_model.clone(),
            "lastSelectedVariant" => {
                next.last_selected_variant = payload.last_selected_variant.clone()
            }
            _ => return Err(format!("Unknown overlay setting: {field}")),
        }
    }
    let next = validate_overlay_settings(next)?;
    // Stage and sync the new document first. A refused stop leaves both
    // the previous settings and the admitted child intact.
    let mut stopped = false;
    let result = write_overlay_settings_text_with(
        path,
        &format_overlay_settings_text(&next)?,
        |file, bytes| file.write_all(bytes),
        || {
            if external {
                let retirement = server.retire_for_external()?;
                stopped = retirement.retired && managed;
                retirement.outcome?;
            }
            Ok(())
        },
    );
    if let Err(error) = result {
        if !stopped {
            return Err(error);
        }
        // Recovery re-reads the retained document while we still own startup.
        drop(_guard);
        let detail = match recover() {
            Ok(ManagedServerOutcome::Ready(_)) => "managed backend restored".to_string(),
            Ok(ManagedServerOutcome::External) => {
                "confirmed external settings retained".to_string()
            }
            Ok(ManagedServerOutcome::Failed(failure)) => {
                format!("managed recovery failed: {}", failure.detail)
            }
            Err(detail) => format!("managed recovery failed: {detail}"),
        };
        return Err(format!("[settings_replace_failed] {error}; {detail}"));
    }
    if external {
        server.record_attempt(&ManagedServerOutcome::External)?;
    }
    Ok(next)
}

#[cfg(test)]
pub(crate) fn save_overlay_settings(
    path: &Path,
    payload: OverlaySettings,
) -> Result<OverlaySettings, String> {
    let fields = serde_json::to_value(&payload)
        .unwrap()
        .as_object()
        .unwrap()
        .keys()
        .filter(|key| key.as_str() != "projectComposerIntents")
        .cloned()
        .collect();
    mutate_overlay_settings(
        path,
        OverlaySettingsMutation {
            payload,
            fields,
            project_composer_intent: None,
        },
        &Server::default(),
        || Err("unexpected recovery".into()),
    )
}

pub(crate) fn overlay_settings_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    overlay_runtime_paths(app).map(|paths| paths.config_dir.join(overlay_settings_filename()))
}

#[test]
fn pending_terminal_evidence_recovers_the_retained_settings() {
    use crate::supervisor::tests::{exit_live_child, with_live_child};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(overlay_settings_filename());
    with_live_child(43319, |server, info, launch| {
        let mut managed = settings_tests::overlay_test_settings();
        managed.auto_server = true;
        save_overlay_settings(&path, managed.clone()).unwrap();
        server
            .record_attempt(&ManagedServerOutcome::Ready(info))
            .unwrap();
        fs::write(&launch.shutdown_request_path, "{").unwrap();
        exit_live_child(server);
        let mut external = managed.clone();
        external.auto_server = false;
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
                Err("recovery reached".into())
            },
        )
        .unwrap_err();
        assert!(error.contains("terminal_evidence_pending"), "{error}");
        assert!(
            error.ends_with("managed recovery failed: recovery reached"),
            "{error}"
        );
    });
}

#[cfg(test)]
#[path = "settings_tests.rs"]
pub(crate) mod settings_tests;
