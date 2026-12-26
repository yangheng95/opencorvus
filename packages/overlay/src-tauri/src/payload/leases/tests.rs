use super::*;
use crate::paths::tests::unique_sidecar_test_dir;

#[test]
fn embedded_payload_collection_removes_only_unowned_protocol_and_unpublished_payloads() {
    let parent = unique_sidecar_test_dir("oc-embedded-collection");
    fs::create_dir_all(&parent).expect("test payload parent should be created");
    let current_name = "sidecar-current";
    let active_name = "sidecar-active";
    let removable_name = "sidecar-removable";
    let unproven_name = "sidecar-unproven";
    let staging = staging_name(&"a".repeat(64), 21, 100);
    let unpublished_name = staging.as_str();
    let malformed = format!("{staging}-extra");
    let malformed_name = malformed.as_str();
    let unrelated_staging = ".sidecar-interrupted-extract-100";
    let unrelated_name = "unrelated-directory";
    for name in [
        current_name,
        active_name,
        removable_name,
        unproven_name,
        unpublished_name,
        malformed_name,
        unrelated_staging,
        unrelated_name,
    ] {
        fs::create_dir(parent.join(name)).expect("test directory should be created");
    }

    let _lifecycle_lock = acquire_embedded_payload_lifecycle_lock(&parent)
        .expect("test lifecycle lock should be acquired");
    let _current_lease = acquire_embedded_payload_lease(&parent, current_name)
        .expect("current payload lease should be acquired");
    let active_lease = acquire_embedded_payload_lease(&parent, active_name)
        .expect("active payload lease should be acquired");
    let peer = acquire_embedded_payload_lease(&parent, active_name)
        .expect("second server should hold its own lease");
    let duplicate = peer.file.try_clone().expect("duplicate file handle");
    drop(
        acquire_embedded_payload_lease(&parent, removable_name)
            .expect("removable payload should participate in the lease protocol"),
    );

    let removed = collect_stale_embedded_payloads(&parent, current_name)
        .expect("ownership-proven collection should succeed");

    assert_eq!(
        removed,
        vec![parent.join(unpublished_name), parent.join(removable_name)]
    );
    assert!(parent.join(current_name).is_dir());
    assert!(parent.join(active_name).is_dir());
    assert!(parent.join(unproven_name).is_dir());
    assert!(parent.join(unrelated_name).is_dir());
    let children = |directory: &Path| {
        let mut names = fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        names.sort();
        names
    };
    let lease_dir = parent.join(EMBEDDED_PAYLOAD_LEASE_DIR);
    assert_eq!(
        children(&lease_dir),
        ["sidecar-active.lock", "sidecar-current.lock"]
    );

    drop(active_lease);
    let probe = open_embedded_payload_lock(&embedded_payload_lease_path(&parent, active_name))
        .expect("open the peer's lease");
    assert!(matches!(
        FileExt::try_lock(&probe),
        Err(TryLockError::WouldBlock)
    ));
    drop(probe);
    drop(peer);
    let removed = collect_stale_embedded_payloads(&parent, current_name)
        .expect("released protocol payload should be collectible");
    assert_eq!(removed, vec![parent.join(active_name)]);
    drop(duplicate);
    assert_eq!(children(&lease_dir), ["sidecar-current.lock"]);
    assert_eq!(
        children(&parent),
        [
            EMBEDDED_PAYLOAD_LEASE_DIR,
            EMBEDDED_PAYLOAD_LIFECYCLE_LOCK_FILE,
            malformed_name,
            unrelated_staging,
            current_name,
            unproven_name,
            unrelated_name,
        ]
    );
    assert!(parent.join(unproven_name).is_dir());
    assert!(parent.join(current_name).is_dir());

    fs::remove_dir_all(&parent).expect("test payload parent should be removed");
}

#[test]
fn staging_cleanup_requires_a_canonical_direct_child() {
    let root = tempfile::tempdir().unwrap();
    let canonical = staging_name(&"f".repeat(64), 123, 456);
    let parent = root.path();
    for path in [
        parent.join("other").join(&canonical),
        parent.join(canonical.replace("-123-", "-0123-")),
        parent.join(canonical.replace("-123-", "-0-")),
        parent.join(format!("{canonical}.backup")),
    ] {
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("owned"), b"other").unwrap();
        assert_eq!(
            remove_staging_dir(parent, &path).unwrap_err().kind(),
            std::io::ErrorKind::InvalidInput
        );
        assert_eq!(fs::read(path.join("owned")).unwrap(), b"other");
    }
}
