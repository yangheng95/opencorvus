use super::{run_startup_locked, StartupIntent};
use crate::{contracts::ManagedServerOutcome, supervisor::Server};
use tauri::{AppHandle, Manager, Runtime};

pub(crate) enum InstallFailure {
    Shutdown {
        detail: String,
        recovery: Option<Result<Box<ManagedServerOutcome>, String>>,
    },
    Install {
        detail: String,
        recovery: Result<Box<ManagedServerOutcome>, String>,
    },
}

impl InstallFailure {
    fn before_retirement(detail: String) -> Self {
        Self::Shutdown {
            detail,
            recovery: None,
        }
    }
}

fn install_after_retirement(
    server: &Server,
    install: impl FnOnce() -> Result<(), String>,
    recover: impl FnOnce() -> Result<ManagedServerOutcome, String>,
) -> Result<(), InstallFailure> {
    let retirement = server
        .retire_for_external()
        .map_err(InstallFailure::before_retirement)?;
    if let Err(detail) = retirement.outcome {
        return Err(InstallFailure::Shutdown {
            detail,
            recovery: retirement.retired.then(|| recover().map(Box::new)),
        });
    }
    install().map_err(|detail| InstallFailure::Install {
        detail,
        recovery: recover().map(Box::new),
    })
}

pub(crate) fn install_with_recovery<R: Runtime>(
    app: &AppHandle<R>,
    install: impl FnOnce() -> Result<(), String>,
) -> Result<std::convert::Infallible, InstallFailure> {
    let server = app.state::<Server>();
    let _worker = server
        .worker
        .acquire()
        .map_err(InstallFailure::before_retirement)?;
    install_after_retirement(&server, install, || {
        run_startup_locked(app, StartupIntent::UpdateRecovery, None)
    })?;
    app.restart()
}

#[test]
fn update_recovers_after_physical_exit_with_pending_evidence() {
    use crate::supervisor::tests::{exit_live_child, with_live_child};
    with_live_child(43320, |server, info, launch| {
        let worker = server.worker.acquire().unwrap();
        server
            .record_attempt(&ManagedServerOutcome::Ready(info))
            .unwrap();
        std::fs::write(&launch.shutdown_request_path, "{").unwrap();
        exit_live_child(server);
        with_live_child(43321, |replacement, info, _| {
            let ready = ManagedServerOutcome::Ready(info);
            let failure = install_after_retirement(
                server,
                || panic!("terminal evidence is pending"),
                || {
                    let _operation = server.operation()?;
                    server.admit_test_replacement(replacement, &ready)?;
                    Ok(ready.clone())
                },
            );
            let Err(InstallFailure::Shutdown {
                detail,
                recovery: Some(Ok(outcome)),
            }) = failure
            else {
                panic!("expected recovered shutdown failure")
            };
            assert!(detail.contains("terminal_evidence_pending"));
            assert_eq!(*outcome, ready);
            drop(worker);
            assert_eq!(server.current_outcome(), Ok(ready));
            exit_live_child(server);
        });
    });
}

#[test]
fn refused_update_preserves_the_admitted_launch() {
    use crate::{
        contracts::LOCAL_SERVER_HOST,
        process_http::tests::{http_response, respond_once},
        supervisor::tests::with_live_child,
    };
    let listener = std::net::TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
    with_live_child(listener.local_addr().unwrap().port(), |server, info, _| {
        let ready = ManagedServerOutcome::Ready(info);
        server.record_attempt(&ready).unwrap();
        let reply = respond_once(listener, http_response("409 Conflict", r#"{"ok":false}"#));
        let worker = server.worker.acquire().unwrap();
        let result = install_after_retirement(
            server,
            || panic!("shutdown was refused"),
            || panic!("the original launch is still live"),
        );
        drop(worker);
        reply.join().unwrap();
        let Err(InstallFailure::Shutdown {
            detail,
            recovery: None,
        }) = result
        else {
            panic!("expected a refused shutdown")
        };
        assert_eq!(
            detail,
            "shutdown refused: HTTP 409: supervisor occurrence identity mismatch"
        );
        assert_eq!(server.current_outcome(), Ok(ready));
    });
}
