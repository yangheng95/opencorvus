use super::*;

#[test]
fn archive_resumes_after_interruption_between_move_and_receipt() {
    let data = tempfile::tempdir().unwrap();
    let root = recovery_root(data.path()).unwrap();
    let dir = create_archive_dir(&root).unwrap();
    let db = data.path().join("opencorvus.db");
    let wal = data.path().join("opencorvus.db-wal");
    fs::write(&db, b"db").unwrap();
    fs::write(&wal, b"frames").unwrap();
    let progress = ArchiveProgress {
        attempt_id: 42,
        directory: dir.file_name().unwrap().to_str().unwrap().into(),
        files: vec!["opencorvus.db".into(), "opencorvus.db-wal".into()],
        identities: [&db, &wal]
            .into_iter()
            .map(|p| ArchiveFileIdentity::read(&fs::File::open(p).unwrap()).unwrap())
            .collect(),
        moved_files: Vec::new(),
    };
    progress.persist(&root).unwrap();
    fs::rename(wal, dir.join("opencorvus.db-wal")).unwrap();
    let result = archive_database_files(data.path(), 43).unwrap();
    assert_eq!(Path::new(&result.archive_dir), dir);
    let receipt: ArchiveProgress =
        serde_json::from_slice(&fs::read(dir.join("receipt.json")).unwrap()).unwrap();
    assert_eq!(receipt.attempt_id, 42);
    assert_eq!(receipt.moved_files, progress.files);
}
