use std::{
    env,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use sha2::{Digest, Sha256};
use tar::{Builder, Header};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

const OVERLAY_PAYLOAD_STAMP_FILE: &str = ".opencorvus-overlay-payload.stamp";

fn dist_os(target_os: &str) -> &str {
    match target_os {
        "windows" => "windows",
        "macos" => "darwin",
        "linux" => "linux",
        other => other,
    }
}

fn dist_arch(target_arch: &str) -> &str {
    match target_arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    }
}

fn default_embed_path(manifest_dir: &Path, target_os: &str, target_arch: &str) -> PathBuf {
    let repo = manifest_dir
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .expect("overlay manifest directory must be nested under the repository root");
    repo.join("packages")
        .join("opencorvus")
        .join("dist")
        .join(format!(
            "opencorvus-overlay-server-{}-{}",
            dist_os(target_os),
            dist_arch(target_arch)
        ))
}

fn collect_payload_files(source: &Path) -> Vec<PathBuf> {
    fn visit(root: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
        let mut entries = fs::read_dir(dir)
            .unwrap_or_else(|e| panic!("read embedded sidecar dir {}: {e}", dir.display()))
            .map(|entry| entry.expect("read embedded sidecar entry").path())
            .collect::<Vec<_>>();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                visit(root, &path, out);
            } else if path.is_file() {
                let rel = path
                    .strip_prefix(root)
                    .expect("embedded file under root")
                    .to_path_buf();
                if rel == Path::new(OVERLAY_PAYLOAD_STAMP_FILE) {
                    continue;
                }
                out.push(rel);
            }
        }
    }

    let mut result = Vec::new();
    visit(source, source, &mut result);
    result
}

fn rel_slash(path: &Path) -> String {
    path.components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn plugin_resource_os_key(target_os: &str) -> &str {
    match target_os {
        "windows" => "win32",
        "macos" => "darwin",
        "linux" => "linux",
        other => other,
    }
}

struct PayloadIdentity {
    sha256: String,
    files: usize,
    bytes: u64,
}

fn hash_member(
    hash: &mut Sha256,
    name: &str,
    size: u64,
    executable: bool,
    mut input: impl io::Read,
) -> io::Result<u64> {
    hash.update(name.as_bytes());
    hash.update([0]);
    hash.update(size.to_string().as_bytes());
    hash.update([0]);
    hash.update(if executable { b"x" } else { b"-" });
    hash.update([0]);
    let copied = io::copy(&mut input, hash)?;
    if copied != size {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "payload member size changed",
        ));
    }
    hash.update([0]);
    Ok(copied)
}

fn payload_identity(source: &Path, files: &[PathBuf]) -> PayloadIdentity {
    let mut hasher = Sha256::new();
    let mut bytes = 0_u64;
    for rel in files {
        let path = source.join(rel);
        let input = File::open(&path).expect("read embedded sidecar file for SHA-256");
        bytes += hash_member(
            &mut hasher,
            &rel_slash(rel),
            input.metadata().expect("stat payload").len(),
            payload_file_executable(&path),
            input,
        )
        .expect("hash embedded sidecar file");
    }
    PayloadIdentity {
        sha256: format!("{:x}", hasher.finalize()),
        files: files.len(),
        bytes,
    }
}

fn require_payload_stamp(root: &Path, identity: &PayloadIdentity) -> PathBuf {
    let stamp = root.join(OVERLAY_PAYLOAD_STAMP_FILE);
    let raw = fs::read_to_string(&stamp).unwrap_or_else(|err| {
        panic!(
            "read embedded opencorvus payload stamp {}: {err}; rebuild the overlay-server artifact",
            stamp.display()
        )
    });
    let parsed: serde_json::Value = serde_json::from_str(&raw)
        .unwrap_or_else(|err| panic!("parse embedded payload stamp {}: {err}", stamp.display()));
    let version = parsed.get("version").and_then(serde_json::Value::as_u64);
    let files = parsed.get("files").and_then(serde_json::Value::as_u64);
    let bytes = parsed.get("bytes").and_then(serde_json::Value::as_u64);
    let sha256 = parsed.get("sha256").and_then(serde_json::Value::as_str);
    if version != Some(2)
        || files != Some(identity.files as u64)
        || bytes != Some(identity.bytes)
        || sha256 != Some(identity.sha256.as_str())
    {
        panic!(
            "embedded payload stamp {} does not match payload content; rebuild the overlay-server artifact",
            stamp.display()
        );
    }
    stamp
}

#[cfg(unix)]
fn payload_file_executable(path: &Path) -> bool {
    fs::metadata(path)
        .unwrap_or_else(|err| panic!("stat embedded sidecar file {}: {err}", path.display()))
        .permissions()
        .mode()
        & 0o111
        != 0
}

