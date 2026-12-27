use crate::contracts::ShutdownAdmission;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use std::{io::Read, net::SocketAddr, sync::OnceLock, time::Duration};

pub(crate) const SERVER_HEALTH_ATTEMPT_TIMEOUT: Duration = Duration::from_millis(750);

fn server_authorization(username: Option<&str>, password: &str) -> Option<String> {
    if password.is_empty() {
        return None;
    }
    let username = username.unwrap_or("opencorvus");
    Some(format!(
        "Basic {}",
        STANDARD.encode(format!("{username}:{password}"))
    ))
}

pub(crate) fn server_shutdown_authorization() -> Option<String> {
    server_authorization(
        std::env::var("OPENCORVUS_SERVER_USERNAME").ok().as_deref(),
        &std::env::var("OPENCORVUS_SERVER_PASSWORD").ok()?,
    )
}

fn managed_server_request(
    method: reqwest::Method,
    url: String,
    authorization: Option<&str>,
) -> Result<reqwest::blocking::RequestBuilder, String> {
    // Never forward a supervisor request through a proxy or follow redirects.
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    let client = CLIENT
        .get_or_init(|| {
            // The updater enables reqwest's rustls-no-provider feature and only
            // installs ring on its first update check. Health probes run earlier.
            if rustls::crypto::CryptoProvider::get_default().is_none() {
                let _ = rustls::crypto::ring::default_provider().install_default();
            }
            reqwest::blocking::Client::builder()
                .no_proxy()
                .http1_title_case_headers()
                .redirect(reqwest::redirect::Policy::none())
                .pool_max_idle_per_host(0)
                .build()
                .map_err(|err| format!("cannot initialize managed HTTP client: {err}"))
        })
        .as_ref()
        .map_err(Clone::clone)?;
    let mut request = client
        .request(method, url)
        .header(reqwest::header::CONNECTION, "close");
    if let Some(auth) = authorization {
        request = request.header(reqwest::header::AUTHORIZATION, auth);
    }
    Ok(request)
}

fn managed_server_response(
    request: reqwest::blocking::RequestBuilder,
    endpoint: &str,
) -> Result<(u16, Vec<u8>), String> {
    const MAX_RESPONSE_BYTES: u64 = 64 * 1024;
    let response = request.send().map_err(|err| {
        let cause = if err.is_timeout() {
            "request timed out"
        } else if err.is_connect() {
            "connection failed"
        } else {
            "invalid HTTP response or transport failure"
        };
        format!("{endpoint} {cause}: {err}")
    })?;
    let status = response.status().as_u16();
    let mut body = Vec::new();
    response
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut body)
        .map_err(|err| format!("{endpoint} HTTP {status} response read failed: {err}"))?;
    if body.len() as u64 > MAX_RESPONSE_BYTES {
        return Err(format!(
            "{endpoint} HTTP {status} response exceeds {MAX_RESPONSE_BYTES} bytes"
        ));
    }
    Ok((status, body))
}

#[derive(Deserialize)]
struct ShutdownPayload {
    ok: bool,
    #[serde(rename = "occurrenceID")]
    occurrence_id: Option<String>,
    reason: Option<String>,
    message: Option<String>,
}

