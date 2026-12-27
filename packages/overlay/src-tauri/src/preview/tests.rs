use super::navigation::{browser_preview_navigation_script, validate_browser_preview_zoom};
use super::page_info::{browser_preview_page_info_store, decode_browser_preview_page_info};
use super::scope::{
    browser_preview_callback_start_failed, with_browser_preview_scope,
    with_browser_preview_scope_replacement, BrowserPreviewCallbackStore, BrowserPreviewScopeOwner,
    BROWSER_PREVIEW_WEBVIEW_LABEL_PREFIX,
};
use super::selection::{
    browser_preview_selection_state, decode_guest_selection_payload, store_guest_selection_payload,
    BrowserPreviewSelectionState, SelectionDelivery,
};
use super::*;
use std::sync::Arc;

#[test]
fn browser_preview_page_info_decodes_the_canonical_callback_wire_format() {
    let raw = r#""{\"kind\":\"page\",\"url\":\"https://example.test/page\",\"title\":\"  Example Page  \",\"annotationRequested\":true,\"interactionReady\":true}""#;
    let page = decode_browser_preview_page_info(raw).expect("page info");
    assert_eq!(page.url, "https://example.test/page");
    assert_eq!(page.title, "Example Page");
    assert!(page.annotation_requested);
    assert!(page.interaction_ready);
}

#[test]
fn browser_preview_surface_id_limits_match_webview_labels() {
    let id = "aZ0-_:".repeat(26) + "abcd";
    assert_eq!(
        browser_preview_webview_label(&id).unwrap(),
        format!("{BROWSER_PREVIEW_WEBVIEW_LABEL_PREFIX}{id}")
    );
    for invalid in [format!("{id}x"), " a".into(), "中".into(), "a/b".into()] {
        assert_eq!(
            browser_preview_webview_label(&invalid),
            Err("browser preview surface ID contains unsupported characters".into())
        );
    }
}

#[test]
fn browser_preview_bounds_require_finite_positive_size() {
    assert!(validate_browser_preview_bounds(BrowserPreviewBounds {
        x: 0.0,
        y: 12.0,
        width: 640.0,
        height: 480.0,
    })
    .is_ok());
    assert!(validate_browser_preview_bounds(BrowserPreviewBounds {
        x: f64::INFINITY,
        y: 12.0,
        width: 640.0,
        height: 480.0,
    })
    .is_err());
    assert!(validate_browser_preview_bounds(BrowserPreviewBounds {
        x: 0.0,
        y: 12.0,
        width: 0.0,
        height: 480.0,
    })
    .is_err());
}

#[test]
fn browser_preview_navigation_actions_are_exact() {
    assert_eq!(
        browser_preview_navigation_script("back").unwrap(),
        Some("history.back();")
    );
    assert_eq!(
        browser_preview_navigation_script("forward").unwrap(),
        Some("history.forward();")
    );
    assert_eq!(browser_preview_navigation_script("reload").unwrap(), None);
    assert!(browser_preview_navigation_script("stop").is_err());
}

#[test]
fn browser_preview_url_navigation_accepts_only_http_and_https_outside_tauri_internal_hosts() {
    assert_eq!(
        parse_browser_preview_navigation_url("https://example.com/path")
            .unwrap()
            .as_str(),
        "https://example.com/path"
    );
    assert_eq!(
        parse_browser_preview_navigation_url("http://localhost:5173/")
            .unwrap()
            .as_str(),
        "http://localhost:5173/"
    );
    assert_eq!(
        parse_browser_preview_navigation_url("http://[::1]:5173/")
            .unwrap()
            .as_str(),
        "http://[::1]:5173/"
    );
    assert_eq!(
        validate_destination(&tauri::Url::parse("https://example.com/").unwrap()),
        Ok(())
    );
    for (expected, inputs) in [
        (
            "browser preview URL must use HTTP or HTTPS",
            &[
                "file:///tmp/index.html",
                "file:///etc/passwd",
                "about:blank",
                "tauri://localhost/",
                "javascript:alert(1)",
                "ms-msdt:/id%20PCWDiagnostic",
            ][..],
        ),
        (
            "browser preview URL cannot target an internal desktop host",
            &[
                "http://tauri.localhost/",
                "https://tauri.localhost./",
                "https://sub.tauri.localhost/",
                "http://ipc.localhost/invoke",
            ][..],
        ),
        (
            "browser preview URL must not contain credentials",
            &[
                "https://user:secret@example.org",
                "http://user@example.org",
                "https://:pwd@example.org",
            ][..],
        ),
    ] {
        for input in inputs {
            assert_eq!(
                parse_browser_preview_navigation_url(input).unwrap_err(),
                expected
            );
            assert_eq!(
                validate_destination(&tauri::Url::parse(input).unwrap()).unwrap_err(),
                expected
            );
        }
    }
}

