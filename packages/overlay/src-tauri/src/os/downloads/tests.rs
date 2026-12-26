use super::*;

#[test]
fn save_file_filename_sanitization_and_decoding() {
    assert_eq!(
        percent_decode_utf8("Q4%20%E6%8A%A5%E5%91%8A.pdf").unwrap(),
        "Q4 报告.pdf"
    );
    assert_eq!(
        sanitize_download_filename("../dir/Q4 报告.pdf"),
        "Q4 报告.pdf"
    );
    assert_eq!(sanitize_download_filename("a:b*c?.txt"), "abc.txt");
    assert_eq!(sanitize_download_filename(".."), "download");
    assert_eq!(sanitize_download_filename("   "), "download");
    assert_eq!(sanitize_download_filename("CON.txt"), "_CON.txt");
    assert_eq!(sanitize_download_filename("nul"), "_nul");
    assert_eq!(sanitize_download_filename("COM1.log"), "_COM1.log");
    assert_eq!(sanitize_download_filename("LPT9"), "_LPT9");
}

#[test]
fn timestamp_download_keeps_sanitized_extension_and_pathless_completions_settle() {
    let dir = tempfile::tempdir().unwrap();
    let mut downloads = Downloads::default();
    let path = downloads
        .reserve_from("a", dir.path(), "../export.p?df", 10000)
        .unwrap();
    assert_eq!(path.extension().unwrap(), "pdf");
    downloads.finish("a", None);
    assert_eq!(
        downloads
            .reserve("b", dir.path(), path.file_name().unwrap().to_str().unwrap())
            .unwrap(),
        path
    );
}

#[test]
fn resolve_unique_download_path_avoids_overwriting_existing_files() {
    let dir = tempfile::tempdir().expect("create temp downloads dir");
    let mut downloads = Downloads::default();
    let first = downloads.reserve("a", dir.path(), "report.pdf").unwrap();
    assert_eq!(first, dir.path().join("report.pdf"));
    fs::write(&first, b"one").expect("seed existing file");
    let second = downloads.reserve("a", dir.path(), "report.pdf").unwrap();
    assert_eq!(second, dir.path().join("report (1).pdf"));

    let third = downloads.reserve("a", dir.path(), "report.pdf").unwrap();
    assert_eq!(third, dir.path().join("report (2).pdf"));
    downloads.finish("a", Some(&second));
    assert_eq!(
        downloads.reserve("b", dir.path(), "report.pdf").unwrap(),
        second
    );
}

#[test]
fn direct_save_claims_the_destination_exclusively() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("report");
    save_new_file(&path, b"first").unwrap();
    assert_eq!(
        save_new_file(&path, b"second").unwrap_err().kind(),
        std::io::ErrorKind::AlreadyExists
    );
    assert_eq!(fs::read(path).unwrap(), b"first");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn interrupted_direct_save_releases_staging_and_allows_a_complete_retry() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("report");
    let failure = publish_new_file(&path, |file| {
        file.write_all(b"partial")?;
        let staged = fs::read_dir(dir.path())?.next().unwrap()?.path();
        assert_eq!(fs::read(staged)?, b"partial");
        Err(std::io::ErrorKind::WriteZero.into())
    });
    assert_eq!(failure.unwrap_err().kind(), std::io::ErrorKind::WriteZero);
    save_new_file(&path, b"complete report").unwrap();
    assert_eq!(fs::read(path).unwrap(), b"complete report");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}
