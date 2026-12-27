use ignore::{DirEntry, WalkBuilder, WalkState};
use std::{
    ffi::OsStr,
    io::{self, Write},
    path::Path,
    process::ExitCode,
    sync::Mutex,
};

#[derive(Debug)]
enum Failure {
    Traversal(String),
    Policy(String),
    UnsupportedPath(String),
    Output(io::Error),
}

impl Failure {
    fn from_walk(error: &ignore::Error) -> Self {
        fn is_policy(error: &ignore::Error) -> bool {
            use ignore::Error::*;
            match error {
                Partial(errors) => errors.iter().any(is_policy),
                WithLineNumber { err, .. } | WithPath { err, .. } | WithDepth { err, .. } => {
                    is_policy(err)
                }
                Glob { .. } | UnrecognizedFileType(_) | InvalidDefinition => true,
                Io(_) | Loop { .. } => false,
            }
        }
        if is_policy(error) {
            Self::Policy(error.to_string())
        } else {
            Self::Traversal(error.to_string())
        }
    }

    fn report(&self, root: &Path, mut stderr: impl Write) -> ExitCode {
        let (code, tag, message) = match self {
            Self::Traversal(msg) => (2, "traversal", msg.clone()),
            Self::Policy(msg) => (3, "ignore-policy", msg.clone()),
            Self::UnsupportedPath(msg) => (4, "unsupported-non-utf8-path", msg.clone()),
            Self::Output(err) => (5, "output", err.to_string()),
        };
        let _ = writeln!(
            stderr,
            "project-index error={tag} root={root:?} detail={message:?}"
        );
        ExitCode::from(code)
    }
}

// Validate the entire name before emitting even the type byte. Newlines
// belong to names and the sole record delimiter is NUL.
fn write_record(mut output: impl Write, tag: u8, path: &Path) -> Result<(), Failure> {
    let name = path
        .to_str()
        .ok_or_else(|| Failure::UnsupportedPath(format!("{path:?}")))?;
    output
        .write_all(&[tag])
        .and_then(|_| output.write_all(name.as_bytes()))
        .and_then(|_| output.write_all(&[0]))
        .map_err(Failure::Output)
}

fn write_entry(
    entry: Result<DirEntry, ignore::Error>,
    root: &Path,
    output: &Mutex<impl Write>,
) -> Result<(), Failure> {
    let entry = entry.map_err(|e| Failure::from_walk(&e))?;
    if let Some(error) = entry.error() {
        return Err(Failure::from_walk(error));
    }
    if entry.depth() == 0 {
        return Ok(());
    }
    let Some(kind) = entry.file_type() else {
        return Ok(());
    };
    let tag = if kind.is_dir() {
        b'd'
    } else if kind.is_file() {
        b'f'
    } else {
        return Ok(());
    };
    let relative = entry
        .path()
        .strip_prefix(root)
        .map_err(|e| Failure::Traversal(e.to_string()))?;
    let mut output = output
        .lock()
        .map_err(|_| Failure::Output(io::Error::other("output lock poisoned")))?;
    write_record(&mut *output, tag, relative)
}

fn scan(root: &Path, output: impl Write + Send, stderr: impl Write) -> ExitCode {
    let mut walker = WalkBuilder::new(root);
    walker
        .hidden(false)
        .follow_links(false)
        .add_custom_ignore_filename(".rgignore")
        .filter_entry(|entry| entry.depth() == 0 || entry.file_name() != OsStr::new(".git"));

    let output = Mutex::new(io::BufWriter::new(output));
    let failure = Mutex::new(None::<Failure>);
    walker.build_parallel().run(|| {
        let output = &output;
        let failure = &failure;
        Box::new(move |entry| match write_entry(entry, root, output) {
            Ok(()) => WalkState::Continue,
            Err(error) => {
                match failure.lock() {
                    Ok(mut slot) => {
                        slot.get_or_insert(error);
                    }
                    Err(poison) => {
                        *poison.into_inner() =
                            Some(Failure::Output(io::Error::other("failure lock poisoned")));
                    }
                }
                WalkState::Quit
            }
        })
    });
    let flush = output
        .into_inner()
        .unwrap_or_else(|err| err.into_inner())
        .flush();
    match failure
        .into_inner()
        .unwrap_or_else(|err| err.into_inner())
        .or_else(|| flush.err().map(Failure::Output))
    {
        Some(e) => e.report(root, stderr),
        None => ExitCode::SUCCESS,
    }
}

fn version_response(arg: &OsStr) -> Option<&'static str> {
    (arg == "--version" || arg == "-V").then_some(concat!(
        env!("CARGO_PKG_NAME"),
        " ",
        env!("CARGO_PKG_VERSION")
    ))
}