#[test]
fn browser_preview_surface_ids_produce_distinct_stable_webview_labels() {
    assert_eq!(
        browser_preview_webview_label("browser-tab-a").unwrap(),
        "browser-preview-live-webview-browser-tab-a"
    );
    assert_ne!(
        browser_preview_webview_label("browser-tab-a").unwrap(),
        browser_preview_webview_label("browser-tab-b").unwrap()
    );
    assert!(browser_preview_webview_label("   ").is_err());
    assert!(browser_preview_webview_label("browser/tab").is_err());
}

#[test]
fn browser_preview_scope_owners_are_isolated_by_surface() {
    for (surface, scope) in [
        ("native-surface-contract-a", "scope-a"),
        ("native-surface-contract-b", "scope-b"),
    ] {
        admit_browser_preview_mount(surface).unwrap();
        replace_browser_preview_scope(surface, scope, true, |owner, changed| {
            assert!(changed);
            assert_eq!(owner.scope_key, scope);
            Ok::<(), String>(())
        })
        .expect("surface scope should activate");
    }

    let first = browser_preview_scope_state("native-surface-contract-a").unwrap();
    invalidate_browser_preview_scope_owner(&mut first.lock().unwrap(), "scope-a")
        .expect("first surface owner should invalidate independently");
    with_browser_preview_scope("native-surface-contract-b", "scope-b", |_| Ok(()))
        .expect("second surface owner must remain active");
}

#[test]
fn browser_preview_callback_stores_are_isolated_by_surface() {
    let scope_a = BrowserPreviewScopeOwner {
        scope_key: "callback-scope-a".to_string(),
        generation: 1,
    };
    let scope_b = BrowserPreviewScopeOwner {
        scope_key: "callback-scope-b".to_string(),
        generation: 1,
    };
    let page_a = browser_preview_page_info_store("callback-surface-a").unwrap();
    let page_b = browser_preview_page_info_store("callback-surface-b").unwrap();
    assert!(!Arc::ptr_eq(&page_a, &page_b));
    page_a
        .lock()
        .unwrap()
        .begin(&scope_a)
        .expect("first surface page callback should begin");
    assert!(page_b.lock().unwrap().pending.is_none());

    let selection_a = browser_preview_selection_state("callback-surface-a").unwrap();
    let selection_b = browser_preview_selection_state("callback-surface-b").unwrap();
    assert!(!Arc::ptr_eq(&selection_a, &selection_b));
    selection_a
        .lock()
        .unwrap()
        .enable(scope_a)
        .expect("first surface selection should enable");
    selection_b
        .lock()
        .unwrap()
        .enable(scope_b)
        .expect("second surface selection should enable");
    selection_a.lock().unwrap().disable().unwrap();
    assert!(selection_b.lock().unwrap().active.is_some());
}

#[test]
fn browser_preview_guest_comment_is_the_completed_selection_payload() {
    let raw = r#""{\"kind\":\"completed\",\"generation\":\"1\",\"documentId\":\"0123456789abcdef0123456789abcdef\",\"resultId\":2,\"payload\":{\"kind\":\"comment\",\"selection\":{\"x\":12,\"y\":24,\"width\":320,\"height\":96,\"label\":\"main#content\",\"sourceHint\":\"src/Content.tsx:12\"},\"comment\":\"  Align this region.  \"}}""#;
    let result = decode_guest_selection_payload(raw, 1)
        .expect("comment callback should decode")
        .expect("comment callback should complete");
    let value =
        serde_json::to_value(result.result.unwrap()).expect("comment result should serialize");
    assert_eq!(value["kind"], "comment");
    assert_eq!(value["comment"], "Align this region.");
    assert_eq!(value["selection"]["label"], "main#content");
    assert_eq!(value["selection"]["sourceHint"], "src/Content.tsx:12");
}

fn browser_preview_test_scope(scope_key: &str, generation: u64) -> BrowserPreviewScopeOwner {
    BrowserPreviewScopeOwner {
        scope_key: scope_key.to_string(),
        generation,
    }
}

