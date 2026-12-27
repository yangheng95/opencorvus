use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};

pub(super) const BROWSER_PREVIEW_WEBVIEW_LABEL_PREFIX: &str = "browser-preview-live-webview-";

pub(super) fn browser_preview_webview_label(surface_id: &str) -> Result<String, String> {
    if surface_id.is_empty() {
        return Err("browser preview surface ID is required".to_string());
    }
    if surface_id.len() > 160
        || !surface_id
            .chars()
            .all(|value| value.is_ascii_alphanumeric() || matches!(value, '-' | '_' | ':'))
    {
        return Err("browser preview surface ID contains unsupported characters".to_string());
    }
    Ok(format!(
        "{BROWSER_PREVIEW_WEBVIEW_LABEL_PREFIX}{surface_id}"
    ))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct BrowserPreviewScopeOwner {
    pub(super) scope_key: String,
    pub(super) generation: u64,
}

impl BrowserPreviewScopeOwner {
    pub(super) fn guest_script(&self, template: &str) -> String {
        // u64 generations cross the JavaScript boundary as decimal strings.
        template.replace("__SCOPE_GENERATION__", &self.generation.to_string())
    }
}

#[derive(Default)]
pub(super) struct BrowserPreviewScopeState {
    pub(super) active: Option<BrowserPreviewScopeOwner>,
    pub(super) next_generation: u64,
    pub(super) mount_generation: Option<String>,
}

pub(super) static BROWSER_PREVIEW_SCOPES: OnceLock<
    Mutex<HashMap<String, Arc<Mutex<BrowserPreviewScopeState>>>>,
> = OnceLock::new();

pub(super) fn browser_preview_scope_state(
    surface_id: &str,
) -> Result<Arc<Mutex<BrowserPreviewScopeState>>, String> {
    BROWSER_PREVIEW_SCOPES
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|err| err.to_string())?
        .get(surface_id)
        .cloned()
        .ok_or_else(|| "browser preview has no active scope owner".to_string())
}

pub(super) fn admit_browser_preview_mount(
    surface_id: &str,
) -> Result<Arc<Mutex<BrowserPreviewScopeState>>, String> {
    let mut scopes = BROWSER_PREVIEW_SCOPES
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|err| err.to_string())?;
    Ok(scopes
        .entry(surface_id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(BrowserPreviewScopeState::default())))
        .clone())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct BrowserPreviewCallbackOwner {
    scope: BrowserPreviewScopeOwner,
    request_id: u64,
    expires_at: std::time::Instant,
}

pub(super) struct BrowserPreviewCallbackStore<T> {
    next_request_id: u64,
    pub(super) pending: Option<BrowserPreviewCallbackOwner>,
    completion: Option<(BrowserPreviewCallbackOwner, Result<T, String>)>,
}

impl<T> Default for BrowserPreviewCallbackStore<T> {
    fn default() -> Self {
        Self {
            next_request_id: 0,
            pending: None,
            completion: None,
        }
    }
}

const CALLBACK_LIFETIME: std::time::Duration = std::time::Duration::from_secs(5);

impl<T> BrowserPreviewCallbackStore<T> {
    pub(super) fn begin(
        &mut self,
        scope: &BrowserPreviewScopeOwner,
    ) -> Result<Option<BrowserPreviewCallbackOwner>, String> {
        self.begin_at(scope, std::time::Instant::now())
    }

    pub(super) fn begin_at(
        &mut self,
        scope: &BrowserPreviewScopeOwner,
        now: std::time::Instant,
    ) -> Result<Option<BrowserPreviewCallbackOwner>, String> {
        if self
            .pending
            .as_ref()
            .is_some_and(|owner| owner.scope == *scope && now < owner.expires_at)
        {
            return Ok(None);
        }
        self.pending = None;
        self.completion = None;
        self.next_request_id = self
            .next_request_id
            .checked_add(1)
            .ok_or_else(|| "browser preview callback request ID overflowed".to_string())?;
        let owner = BrowserPreviewCallbackOwner {
            scope: scope.clone(),
            request_id: self.next_request_id,
            expires_at: now + CALLBACK_LIFETIME,
        };
        self.pending = Some(owner.clone());
        Ok(Some(owner))
    }

    pub(super) fn complete(
        &mut self,
        owner: &BrowserPreviewCallbackOwner,
        completion: Result<T, String>,
    ) {
        if std::time::Instant::now() < owner.expires_at {
            self.complete_retained(owner, completion);
        } else {
            self.cancel(owner);
        }
    }

    // Guest selection results and context requests survive the poll interval.
    // Replacement or retirement still invalidates the exact request owner.
    pub(super) fn complete_retained(
        &mut self,
        owner: &BrowserPreviewCallbackOwner,
        completion: Result<T, String>,
    ) {
        if self.pending.as_ref() == Some(owner) {
            self.pending = None;
            self.completion = Some((owner.clone(), completion));
        }
    }

    pub(super) fn peek(&self, scope: &BrowserPreviewScopeOwner) -> Option<&T> {
        self.completion
            .as_ref()
            .filter(|(owner, _)| &owner.scope == scope)
            .and_then(|(_, result)| result.as_ref().ok())
    }