#[cfg(not(unix))]
fn payload_file_executable(_path: &Path) -> bool {
    false
}

fn plugin_manifest_resource_path<'a>(
    manifest: &Path,
    target_os: &str,
    resource: &'a serde_json::Value,
) -> &'a str {
    if let Some(paths) = resource.get("paths").and_then(|value| value.as_object()) {
        return paths
            .get(plugin_resource_os_key(target_os))
            .and_then(|value| value.as_str())
            .unwrap_or_else(|| {
                panic!(
                    "plugin manifest {} has a resource without path for {}",
                    manifest.display(),
                    plugin_resource_os_key(target_os)
                )
            });
    }
    resource
        .get("path")
        .and_then(|value| value.as_str())
        .unwrap_or_else(|| {
            panic!(
                "plugin manifest {} has a resource without string path",
                manifest.display()
            )
        })
}

fn collect_plugin_resource_files(root: &Path, files: &[PathBuf], target_os: &str) -> Vec<String> {
    let mut result = Vec::new();
    for rel in files {
        let rel_path = rel_slash(rel);
        if !(rel_path.starts_with("plugins/") && rel_path.ends_with("/plugin.json")) {
            continue;
        }
        result.push(rel_path);
        let raw = fs::read_to_string(root.join(rel)).unwrap_or_else(|e| {
            panic!(
                "read embedded plugin manifest {}: {e}",
                root.join(rel).display()
            )
        });
        let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap_or_else(|e| {
            panic!(
                "parse embedded plugin manifest {}: {e}",
                root.join(rel).display()
            )
        });
        let resources = parsed
            .get("resources")
            .and_then(|value| value.as_array())
            .unwrap_or_else(|| {
                panic!(
                    "plugin manifest {} must contain resources[]",
                    root.join(rel).display()
                )
            });
        for resource in resources {
            let path = plugin_manifest_resource_path(&root.join(rel), target_os, resource);
            if !root.join(path).is_file() {
                panic!(
                    "plugin manifest {} references missing embedded resource {}",
                    root.join(rel).display(),
                    path
                );
            }
            result.push(path.to_string());
        }
    }
    result.sort();
    result.dedup();
    result
}

fn write_payload_archive(source: &Path, files: &[PathBuf], archive: &mut File) {
    let encoder = GzEncoder::new(archive, Compression::fast());
    let mut builder = Builder::new(encoder);

    for rel in files {
        let src = source.join(rel);
        let rel_path = rel_slash(rel);
        let mut input = File::open(&src)
            .unwrap_or_else(|e| panic!("open embedded sidecar file {}: {e}", src.display()));
        let meta = input
            .metadata()
            .unwrap_or_else(|e| panic!("stat embedded sidecar file {}: {e}", src.display()));
        let mut header = Header::new_gnu();
        header.set_size(meta.len());
        header.set_mode(if payload_file_executable(&src) {
            0o755
        } else {
            0o644
        });
        if let Ok(modified) = meta.modified() {
            if let Ok(duration) = modified.duration_since(UNIX_EPOCH) {
                header.set_mtime(duration.as_secs());
            }
        }
        header.set_cksum();
        builder
            .append_data(&mut header, rel_path, &mut input)
            .expect("append embedded sidecar file to archive");
    }

    let encoder = builder.into_inner().expect("finish embedded sidecar tar");
    encoder.finish().expect("finish embedded sidecar gzip");
}

fn verify_archive_inventory(file: &Path, identity: &PayloadIdentity) -> io::Result<()> {
    let mut archive = tar::Archive::new(GzDecoder::new(File::open(file)?));
    let mut hash = Sha256::new();
    let mut bytes = 0;
    let mut files = 0;
    for entry in archive.entries()? {
        let entry = entry?;
        let mode = entry.header().mode()?;
        if !entry.header().entry_type().is_file() || !matches!(mode, 0o644 | 0o755) {
            return Err(io::Error::other("unexpected sidecar archive member"));
        }
        let name = rel_slash(&entry.path()?);
        bytes += hash_member(&mut hash, &name, entry.size(), mode == 0o755, entry)?;
        files += 1;
    }
    // Read through the gzip trailer so truncation and CRC errors are observed.
    io::copy(&mut archive.into_inner(), &mut io::sink())?;
    if files != identity.files
        || bytes != identity.bytes
        || format!("{:x}", hash.finalize()) != identity.sha256
    {
        return Err(io::Error::other(
            "embedded sidecar archive inventory mismatch",
        ));
    }
    Ok(())
}