#[test]
fn browser_preview_delayed_old_scope_close_cannot_invalidate_replacement() {
    let original = browser_preview_test_scope("task-a:preview", 1);
    let state = Mutex::new(BrowserPreviewScopeState {
        active: Some(original),
        next_generation: 1,
        mount_generation: None,
    });
    with_browser_preview_scope_replacement(
        &state,
        "task-b:preview",
        false,
        |replacement, changed| {
            assert!(changed);
            assert_eq!(
                replacement,
                &browser_preview_test_scope("task-b:preview", 2)
            );
            assert!(
                state.try_lock().is_err(),
                "replacement mutation must hold the scope lock"
            );
            Ok::<(), String>(())
        },
    )
    .expect("replacement should activate atomically");

    let mut state = state.lock().expect("scope state should relock");
    let replacement = browser_preview_test_scope("task-b:preview", 2);
    assert!(invalidate_browser_preview_scope_owner(&mut state, "task-a:preview").is_err());
    assert_eq!(state.active, Some(replacement.clone()));
    assert_eq!(state.next_generation, replacement.generation);
    assert!(require_browser_preview_scope_owner(&state, "   ").is_err());

    invalidate_browser_preview_scope_owner(&mut state, "task-b:preview")
        .expect("current scope close should invalidate its exact owner");
    assert!(state.active.is_none());
    assert_eq!(state.next_generation, replacement.generation + 1);
}

#[test]
fn browser_preview_same_lease_sync_failure_invalidates_owner_before_unlock() {
    let lease = browser_preview_test_scope("opaque-lease", 7);
    let state = Mutex::new(BrowserPreviewScopeState {
        active: Some(lease.clone()),
        next_generation: lease.generation,
        mount_generation: None,
    });

    let error = with_browser_preview_scope_replacement(
        &state,
        &lease.scope_key,
        false,
        |owner, changed| {
            assert!(!changed);
            assert_eq!(owner, &lease);
            assert!(
                state.try_lock().is_err(),
                "sync mutation and failure cleanup must retain the scope mutex"
            );
            Err::<(), String>("set_position failed".to_string())
        },
    )
    .expect_err("same-lease sync mutation failure must remain visible");

    assert_eq!(error, "set_position failed");
    let state = state
        .lock()
        .expect("scope mutex must not deadlock after failure");
    assert!(state.active.is_none());
    assert_eq!(state.next_generation, lease.generation + 1);
    for scope_key in [&lease.scope_key, "other-lease", ""] {
        assert!(require_browser_preview_scope_owner(&state, scope_key).is_err());
    }
}

#[test]
fn browser_preview_sync_preflight_failures_hide_cleanup_and_invalidate_active_owner() {
    let preflight_errors = [
        "browser preview scope key is required",
        "browser preview webview bounds must contain finite x/y and positive width/height",
        "relative URL without a base",
        "main overlay window is unavailable",
    ];

    for (index, operation_error) in preflight_errors.into_iter().enumerate() {
        let lease = browser_preview_test_scope("opaque-lease", index as u64 + 11);
        let state = Mutex::new(BrowserPreviewScopeState {
            active: Some(lease.clone()),
            next_generation: lease.generation,
            mount_generation: None,
        });
        let hide_calls = std::cell::Cell::new(0);
        let page_cleanup_calls = std::cell::Cell::new(0);
        let selection_cleanup_calls = std::cell::Cell::new(0);

        let error = with_browser_preview_sync_preflight_cleanup(
            &state,
            operation_error.to_string(),
            || {
                assert!(
                    state.try_lock().is_err(),
                    "preflight hide must retain the scope mutex"
                );
                hide_calls.set(hide_calls.get() + 1);
                Ok(())
            },
            || {
                assert!(state.try_lock().is_err());
                page_cleanup_calls.set(page_cleanup_calls.get() + 1);
                Ok(())
            },
            || {
                assert!(state.try_lock().is_err());
                selection_cleanup_calls.set(selection_cleanup_calls.get() + 1);
                Ok(())
            },
        );

        assert_eq!(error.message, operation_error);
        assert!(error.surface_hidden);
        assert_eq!(hide_calls.get(), 1);
        assert_eq!(page_cleanup_calls.get(), 1);
        assert_eq!(selection_cleanup_calls.get(), 1);
        let state = state
            .lock()
            .expect("preflight cleanup must release its mutex");
        assert!(state.active.is_none());
        assert_eq!(state.next_generation, lease.generation + 1);
    }
}