    pub(super) fn take(&mut self, scope: &BrowserPreviewScopeOwner) -> Option<Result<T, String>> {
        let belongs_to_scope = self
            .completion
            .as_ref()
            .is_some_and(|(owner, _)| owner.scope == *scope);
        if belongs_to_scope {
            return self.completion.take().map(|(_, completion)| completion);
        }
        self.completion = None;
        None
    }

    pub(super) fn cancel(&mut self, owner: &BrowserPreviewCallbackOwner) {
        if self.pending.as_ref() == Some(owner) {
            self.pending = None;
        }
    }

    pub(super) fn clear(&mut self) {
        self.pending = None;
        self.completion = None;
    }
}

pub(super) fn browser_preview_callback_start_failed<T>(
    store: &Mutex<BrowserPreviewCallbackStore<T>>,
    owner: &BrowserPreviewCallbackOwner,
    error: String,
) -> Result<Option<T>, String> {
    store.lock().map_err(|err| err.to_string())?.cancel(owner);
    Err(error)
}
pub(super) fn require_browser_preview_scope_owner(
    state: &BrowserPreviewScopeState,
    scope_key: &str,
) -> Result<BrowserPreviewScopeOwner, String> {
    let scope_key = scope_key.trim();
    if scope_key.is_empty() {
        return Err("browser preview scope key is required".to_string());
    }
    let owner = state
        .active
        .as_ref()
        .ok_or_else(|| "browser preview has no active scope owner".to_string())?;
    if owner.scope_key != scope_key {
        return Err("browser preview command belongs to a stale scope owner".to_string());
    }
    Ok(owner.clone())
}

pub(super) fn with_browser_preview_scope<T>(
    surface_id: &str,
    scope_key: &str,
    operation: impl FnOnce(&BrowserPreviewScopeOwner) -> Result<T, String>,
) -> Result<T, String> {
    let state = browser_preview_scope_state(surface_id)?;
    let state = state.lock().map_err(|err| err.to_string())?;
    let owner = require_browser_preview_scope_owner(&state, scope_key)?;
    operation(&owner)
}

pub(super) fn invalidate_browser_preview_scope_owner(
    state: &mut BrowserPreviewScopeState,
    scope_key: &str,
) -> Result<(), String> {
    require_browser_preview_scope_owner(state, scope_key)?;
    state.next_generation = state
        .next_generation
        .checked_add(1)
        .ok_or_else(|| "browser preview scope generation overflowed".to_string())?;
    state.active = None;
    Ok(())
}

pub(super) fn with_browser_preview_scope_replacement<T, E>(
    state: &Mutex<BrowserPreviewScopeState>,
    scope_key: &str,
    force_replacement: bool,
    operation: impl FnOnce(&BrowserPreviewScopeOwner, bool) -> Result<T, E>,
) -> Result<T, E>
where
    E: From<String>,
{
    let mut state = state.lock().map_err(|err| E::from(err.to_string()))?;
    let existing_owner = if !force_replacement {
        state
            .active
            .as_ref()
            .filter(|owner| owner.scope_key == scope_key)
            .cloned()
    } else {
        None
    };
    let (owner, scope_changed) = if let Some(owner) = existing_owner {
        (owner, false)
    } else {
        state.next_generation = state
            .next_generation
            .checked_add(1)
            .ok_or_else(|| E::from("browser preview scope generation overflowed".to_string()))?;
        state.active = None;
        (
            BrowserPreviewScopeOwner {
                scope_key: scope_key.to_string(),
                generation: state.next_generation,
            },
            true,
        )
    };
    match operation(&owner, scope_changed) {
        Ok(result) => {
            if scope_changed {
                state.active = Some(owner);
            }
            Ok(result)
        }
        Err(error) => {
            if !scope_changed {
                state.next_generation = state.next_generation.checked_add(1).ok_or_else(|| {
                    E::from("browser preview scope generation overflowed".to_string())
                })?;
                state.active = None;
            }
            Err(error)
        }
    }
}

pub(super) fn replace_browser_preview_scope<T, E>(
    surface_id: &str,
    scope_key: &str,
    force_replacement: bool,
    operation: impl FnOnce(&BrowserPreviewScopeOwner, bool) -> Result<T, E>,
) -> Result<T, E>
where
    E: From<String>,
{
    let state = browser_preview_scope_state(surface_id).map_err(E::from)?;
    with_browser_preview_scope_replacement(&state, scope_key, force_replacement, operation)
}

#[cfg(test)]
mod callback_tests {
    use super::*;

    #[test]
    fn expired_callback_is_replaced_and_current_completion_is_delivered() {
        let mut store = BrowserPreviewCallbackStore::default();
        let scope = BrowserPreviewScopeOwner {
            scope_key: "scope".into(),
            generation: 1,
        };
        let now = std::time::Instant::now();
        let old = store.begin_at(&scope, now).unwrap().unwrap();
        let fresh = store
            .begin_at(&scope, now + CALLBACK_LIFETIME)
            .unwrap()
            .unwrap();
        store.complete(&old, Ok(10));
        store.complete(&fresh, Ok(20));
        assert_eq!(store.take(&scope), Some(Ok(20)));
    }
}