pub(crate) fn request_server_shutdown(
    address: SocketAddr,
    process_occurrence_id: Option<&str>,
) -> Result<ShutdownAdmission, String> {
    let mut request = managed_server_request(
        reqwest::Method::POST,
        format!("http://{address}/shutdown"),
        server_shutdown_authorization().as_deref(),
    )?
    .timeout(SERVER_HEALTH_ATTEMPT_TIMEOUT)
    .header("X-OpenCorvus-Shutdown-Source", "tauri-supervisor");
    if let Some(id) = process_occurrence_id {
        request = request.header("X-OpenCorvus-Process-Occurrence", id);
    }
    let (status, body) = managed_server_response(request, "shutdown")?;
    if status == 401 {
        // Authentication failures use the UnauthorizedError envelope. Never echo its message.
        return Ok(ShutdownAdmission::Refused {
            status,
            detail: "shutdown refused: HTTP 401: unauthorized".into(),
        });
    }
    let payload: ShutdownPayload = serde_json::from_slice(&body)
        .map_err(|err| format!("shutdown HTTP {status} invalid response: {err}"))?;
    if (200..300).contains(&status) && payload.ok {
        return Ok(ShutdownAdmission::Admitted);
    }
    let reason = payload
        .reason
        .or(payload.message)
        .unwrap_or_else(|| match status {
            409 if payload.occurrence_id.is_some() => {
                "live lifecycle occurrence owns the process".into()
            }
            409 => "supervisor occurrence identity mismatch".into(),
            503 => "shutdown handler unavailable".into(),
            _ => format!("ok={}", payload.ok),
        });
    let occurrence = payload
        .occurrence_id
        .map(|id| format!(" (occurrenceID={id})"))
        .unwrap_or_default();
    Ok(ShutdownAdmission::Refused {
        status,
        detail: format!("shutdown refused: HTTP {status}: {reason}{occurrence}"),
    })
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ServerHealth {
    Healthy,
    DatabaseUnavailable(DatabaseUnavailable),
    Unhealthy(String),
}

#[derive(Deserialize)]
struct ServerHealthPayload {
    healthy: bool,
    #[serde(rename = "databaseUnavailable")]
    database_unavailable: Option<DatabaseUnavailable>,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct DatabaseUnavailable {
    pub(crate) code: String,
    pub(crate) message: String,
    pub(crate) path: Option<String>,
    pub(crate) operation: Option<String>,
    #[serde(alias = "backupPath")]
    pub(crate) backup_path: Option<String>,
}

pub(crate) fn probe_server_health(
    address: SocketAddr,
    timeout: Duration,
    authorization: Option<&str>,
) -> Result<ServerHealth, String> {
    let request = managed_server_request(
        reqwest::Method::GET,
        format!("http://{address}/global/health"),
        authorization,
    )?
    .timeout(timeout);
    let (status, body) = managed_server_response(request, "health")?;
    if status != 200 {
        return Err(format!("health endpoint returned HTTP status {status}"));
    }
    let payload = serde_json::from_slice::<ServerHealthPayload>(&body)
        .map_err(|err| format!("health endpoint returned invalid JSON: {err}"))?;
    Ok(if payload.healthy {
        ServerHealth::Healthy
    } else if let Some(detail) = payload.database_unavailable {
        ServerHealth::DatabaseUnavailable(detail)
    } else {
        ServerHealth::Unhealthy("health endpoint reported unhealthy".to_string())
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::contracts::LOCAL_SERVER_HOST;
    use std::{io::Write, net::TcpListener, thread};

    #[test]
    fn managed_authentication_preserves_exact_environment_values() {
        for (username, password, expected) in [
            (Some(" user  "), " test ", " user  : test "),
            (Some(""), " ", ": "),
            (None, "example", "opencorvus:example"),
        ] {
            let header = server_authorization(username, password).unwrap();
            let decoded = STANDARD
                .decode(header.strip_prefix("Basic ").unwrap())
                .unwrap();
            assert_eq!(decoded, expected.as_bytes());
        }
        assert_eq!(server_authorization(Some("operator"), ""), None);
    }

    pub(crate) fn respond_once(listener: TcpListener, response: String) -> thread::JoinHandle<()> {
        thread::spawn(move || {
            use std::io::{BufRead, BufReader};
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            for header in BufReader::new(&stream).lines() {
                if header.unwrap().is_empty() {
                    break;
                }
            }
            stream.write_all(response.as_bytes()).unwrap();
        })
    }

    pub(crate) fn http_response(status: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[test]
    fn shutdown_requires_an_admission_and_preserves_real_http_refusals() {
        for (response, expected) in [
            (http_response("200 OK", r#"{"ok":true,"occurrenceID":"shutdown1"}"#), Ok(())),
            ("HTTP/1.1 202 Accepted\r\nTransfer-Encoding: chunked\r\n\r\nb\r\n{\"ok\":true}\r\n0\r\n\r\n".into(), Ok(())),
            (http_response("200 OK", r#"{"ok":false}"#), Err("shutdown refused: HTTP 200: ok=false")),
            (http_response("409 Conflict", r#"{"ok":false}"#),
                Err("shutdown refused: HTTP 409: supervisor occurrence identity mismatch")),
            (http_response("409 Conflict", r#"{"ok":false,"occurrenceID":"live1"}"#),
                Err("shutdown refused: HTTP 409: live lifecycle occurrence owns the process (occurrenceID=live1)")),
            (http_response("503 Service Unavailable", r#"{"ok":false}"#),
                Err("shutdown refused: HTTP 503: shutdown handler unavailable")),
            (http_response("503 Service Unavailable", r#"{"ok":false,"reason":"draining"}"#),
                Err("shutdown refused: HTTP 503: draining")),
        ] {
            let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
            let address = listener.local_addr().unwrap();
            let worker = respond_once(listener, response);
            let result = request_server_shutdown(address, Some("process_test"));
            worker.join().unwrap();
            let admission = match result.unwrap() {
                ShutdownAdmission::Admitted => Ok(()),
                ShutdownAdmission::Refused { detail, .. } => Err(detail),
            };
            assert_eq!(admission, expected.map_err(String::from));
        }
    }

    #[test]
    fn shutdown_distinguishes_http_framing_and_json_failures() {
        for (response, reason) in [
            (
                "invalid status\r\n\r\n{}".into(),
                "shutdown invalid HTTP response",
            ),
            (
                http_response("200 OK", "not json"),
                "shutdown HTTP 200 invalid response",
            ),
            (
                http_response("200 OK", "{}"),
                "shutdown HTTP 200 invalid response: missing field `ok`",
            ),
        ] {
            let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
            let address = listener.local_addr().unwrap();
            let worker = respond_once(listener, response);
            let error = request_server_shutdown(address, Some("process_test")).unwrap_err();
            worker.join().unwrap();
            assert!(error.starts_with(reason), "{error}");
        }
    }

    #[test]
    fn server_health_probe_accepts_authenticated_healthy_response() {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .expect("test health server should bind to an ephemeral port");
        let address = listener
            .local_addr()
            .expect("test health server should expose its address");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener
                .accept()
                .expect("test health server should accept one probe");
            let mut request = [0_u8; 512];
            let read = stream
                .read(&mut request)
                .expect("test health server should read the probe");
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 16\r\nConnection: close\r\n\r\n{\"healthy\":true}")
                .expect("test health server should write a success response");
            String::from_utf8_lossy(&request[..read]).into_owned()
        });

        let health = probe_server_health(
            address,
            Duration::from_secs(1),
            Some("Basic b3BlbmNvcnZ1czpzZWNyZXQ="),
        )
        .expect("successful health response should be readable");
        let request = server.join().expect("test health server should finish");

        assert_eq!(health, ServerHealth::Healthy);
        assert!(request.starts_with("GET /global/health HTTP/1.1\r\n"));
        assert!(request.contains("\r\nAuthorization: Basic b3BlbmNvcnZ1czpzZWNyZXQ=\r\n"));
    }

    #[test]
    fn health_probe_preserves_database_failure_fields() {
        for key in ["backup_path", "backupPath"] {
            let listener = TcpListener::bind((LOCAL_SERVER_HOST, 0)).unwrap();
            let address = listener.local_addr().unwrap();
            let body = serde_json::json!({
                "healthy": false,
                "databaseUnavailable": {
                    "code": "SCHEMA_MIGRATION_FAILED", "message": "upgrade failed",
                    "path": "data/history.db", "operation": "migrate",
                    (key): "backup/history.db"
                }
            });
            let worker = respond_once(listener, http_response("200 OK", &body.to_string()));
            let health = probe_server_health(address, Duration::from_secs(1), None).unwrap();
            worker.join().unwrap();
            assert_eq!(
                health,
                ServerHealth::DatabaseUnavailable(DatabaseUnavailable {
                    code: "SCHEMA_MIGRATION_FAILED".into(),
                    message: "upgrade failed".into(),
                    path: Some("data/history.db".into()),
                    operation: Some("migrate".into()),
                    backup_path: Some("backup/history.db".into()),
                })
            );
        }
    }

    #[test]
    fn server_health_probe_reports_http_success_with_unhealthy_payload() {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .expect("test health server should bind to an ephemeral port");
        let address = listener
            .local_addr()
            .expect("test health server should expose its address");
        let server = thread::spawn(move || {
            let (mut stream, _) = listener
                .accept()
                .expect("test health server should accept one probe");
            let mut request = [0_u8; 512];
            let bytes_read = stream
                .read(&mut request)
                .expect("test health server should read the probe");
            assert!(bytes_read > 0);
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 17\r\nConnection: close\r\n\r\n{\"healthy\":false}")
                .expect("test health server should write an unhealthy response");
        });

        let health = probe_server_health(address, Duration::from_secs(1), None)
            .expect("unhealthy health response should be readable");
        server.join().expect("test health server should finish");

        assert_eq!(
            health,
            ServerHealth::Unhealthy("health endpoint reported unhealthy".to_string())
        );
    }
}