#[test]
fn browser_preview_sync_preflight_hide_failure_is_exact_and_still_invalidates_owner() {
    let lease = browser_preview_test_scope("opaque-lease", 31);
    let state = Mutex::new(BrowserPreviewScopeState {
        active: Some(lease.clone()),
        next_generation: lease.generation,
        mount_generation: None,
    });

    let error = with_browser_preview_sync_preflight_cleanup(
        &state,
        "invalid bounds".to_string(),
        || Err("native child refused hide".to_string()),
        || Err("page store poisoned".to_string()),
        || Ok(()),
    );

    assert!(!error.surface_hidden);
    assert!(error.message.contains("invalid bounds"));
    assert!(error
        .message
        .contains("hide failed: native child refused hide"));
    assert!(error
        .message
        .contains("page callback cleanup failed: page store poisoned"));
    let state = state
        .lock()
        .expect("preflight cleanup must release its mutex");
    assert!(state.active.is_none());
    assert_eq!(state.next_generation, lease.generation + 1);
}

#[test]
fn browser_preview_callback_store_rejects_delayed_cross_scope_completion() {
    let scope_a = browser_preview_test_scope("task-a:preview", 1);
    let scope_b = browser_preview_test_scope("task-b:preview", 2);
    let mut store = BrowserPreviewCallbackStore::<String>::default();
    let owner_a = store
        .begin(&scope_a)
        .expect("scope A request should begin")
        .expect("scope A request owner");
    store.clear();
    let owner_b = store
        .begin(&scope_b)
        .expect("scope B request should begin")
        .expect("scope B request owner");

    store.complete(&owner_a, Ok("stale A".to_string()));
    assert!(store.take(&scope_b).is_none());
    store.complete(&owner_b, Ok("current B".to_string()));
    assert_eq!(
        store.take(&scope_b).expect("scope B completion").unwrap(),
        "current B"
    );
}

#[test]
fn browser_preview_callback_store_rejects_delayed_same_scope_navigation_completion() {
    let scope = browser_preview_test_scope("task-a:preview", 1);
    let mut store = BrowserPreviewCallbackStore::<String>::default();
    let before_navigation = store
        .begin(&scope)
        .expect("pre-navigation request should begin")
        .expect("pre-navigation request owner");
    store.clear();
    let after_navigation = store
        .begin(&scope)
        .expect("post-navigation request should begin")
        .expect("post-navigation request owner");

    store.complete(&before_navigation, Ok("old page".to_string()));
    assert!(store.take(&scope).is_none());
    store.complete(&after_navigation, Ok("new page".to_string()));
    assert_eq!(
        store
            .take(&scope)
            .expect("post-navigation completion")
            .unwrap(),
        "new page"
    );
}

#[test]
fn browser_preview_callback_store_rejects_completion_after_disable_and_reenable() {
    let scope = browser_preview_test_scope("task-a:preview", 1);
    let mut state = BrowserPreviewSelectionState::default();
    state
        .enable(scope.clone())
        .expect("selection should enable");
    let disabled_owner = state
        .callbacks
        .begin(&scope)
        .expect("first selection request should begin")
        .expect("first selection request owner");
    state.disable().expect("selection should disable");
    state
        .enable(scope.clone())
        .expect("selection should reenable");
    let reenabled_owner = state
        .callbacks
        .begin(&scope)
        .expect("reenabled selection request should begin")
        .expect("reenabled selection request owner");

    state.callbacks.complete(
        &disabled_owner,
        Ok(SelectionDelivery {
            document_id: "a".repeat(32),
            result_id: 1,
            result: Ok(BrowserPreviewSelectionResult::Canceled),
        }),
    );
    state.callbacks.complete(
        &reenabled_owner,
        Ok(SelectionDelivery {
            document_id: "a".repeat(32),
            result_id: 1,
            result: Ok(BrowserPreviewSelectionResult::Canceled),
        }),
    );
    assert_eq!(
        serde_json::to_value(
            state
                .callbacks
                .take(&scope)
                .expect("reenabled completion")
                .unwrap()
                .result
                .unwrap()
        )
        .expect("completion should serialize")["kind"],
        "canceled"
    );
}

