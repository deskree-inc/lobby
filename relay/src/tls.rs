//! TLS for the relay: the certificate and key of `LOBBY_RELAY_CERT` and `LOBBY_RELAY_KEY`, read
//! again on request, and a stream that does its handshake in the connection's own task.

use std::ffi::OsString;
use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, ready};

use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer};
use tokio_rustls::{Accept, TlsAcceptor, server};

const CERT: &str = "LOBBY_RELAY_CERT";
const KEY: &str = "LOBBY_RELAY_KEY";

/// The most TLS bytes rustls holds for one connection on their way out, and the most plaintext it
/// holds before the handshake ends. A client that does not read cannot make it grow past this.
/// What rustls holds of what comes in is bounded by rustls itself: a handshake message of at most
/// 64 KiB, one record, and 16 KiB of plaintext, after which it reads no more until that is taken.
const TLS_BUFFER: usize = 64 * 1024;

/// The certificate chain and key the relay serves `wss://` with, and the two files they came
/// from, so they can be read again.
pub struct Tls {
    cert: PathBuf,
    key: PathBuf,
    config: Mutex<Arc<ServerConfig>>,
}

impl Tls {
    /// Reads `LOBBY_RELAY_CERT` and `LOBBY_RELAY_KEY` through `var` (the environment, in the
    /// program) and the two files they name. Neither set is plain WebSocket: `Ok(None)`. The error
    /// names the variable at fault and never holds a path or a file's contents.
    pub fn from_vars(var: impl Fn(&str) -> Option<OsString>) -> Result<Option<Tls>, String> {
        let (cert, key) = match (var(CERT), var(KEY)) {
            (None, None) => return Ok(None),
            (Some(_), None) => return Err(one_without_the_other(CERT, KEY)),
            (None, Some(_)) => return Err(one_without_the_other(KEY, CERT)),
            (Some(cert), Some(key)) => (PathBuf::from(cert), PathBuf::from(key)),
        };
        let config = load(&cert, &key)?;
        Ok(Some(Tls {
            cert,
            key,
            config: Mutex::new(Arc::new(config)),
        }))
    }

    /// Reads both files again. When both are read and usable, new connections get them; otherwise
    /// the certificate in use is kept. Open connections are never touched.
    pub fn reload(&self) -> Result<(), String> {
        let config = load(&self.cert, &self.key)?;
        *self.config.lock().unwrap_or_else(|e| e.into_inner()) = Arc::new(config);
        Ok(())
    }

    /// A TLS stream over `tcp` with the certificate in use now. Nothing is read or written until
    /// the stream is first used.
    pub(crate) fn stream(&self, tcp: TcpStream) -> Stream {
        let config = self
            .config
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let accept = TlsAcceptor::from(config)
            .accept_with(tcp, |conn| conn.set_buffer_limit(Some(TLS_BUFFER)));
        Stream::Handshake(accept)
    }
}

fn one_without_the_other(set: &str, unset: &str) -> String {
    format!("{set} is set but {unset} is not: set both for wss://, or neither for plain WebSocket")
}

fn load(cert: &Path, key: &Path) -> Result<ServerConfig, String> {
    let read =
        |name: &str, path: &Path| std::fs::read(path).map_err(|e| unreadable(name, e.kind()));
    let (cert, key) = (read(CERT, cert)?, read(KEY, key)?);
    let chain = CertificateDer::pem_slice_iter(&cert)
        .collect::<Result<Vec<_>, _>>()
        .ok()
        .filter(|chain| !chain.is_empty())
        .ok_or_else(|| format!("{CERT} names a file that holds no PEM certificate"))?;
    let key = PrivateKeyDer::from_pem_slice(&key)
        .map_err(|_| format!("{KEY} names a file that holds no PEM private key"))?;
    ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(chain, key)
        .map_err(|e| {
            format!("{CERT} and {KEY} name a certificate and key that cannot be used together: {e}")
        })
}

fn unreadable(name: &str, kind: io::ErrorKind) -> String {
    format!("{name} names a file that cannot be read: {kind}")
}

/// A TLS connection whose handshake runs on its first read or write, so that it runs in the
/// connection's own task and inside the time that connection has to finish its upgrade.
pub(crate) enum Stream {
    Handshake(Accept<TcpStream>),
    Ready(server::TlsStream<TcpStream>),
    Failed,
}

impl Stream {
    /// Runs `f` on the TLS stream once the handshake is done.
    fn with_tls<T>(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        f: impl FnOnce(Pin<&mut server::TlsStream<TcpStream>>, &mut Context<'_>) -> Poll<io::Result<T>>,
    ) -> Poll<io::Result<T>> {
        let this = self.get_mut();
        if let Stream::Handshake(accept) = this {
            *this = match ready!(Pin::new(accept).poll(cx)) {
                Ok(tls) => Stream::Ready(tls),
                Err(e) => {
                    *this = Stream::Failed;
                    return Poll::Ready(Err(e));
                }
            };
        }
        match this {
            Stream::Ready(tls) => f(Pin::new(tls), cx),
            _ => Poll::Ready(Err(io::ErrorKind::NotConnected.into())),
        }
    }
}

impl AsyncRead for Stream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        self.with_tls(cx, |tls, cx| tls.poll_read(cx, buf))
    }
}