fn archive_sha256(file: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(file)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn verified_cache(file: &Path, identity: &PayloadIdentity) -> Option<String> {
    let receipt: serde_json::Value =
        serde_json::from_slice(&fs::read(file.with_file_name("embedded_sidecar.stamp")).ok()?)
            .ok()?;
    if receipt["payload_sha256"] != identity.sha256
        || receipt["files"] != identity.files
        || receipt["bytes"] != identity.bytes
    {
        return None;
    }
    let actual = archive_sha256(file).ok()?;
    (receipt["archive_sha256"] == actual).then_some(actual)
}

struct StagedFile(PathBuf);

impl StagedFile {
    fn create(target: &Path) -> io::Result<(Self, File)> {
        let mut name = target.as_os_str().to_owned();
        name.push(format!(".tmp-{}", std::process::id()));
        for attempt in 0_u32.. {
            let mut candidate = name.clone();
            if attempt > 0 {
                candidate.push(format!("-{attempt}"));
            }
            match File::create_new(&candidate) {
                Ok(file) => return Ok((Self(candidate.into()), file)),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        unreachable!()
    }

    fn publish(mut self, destination: &Path) -> io::Result<()> {
        fs::rename(&self.0, destination)?;
        self.0.clear();
        Ok(())
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.0);
        }
    }
}

fn ensure_payload_archive(
    source: &Path,
    files: &[PathBuf],
    archive: &Path,
    identity: &PayloadIdentity,
) -> io::Result<()> {
    if verified_cache(archive, identity).is_some() {
        return Ok(());
    }

    let out = archive.parent().expect("archive parent");
    let cached = out
        .parent()
        .and_then(Path::parent)
        .and_then(|root| fs::read_dir(root).ok())
        .and_then(|dirs| {
            dirs.flatten().find_map(|dir| {
                let candidate = dir.path().join("out").join("embedded_sidecar.tar.gz");
                if candidate == archive {
                    return None;
                }
                verified_cache(&candidate, identity).map(|digest| (candidate, digest))
            })
        });

    let (staged, mut writer) = StagedFile::create(archive)?;
    if let Some((path, _)) = &cached {
        io::copy(&mut File::open(path)?, &mut writer)?;
    } else {
        write_payload_archive(source, files, &mut writer);
    }
    writer.flush()?;
    writer.sync_all()?;
    drop(writer);
    let digest = archive_sha256(&staged.0)?;
    if let Some((_, expected)) = cached {
        if digest != expected {
            return Err(io::Error::other("cached sidecar changed during copy"));
        }
    }
    verify_archive_inventory(&staged.0, identity)?;
    let receipt = serde_json::json!({
        "payload_sha256": identity.sha256,
        "archive_sha256": digest,
        "files": identity.files,
        "bytes": identity.bytes,
    });
    let receipt_path = archive.with_file_name("embedded_sidecar.stamp");
    let (staged_receipt, mut writer) = StagedFile::create(&receipt_path)?;
    writeln!(writer, "{receipt}")?;
    writer.sync_all()?;
    drop(writer);
    staged.publish(archive)?;
    staged_receipt.publish(&receipt_path)
}

fn write_embed_module(source: &Path, target_os: &str, out_file: &Path, archive_file: &Path) {
    let server_name = if target_os == "windows" {
        "opencorvus.exe"
    } else {
        "opencorvus"
    };

    if !source.is_dir() {
        panic!(
            "embedded opencorvus payload directory not found at {}; build the overlay-server artifact first",
            source.display()
        );
    }

    let root = source;
    let files = collect_payload_files(source);
    let identity = payload_identity(root, &files);
    require_payload_stamp(root, &identity);
    let stamp = &identity.sha256;
    let plugin_resources = collect_plugin_resource_files(root, &files, target_os);
    let plugin_resource_entries = plugin_resources
        .iter()
        .map(|path| format!("    {path:?},\n"))
        .collect::<String>();
    ensure_payload_archive(root, &files, archive_file, &identity)
        .expect("publish verified sidecar archive");
    let entries = files
        .iter()
        .map(|rel| {
            let rel_path = rel_slash(rel);
            let source_file = root.join(rel);
            let executable = payload_file_executable(&source_file);
            let size = fs::metadata(source_file)
                .expect("stat embedded sidecar file")
                .len();
            format!(
                "    EmbeddedSidecarFile {{ path: {rel_path:?}, #[cfg(any(unix, test))] executable: {executable}, size: {size} }},\n"
            )
        })
        .collect::<String>();
    let archive_literal = archive_file.to_string_lossy().to_string();

    fs::write(
        out_file,
        format!(
            "pub const EMBEDDED_SERVER_NAME: &str = {server_name:?};\n\
             pub const EMBEDDED_SERVER_STAMP: &str = {stamp:?};\n\
             pub const EMBEDDED_SERVER_ARCHIVE_GZ: &[u8] = include_bytes!({archive_literal:?});\n\
             pub struct EmbeddedSidecarFile {{ pub path: &'static str, #[cfg(any(unix, test))] pub executable: bool, pub size: u64 }}\n\
             pub const EMBEDDED_SERVER_FILES: &[EmbeddedSidecarFile] = &[\n\
             {entries}\
             ];\n\
             #[cfg(test)]\n\
             pub const EMBEDDED_PLUGIN_RESOURCE_FILES: &[&str] = &[\n\
             {plugin_resource_entries}\
             ];\n"
        ),
    )
    .expect("write embedded_sidecar.rs");
}

fn write_server_defaults(manifest_dir: &Path, out_file: &Path) {
    let defaults_path = manifest_dir
        .parent()
        .and_then(Path::parent)
        .map(|p| p.join("opencorvus").join("server-defaults.json"))
        .expect("resolve server-defaults.json");

    let raw = fs::read_to_string(&defaults_path)
        .unwrap_or_else(|e| panic!("read {}: {e}", defaults_path.display()));
    let parsed: serde_json::Value = serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("parse {}: {e}", defaults_path.display()));
    let host = parsed
        .get("host")
        .and_then(|v| v.as_str())
        .unwrap_or_else(|| panic!("missing 'host' in {}", defaults_path.display()))
        .to_string();
    let port = parsed
        .get("port")
        .and_then(|v| v.as_u64())
        .unwrap_or_else(|| panic!("missing 'port' in {}", defaults_path.display()));
    if port > u16::MAX as u64 {
        panic!(
            "port {port} in {} exceeds u16::MAX",
            defaults_path.display()
        );
    }

    fs::write(
        out_file,
        format!(
            "pub const DEFAULT_SERVER_HOST: &str = {host:?};\n\
             pub const DEFAULT_SERVER_PORT: u16 = {port};\n"
        ),
    )
    .expect("write server_defaults.rs");

    println!("cargo:rerun-if-changed={}", defaults_path.display());
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let target_os = env::var("CARGO_CFG_TARGET_OS").expect("CARGO_CFG_TARGET_OS");
    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").expect("CARGO_CFG_TARGET_ARCH");
    let embed_path = env::var_os("OPENCORVUS_EMBED_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| default_embed_path(&manifest_dir, &target_os, &target_arch));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let embed_out = out_dir.join("embedded_sidecar.rs");
    let archive_out = out_dir.join("embedded_sidecar.tar.gz");
    let defaults_out = out_dir.join("server_defaults.rs");

    println!("cargo:rerun-if-env-changed=OPENCORVUS_EMBED_PATH");
    println!("cargo:rerun-if-changed={}", embed_path.display());
    if embed_path.is_dir() {
        println!(
            "cargo:rerun-if-changed={}",
            embed_path.join(OVERLAY_PAYLOAD_STAMP_FILE).display()
        );
    }
    write_embed_module(&embed_path, &target_os, &embed_out, &archive_out);
    write_server_defaults(&manifest_dir, &defaults_out);

    tauri_build::build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_reuse_repairs_damage_and_verifies_copied_payload() {
        let root = env::temp_dir().join(format!(
            "sidecar-cache-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let source = root.join("source");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("example"), b"verified").unwrap();
        let files = collect_payload_files(&source);
        let identity = payload_identity(&source, &files);
        let first = root.join("first/out/embedded_sidecar.tar.gz");
        let second = root.join("second/out/embedded_sidecar.tar.gz");
        for archive in [&first, &second] {
            fs::create_dir_all(archive.parent().unwrap()).unwrap();
            ensure_payload_archive(&source, &files, archive, &identity).unwrap();
            verify_archive_inventory(archive, &identity).unwrap();
        }
        let pristine = fs::read(&first).unwrap();
        assert_eq!(fs::read(&second).unwrap(), pristine);
        fs::write(&first, b"truncated").unwrap();
        fs::write(&second, vec![0; pristine.len()]).unwrap();
        ensure_payload_archive(&source, &files, &first, &identity).unwrap();
        assert_eq!(fs::read(&first).unwrap(), pristine);
        assert_eq!(
            verified_cache(&first, &identity).unwrap(),
            archive_sha256(&first).unwrap()
        );
        fs::write(source.join("example"), b"replaced").unwrap();
        let changed = payload_identity(&source, &files);
        ensure_payload_archive(&source, &files, &first, &changed).unwrap();
        verify_archive_inventory(&first, &changed).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