#[test]
fn browser_preview_callback_start_failure_is_exposed_and_releases_pending_owner() {
    let scope = browser_preview_test_scope("task-a:preview", 1);
    let store = Mutex::new(BrowserPreviewCallbackStore::<String>::default());
    let owner = store
        .lock()
        .expect("callback store should lock")
        .begin(&scope)
        .expect("callback request should begin")
        .expect("callback request owner");

    assert_eq!(
        browser_preview_callback_start_failed(&store, &owner, "eval startup failed".to_string())
            .expect_err("startup failure must remain visible"),
        "eval startup failed"
    );
    assert!(store
        .lock()
        .expect("callback store should relock")
        .begin(&scope)
        .expect("a new callback should be allowed")
        .is_some());
}

#[test]
fn browser_preview_zoom_accepts_canonical_boundary_factors() {
    assert_eq!(validate_browser_preview_zoom(0.25).unwrap(), 0.25);
    assert_eq!(validate_browser_preview_zoom(5.0).unwrap(), 5.0);
}

#[test]
fn browser_preview_guest_callback_distinguishes_waiting_from_failure() {
    let waiting = r#""{\"kind\":\"waiting\"}""#;
    assert!(decode_guest_selection_payload(waiting, 1)
        .expect("waiting payload should decode")
        .is_none());

    let failure = r#""{\"kind\":\"error\",\"message\":\"guest global is inaccessible\"}""#;
    assert_eq!(
        decode_guest_selection_payload(failure, 1)
            .expect_err("guest runtime failure must not become waiting"),
        "browser preview guest selection failed: guest global is inaccessible"
    );
}

#[test]
fn browser_preview_page_callback_decodes_guest_error() {
    let failure = r#""{\"kind\":\"error\",\"message\":\"document access failed\"}""#;
    assert_eq!(
        decode_browser_preview_page_info(failure).expect_err("guest page inspection error"),
        "browser preview guest page inspection failed: document access failed"
    );
}

#[test]
fn mount_retirement_resolves_only_the_current_registry_owner() {
    let surface = "generation-contract";
    let scope = super::admit_browser_preview_mount(surface).unwrap();
    scope.lock().unwrap().mount_generation = Some("second".into());
    let matches = ["first", "second"]
        .into_iter()
        .filter_map(|generation| {
            super::matching_mount(surface, generation)
                .unwrap()
                .map(|state| (generation, std::sync::Arc::ptr_eq(&scope, &state)))
        })
        .collect::<Vec<_>>();
    assert_eq!(matches, vec![("second", true)]);
    super::BROWSER_PREVIEW_SCOPES
        .get()
        .unwrap()
        .lock()
        .unwrap()
        .remove(surface);
    let retired = "browser preview has no active scope owner";
    assert_eq!(
        browser_preview_scope_state(surface).err().as_deref(),
        Some(retired)
    );
    assert_eq!(
        with_browser_preview_scope(surface, "old", |_| Ok(())),
        Err(retired.into())
    );
    assert_eq!(
        browser_preview_scope_state(surface).err().as_deref(),
        Some(retired)
    );
}

#[test]
fn delayed_selection_is_delivered_once_per_active_generation() {
    let state = Mutex::new(BrowserPreviewSelectionState::default());
    let mut delivered = vec![];
    let mut previous: Option<(super::scope::BrowserPreviewCallbackOwner, String)> = None;
    for (generation, comment) in [(1, "original comment"), (2, "replacement comment")] {
        let scope = browser_preview_test_scope("preview", generation);
        let raw=serde_json::to_string(&serde_json::json!({
            "kind":"completed","generation":generation.to_string(),"documentId":"a".repeat(32),"resultId":1,
            "payload":{"kind":"comment","comment":comment,"selection":{"x":0,"y":0,"width":30,"height":50,"label":"target"}}
        }).to_string()).unwrap();
        let owner = {
            let mut state = state.lock().unwrap();
            state.enable(scope.clone()).unwrap();
            state
                .callbacks
                .begin_at(
                    &scope,
                    std::time::Instant::now() - std::time::Duration::from_secs(6),
                )
                .unwrap()
                .unwrap()
        };
        if let Some((old, old_raw)) = previous.as_ref() {
            store_guest_selection_payload(&state, old, old_raw).unwrap();
        }
        let mut receipts = Vec::new();
        for attempt in 0..2 {
            let request = if attempt == 0 {
                owner.clone()
            } else {
                state
                    .lock()
                    .unwrap()
                    .callbacks
                    .begin(&scope)
                    .unwrap()
                    .unwrap()
            };
            store_guest_selection_payload(&state, &request, &raw).unwrap();
            let mut state = state.lock().unwrap();
            if attempt == 0 {
                assert_eq!(
                    state
                        .consume(&scope, |_, _| Err("dispatch failed".into()))
                        .unwrap_err(),
                    "dispatch failed"
                );
            }
            if let Some(BrowserPreviewSelectionResult::Comment { comment, .. }) = state
                .consume(&scope, |_, id| {
                    receipts.push((generation, id));
                    Ok(())
                })
                .unwrap()
            {
                delivered.push((generation, comment));
            }
        }
        assert_eq!(receipts, vec![(generation, 1), (generation, 1)]);
        previous = Some((owner, raw));
    }
    assert_eq!(
        delivered,
        vec![
            (1, "original comment".into()),
            (2, "replacement comment".into())
        ]
    );
}