impl AsyncWrite for Stream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        self.with_tls(cx, |tls, cx| tls.poll_write(cx, buf))
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.with_tls(cx, |tls, cx| tls.poll_flush(cx))
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.with_tls(cx, |tls, cx| tls.poll_shutdown(cx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::atomic::{AtomicU32, Ordering};

    /// A folder of its own under the system's temp folder, removed when dropped.
    struct Folder(PathBuf);

    impl Folder {
        fn new() -> Folder {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let n = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir()
                .join(format!("lobby-relay-tls-unit-{}-{n}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap();
            Folder(path)
        }

        /// Writes `contents` to `name` in the folder, and gives its path.
        fn file(&self, name: &str, contents: &str) -> String {
            let path = self.0.join(name);
            std::fs::write(&path, contents).unwrap();
            path.to_str().unwrap().to_string()
        }

        fn missing(&self, name: &str) -> String {
            self.0.join(name).to_str().unwrap().to_string()
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A PEM section that parses as one but holds no real certificate or key.
    fn section(label: &str) -> String {
        format!("-----BEGIN {label}-----\nAAAA\n-----END {label}-----\n")
    }

    fn read(vars: &[(&str, &str)]) -> Result<Option<Tls>, String> {
        Tls::from_vars(|name| {
            vars.iter()
                .find(|(n, _)| *n == name)
                .map(|(_, v)| OsString::from(v))
        })
    }

    fn error(vars: &[(&str, &str)]) -> String {
        match read(vars) {
            Err(e) => e,
            Ok(_) => panic!("{vars:?} started"),
        }
    }

    #[test]
    fn neither_setting_is_plain_websocket() {
        assert!(read(&[]).unwrap().is_none());
    }

    #[test]
    fn one_setting_without_the_other_stops_the_start_with_words_that_say_which() {
        assert_eq!(
            error(&[(CERT, "cert.pem")]),
            "LOBBY_RELAY_CERT is set but LOBBY_RELAY_KEY is not: set both for wss://, or neither for plain WebSocket"
        );
        assert_eq!(
            error(&[(KEY, "key.pem")]),
            "LOBBY_RELAY_KEY is set but LOBBY_RELAY_CERT is not: set both for wss://, or neither for plain WebSocket"
        );
    }

    #[test]
    fn a_file_that_cannot_be_read_stops_the_start_naming_its_variable() {
        let folder = Folder::new();
        let key = folder.file("key.pem", &section("PRIVATE KEY"));
        assert_eq!(
            error(&[(CERT, &folder.missing("cert.pem")), (KEY, &key)]),
            "LOBBY_RELAY_CERT names a file that cannot be read: entity not found"
        );
        let cert = folder.file("cert.pem", &section("CERTIFICATE"));
        assert_eq!(
            error(&[(CERT, &cert), (KEY, &folder.missing("gone.pem"))]),
            "LOBBY_RELAY_KEY names a file that cannot be read: entity not found"
        );
    }

    #[test]
    fn a_file_without_its_pem_section_stops_the_start_naming_its_variable() {
        let folder = Folder::new();
        let cert = folder.file("cert.pem", &section("CERTIFICATE"));
        let key = folder.file("key.pem", &section("PRIVATE KEY"));
        let nothing = folder.file("nothing.pem", "not PEM at all\n");
        let broken = folder.file("broken.pem", "-----BEGIN CERTIFICATE-----\nAAAA\n");
        for bad in [&nothing, &broken, &key] {
            assert_eq!(
                error(&[(CERT, bad), (KEY, &key)]),
                "LOBBY_RELAY_CERT names a file that holds no PEM certificate"
            );
        }
        for bad in [&nothing, &cert] {
            assert_eq!(
                error(&[(CERT, &cert), (KEY, bad)]),
                "LOBBY_RELAY_KEY names a file that holds no PEM private key"
            );
        }
    }

    #[test]
    fn a_certificate_and_key_rustls_will_not_use_together_stop_the_start_naming_both() {
        let folder = Folder::new();
        let cert = folder.file("cert.pem", &section("CERTIFICATE"));
        let key = folder.file("key.pem", &section("PRIVATE KEY"));
        let e = error(&[(CERT, &cert), (KEY, &key)]);
        assert!(
            e.starts_with(
                "LOBBY_RELAY_CERT and LOBBY_RELAY_KEY name a certificate and key that cannot be used together: "
            ),
            "{e}"
        );
    }

    #[test]
    fn no_start_error_holds_a_path_or_a_files_contents() {
        let folder = Folder::new();
        let cert = folder.file("cert.pem", &section("CERTIFICATE"));
        let key = folder.file("key.pem", &section("PRIVATE KEY"));
        let nothing = folder.file("nothing.pem", "not PEM at all\n");
        let gone = folder.missing("gone.pem");
        for vars in [
            [(CERT, &gone), (KEY, &key)],
            [(CERT, &cert), (KEY, &gone)],
            [(CERT, &nothing), (KEY, &key)],
            [(CERT, &cert), (KEY, &nothing)],
            [(CERT, &cert), (KEY, &key)],
        ] {
            let vars = vars.map(|(n, v)| (n, v.as_str()));
            let e = error(&vars);
            for secret in [folder.0.to_str().unwrap(), "AAAA", "not PEM"] {
                assert!(!e.contains(secret), "{e}");
            }
        }
    }
}