fn write_version(version: &str, mut output: impl Write, stderr: impl Write) -> ExitCode {
    match writeln!(output, "{version}").and_then(|()| output.flush()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => Failure::Output(error).report(Path::new("."), stderr),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum CliAction {
    Scan,
    Version(&'static str),
}

fn parse_cli_args<I, S>(args: I) -> Result<CliAction, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut iter = args.into_iter();
    let Some(first) = iter.next() else {
        return Ok(CliAction::Scan);
    };
    let rest = iter.next();
    if let Some(version) = version_response(first.as_ref()) {
        if rest.is_none() {
            return Ok(CliAction::Version(version));
        }
        return Err(format!(
            "unexpected argument after {}: {}",
            first.as_ref().to_string_lossy(),
            rest.unwrap().as_ref().to_string_lossy()
        ));
    }
    Err(format!(
        "unsupported argument: {} (usage: opencorvus-project-index [--version|-V])",
        first.as_ref().to_string_lossy()
    ))
}

fn run_cli<I, S>(args: I, stdout: impl Write + Send, mut stderr: impl Write) -> ExitCode
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    match parse_cli_args(args) {
        Ok(CliAction::Scan) => scan(Path::new("."), stdout, stderr),
        Ok(CliAction::Version(version)) => write_version(version, stdout, stderr),
        Err(message) => {
            let _ = writeln!(stderr, "opencorvus-project-index: {message}");
            ExitCode::from(2)
        }
    }
}

fn main() -> ExitCode {
    run_cli(std::env::args_os().skip(1), io::stdout(), io::stderr())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn version_flags_report_package_identity() {
        let expected = concat!(env!("CARGO_PKG_NAME"), " ", env!("CARGO_PKG_VERSION"));
        for flag in ["--version", "-V"] {
            assert_eq!(version_response(OsStr::new(flag)), Some(expected));
            assert_eq!(parse_cli_args([flag]), Ok(CliAction::Version(expected)));
        }
        assert_eq!(parse_cli_args(Vec::<&str>::new()), Ok(CliAction::Scan));
    }

    #[test]
    fn unsupported_arguments_exit_with_usage_status() {
        for invalid in [
            vec!["--no-such-argument"],
            vec!["--version", "bad"],
            vec!["/extra/path"],
        ] {
            let mut stdout = Vec::new();
            let mut stderr = Vec::new();
            let code = run_cli(invalid, &mut stdout, &mut stderr);
            assert_eq!(code, ExitCode::from(2));
            assert!(stdout.is_empty());
            assert!(String::from_utf8(stderr)
                .unwrap()
                .contains("opencorvus-project-index:"));
        }
    }

    #[test]
    fn version_write_failure_uses_output_status() {
        let mut errors = Vec::new();
        let code = write_version("version", &mut [0u8; 0][..], &mut errors);
        assert_eq!(code, ExitCode::from(5));
        assert!(String::from_utf8(errors).unwrap().contains("error=output"));
    }

    #[test]
    fn ancestor_ignore_and_traversal_failures_have_distinct_statuses() {
        let root = std::env::temp_dir().join(format!("index-parent-{}", std::process::id()));
        let child = root.join("child");
        fs::create_dir_all(&child).unwrap();
        fs::write(root.join(".ignore"), "[z-a]\n").unwrap();
        let mut errors = vec![];
        let result = scan(&child, io::sink(), &mut errors);
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(result, ExitCode::from(3));
        assert!(String::from_utf8(errors)
            .unwrap()
            .contains("error=ignore-policy"));
        let mut errors = vec![];
        assert_eq!(scan(&child, io::sink(), &mut errors), ExitCode::from(2));
        assert!(String::from_utf8(errors)
            .unwrap()
            .contains("error=traversal"));
    }

    #[test]
    fn nested_ignore_policy_and_parse_failure() {
        let root = std::env::temp_dir().join(format!("index-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::create_dir(root.join("dir")).unwrap();
        for (path, data) in [
            (".gitignore", "*.log\n"),
            ("dir/.gitignore", "!keep.log\n*.tmp\n"),
            ("dir/keep.log", "a"),
            ("dir/drop.log", "b"),
            ("dir/a.tmp", "c"),
        ] {
            fs::write(root.join(path), data).unwrap();
        }
        let mut output = vec![];
        let mut errors = vec![];
        assert_eq!(scan(&root, &mut output, &mut errors), ExitCode::SUCCESS);
        let text = String::from_utf8(output).unwrap().replace('\\', "/");
        let mut names: Vec<_> = text.split_terminator('\0').collect();
        names.sort();
        assert_eq!(
            names,
            ["ddir", "f.gitignore", "fdir/.gitignore", "fdir/keep.log"]
        );
        fs::write(root.join("dir/.gitignore"), "[z-a]\n").unwrap();
        let result = scan(&root, io::sink(), &mut errors);
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(result, ExitCode::from(3));
        let diagnostic = String::from_utf8(errors).unwrap();
        assert!(diagnostic.contains("error=ignore-policy") && diagnostic.contains(".gitignore"));
    }

    #[test]
    fn unsupported_names_have_distinct_status_and_preserve_neighbor_frames() {
        #[cfg(windows)]
        let invalid = {
            use std::os::windows::ffi::OsStringExt;
            std::ffi::OsString::from_wide(&[0xd800])
        };
        #[cfg(unix)]
        let invalid = {
            use std::os::unix::ffi::OsStringExt;
            std::ffi::OsString::from_vec(vec![0xff])
        };
        let mut output = vec![];
        let mut errors = vec![];
        write_record(&mut output, b'f', Path::new("one\n二")).unwrap();
        let error = write_record(&mut output, b'f', Path::new(&invalid)).unwrap_err();
        assert_eq!(error.report(Path::new("."), &mut errors), ExitCode::from(4));
        assert!(String::from_utf8(errors)
            .unwrap()
            .contains("error=unsupported-non-utf8-path"));
        write_record(&mut output, b'd', Path::new("three")).unwrap();
        assert_eq!(output, "fone\n二\0dthree\0".as_bytes());
    }
}
