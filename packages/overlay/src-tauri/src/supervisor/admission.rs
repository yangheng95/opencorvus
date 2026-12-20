use super::state::Server;
pub(crate) fn with_prepared_server<C: ?Sized, P, T>(
    server: &Server,
    context: &mut C,
    prepare: impl FnOnce(&mut C) -> Result<P, String>,
    publish: impl FnOnce(&mut C, P) -> Result<T, String>,
) -> Result<T, String> {
    let prepared = prepare(context)?;
    let _operation = server.operation.lock().unwrap();
    publish(context, prepared)
}