#[test]
fn replacement_documents_each_deliver_their_first_selection_under_one_scope() {
    let scope = browser_preview_test_scope("same-scope", 1);
    let state = Mutex::new(BrowserPreviewSelectionState::default());
    let mut receipts = Vec::new();
    for document in ["a".repeat(32), "b".repeat(32)] {
        let request = {
            let mut state = state.lock().unwrap();
            state.retire_document().unwrap();
            state.enable(scope.clone()).unwrap();
            state.callbacks.begin(&scope).unwrap().unwrap()
        };
        let payload = serde_json::json!({
            "kind":"completed","generation":"1","documentId":document,"resultId":1,
            "payload":{"kind":"canceled"}
        });
        let raw = serde_json::to_string(&payload.to_string()).unwrap();
        store_guest_selection_payload(&state, &request, &raw).unwrap();
        let delivered = state
            .lock()
            .unwrap()
            .consume(&scope, |owner, id| {
                receipts.push((owner.to_owned(), id));
                Ok(())
            })
            .unwrap();
        assert!(matches!(
            delivered,
            Some(BrowserPreviewSelectionResult::Canceled)
        ));
    }
    assert_eq!(receipts, vec![("a".repeat(32), 1), ("b".repeat(32), 1)]);
}

#[test]
fn preview_store_identity_is_stable_for_each_runtime_home() {
    use std::path::Path;
    assert_eq!(
        preview_store_identifier(Path::new("/a/preview")),
        [21, 104, 185, 231, 142, 65, 136, 175, 141, 105, 40, 189, 164, 253, 233, 160]
    );
    assert_eq!(
        preview_store_identifier(Path::new("/b/preview")),
        [202, 22, 87, 62, 37, 65, 143, 91, 173, 35, 49, 66, 18, 113, 230, 149]
    );
}

#[test]
fn rejected_guest_payload_retires_its_slot_and_next_subpixel_selection_is_delivered() {
    let scope = browser_preview_test_scope("preview", 1);
    let state = Mutex::new(BrowserPreviewSelectionState::default());
    state.lock().unwrap().enable(scope.clone()).unwrap();
    let mut receipts = Vec::new();
    let mut submit = |id, size| {
        let request = state
            .lock()
            .unwrap()
            .callbacks
            .begin(&scope)
            .unwrap()
            .unwrap();
        let payload = serde_json::json!({
            "kind":"completed","generation":"1","documentId":"b".repeat(32),"resultId":id,
            "payload":{"kind":"comment","comment":"𠮷".repeat(size),
                "selection":{"x":0,"y":1,"width":0.25,"height":0.125,"label":"target"}}
        });
        let raw = serde_json::to_string(&payload.to_string()).unwrap();
        store_guest_selection_payload(&state, &request, &raw).unwrap();
        state.lock().unwrap().consume(&scope, |document, id| {
            receipts.push((document.to_owned(), id));
            Ok(())
        })
    };
    assert_eq!(
        submit(1, 2001).unwrap_err(),
        "browser preview selection comment exceeds 2000 code points"
    );
    let result = serde_json::to_value(submit(2, 2000).unwrap().unwrap()).unwrap();
    assert_eq!(result["selection"]["width"], 0.25);
    assert_eq!(result["selection"]["height"], 0.125);
    assert_eq!(result["comment"], "𠮷".repeat(2000));
    assert_eq!(receipts, vec![("b".repeat(32), 1), ("b".repeat(32), 2)]);
}
