use crate::contracts::{
    ManagedServerOutcome, StartupFailureKind, StartupProgress, STARTUP_PROGRESS_EVENT,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupEvent {
    pub(super) attempt_id: u64,
    pub(super) generation: u64,
    #[serde(flatten)]
    pub(super) progress: StartupProgress,
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<ManagedServerOutcome>,
}

#[derive(Default)]
struct StartupAttempt {
    id: u64,
    latest: Option<StartupEvent>,
}

#[derive(Default)]
pub(crate) struct StartupSnapshot(std::sync::Mutex<StartupAttempt>);

#[cfg(test)]
#[test]
fn workbench_reads_the_current_startup_generation_across_a_main_retry() {
    let snapshot = StartupSnapshot::default();
    let first = snapshot.begin(None).unwrap();
    snapshot
        .publish(
            first,
            StartupProgress::starting(42, crate::contracts::NativeLocale::EnUs),
            None,
        )
        .unwrap();
    let observed = snapshot.current_attempt().unwrap();
    assert_eq!(observed, first);
    assert_eq!(snapshot.read(observed).unwrap().unwrap().generation, 1);
    let next = snapshot.begin(Some(first)).unwrap();
    assert_eq!(snapshot.current_attempt().unwrap(), next);
}

impl StartupSnapshot {
    pub(super) fn current_attempt(&self) -> Result<u64, String> {
        let current = crate::lock_state(&self.0, "startup snapshot")?;
        if current.id == 0 {
            return Err("The main window has not started its backend".into());
        }
        Ok(current.id)
    }

    pub(super) fn begin(&self, retry_of: Option<u64>) -> Result<u64, String> {
        let mut current = crate::lock_state(&self.0, "startup snapshot")?;
        if retry_of.is_some_and(|id| id != current.id) {
            return Err("Startup retry belongs to a retired document".into());
        }
        current.id += 1;
        current.latest = None;
        Ok(current.id)
    }

    // The document reconciles the snapshot after receiving the new id.
    // Even a failed spawn must return that id so a retry can name it.
    pub(super) fn start_worker(
        &self,
        retry_of: Option<u64>,
        spawn: impl FnOnce(u64) -> std::io::Result<()>,
        on_failure: impl FnOnce(StartupEvent),
    ) -> Result<u64, String> {
        let id = self.begin(retry_of)?;
        if let Err(error) = spawn(id) {
            let progress =
                StartupProgress::failed(0, 0, format!("[startup_spawn_failed] {error}"), None);
            if let Some(event) = self.publish(id, progress, None)? {
                on_failure(event);
            }
        }
        Ok(id)
    }

    pub(super) fn read(&self, id: u64) -> Result<Option<StartupEvent>, String> {
        let current = crate::lock_state(&self.0, "startup snapshot")?;
        if current.id != id {
            return Err("Startup attempt superseded".into());
        }
        Ok(current.latest.clone())
    }

    pub(crate) fn require_archive_attempt(&self, id: u64) -> Result<(), String> {
        match self
            .read(id)?
            .and_then(|event| event.progress.failure.failure_kind)
        {
            Some(
                StartupFailureKind::DatabaseMigrationBlocked | StartupFailureKind::DatabaseCorrupt,
            ) => Ok(()),
            _ => Err("This startup attempt is not eligible for database archival".into()),
        }
    }

    pub(super) fn publish(
        &self,
        attempt_id: u64,
        progress: StartupProgress,
        outcome: Option<&ManagedServerOutcome>,
    ) -> Result<Option<StartupEvent>, String> {
        let mut current = crate::lock_state(&self.0, "startup snapshot")?;
        if current.id != attempt_id {
            return Ok(None);
        }
        let event = StartupEvent {
            attempt_id,
            generation: current
                .latest
                .as_ref()
                .map_or(1, |event| event.generation + 1),
            progress,
            outcome: outcome.cloned(),
        };
        current.latest = Some(event.clone());
        Ok(Some(event))
    }
}

pub(super) fn emit_startup_event<R: Runtime>(app: &AppHandle<R>, event: StartupEvent) {
    let id = event.attempt_id;
    if let Err(err) = app.emit(STARTUP_PROGRESS_EVENT, event) {
        eprintln!("overlay: [startup_emit_failed] attempt={id} {err}");
    }
}

pub(super) fn emit_startup_progress<R: Runtime>(
    app: &AppHandle<R>,
    id: u64,
    progress: StartupProgress,
    outcome: Option<&ManagedServerOutcome>,
) {
    match app
        .state::<StartupSnapshot>()
        .publish(id, progress, outcome)
    {
        Ok(Some(event)) => emit_startup_event(app, event),
        Ok(None) => (),
        Err(err) => eprintln!("overlay: [startup_snapshot_failed] attempt={id} {err}"),
    }
}
