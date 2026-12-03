//! The relay over TLS (Task 109). Each test makes its own certificates with the system's `openssl`
//! in a temp folder of its own, runs the built program on 127.0.0.1 on a port the system picks, and
//! connects to nothing else.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::{TcpSocket, TcpStream};
use tokio::process::{Child, ChildStderr};
use tokio::time::{Instant, timeout, timeout_at};
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
use tokio_rustls::rustls::{self, ClientConfig, ClientConnection, RootCertStore};
use tokio_rustls::{TlsConnector, client::TlsStream};
use tokio_tungstenite::tungstenite::error::ProtocolError;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{WebSocketStream, client_async, connect_async};

/// How long a test waits for something it expects. It waits on what it expects, never on quiet, so
/// a machine under load only makes it slower.
const WAIT: Duration = Duration::from_secs(10);
const SESSION: &str = "5e55101d000000000000000000000c01";
const HOST_TOKEN: &str = "70ce0000000000000000000000000c00";
const RATE: u64 = 1048576;
const UNTHROTTLED: u64 = u64::MAX;

type Wss = WebSocketStream<TlsStream<TcpStream>>;

/// What a client sees next on its connection.
#[derive(Debug, PartialEq)]
enum Got {
    Text(String),
    Binary(Vec<u8>),
    Closed,
}

// ---------------------------------------------------------------------------
// Certificates

/// A folder of its own under the system's temp folder, removed when dropped.
struct Folder(PathBuf);

impl Folder {
    fn new() -> Folder {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("lobby-relay-tls-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&path).unwrap();
        Folder(path)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A test CA, and a server certificate for 127.0.0.1 it signed, with that certificate's key.
struct Pair {
    ca: PathBuf,
    cert: PathBuf,
    key: PathBuf,
}

fn openssl(folder: &Path, args: &[&str]) {
    let out = std::process::Command::new("openssl")
        .args(args)
        .current_dir(folder)
        .stdin(Stdio::null())
        .output()
        .expect("cargo test needs openssl on PATH");
    assert!(
        out.status.success(),
        "openssl {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Makes a CA and a server certificate in `name` under `folder`.
fn pair(folder: &Folder, name: &str) -> Pair {
    let dir = folder.path(name);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("server.ext"),
        "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n",
    )
    .unwrap();
    let subject = format!("/CN=lobby relay test CA {name}");
    for args in [
        &[
            "ecparam",
            "-name",
            "prime256v1",
            "-genkey",
            "-noout",
            "-out",
            "ca.key",
        ][..],
        &[
            "req", "-new", "-x509", "-key", "ca.key", "-out", "ca.pem", "-days", "2", "-subj",
            &subject,
        ],
        &[
            "ecparam",
            "-name",
            "prime256v1",
            "-genkey",
            "-noout",
            "-out",
            "server.key",
        ],
        &[
            "req",
            "-new",
            "-key",
            "server.key",
            "-out",
            "server.csr",
            "-subj",
            "/CN=127.0.0.1",
        ],
        &[
            "x509",
            "-req",
            "-in",
            "server.csr",
            "-CA",
            "ca.pem",
            "-CAkey",
            "ca.key",
            "-set_serial",
            "1",
            "-days",
            "2",
            "-extfile",
            "server.ext",
            "-out",
            "server.pem",
        ],
    ] {
        openssl(&dir, args);
    }
    Pair {
        ca: dir.join("ca.pem"),
        cert: dir.join("server.pem"),
        key: dir.join("server.key"),
    }
}

/// Copies `pair`'s certificate and key over the two files the relay reads.
fn install(pair: &Pair, cert: &Path, key: &Path) {
    std::fs::copy(&pair.cert, cert).unwrap();
    std::fs::copy(&pair.key, key).unwrap();
}

// ---------------------------------------------------------------------------
// The program

/// The built program, its first line on standard error, and the lines after it.
struct Relay {
    child: Child,
    first: String,
    lines: Lines<BufReader<ChildStderr>>,
}

impl Relay {
    /// Runs the built program with `vars` and none of the relay's other settings.
    async fn run(vars: &[(&str, &OsStr)]) -> Relay {
        let mut command = tokio::process::Command::new(env!("CARGO_BIN_EXE_lobby-relay"));
        for name in [
            "LOBBY_RELAY_SESSIONS_PER_ADDRESS",
            "LOBBY_RELAY_CONNECTIONS_PER_ADDRESS",
            "LOBBY_RELAY_PARTICIPANTS_PER_SESSION",
            "LOBBY_RELAY_MAX_MESSAGE_BYTES",
            "LOBBY_RELAY_BYTES_PER_SECOND",
            "LOBBY_RELAY_IDLE_SECONDS",
            "LOBBY_RELAY_ACCESS_KEY",
            "LOBBY_RELAY_TRUST_FORWARDED",
            "LOBBY_RELAY_CERT",
            "LOBBY_RELAY_KEY",
        ] {
            command.env_remove(name);
        }
        let mut child = command
            .env("LOBBY_RELAY_LISTEN", "127.0.0.1:0")
            .envs(vars.iter().copied())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stderr.take().unwrap()).lines();
        let first = timeout(WAIT, lines.next_line())
            .await
            .expect("no first line")
            .unwrap()
            .unwrap_or_default();
        Relay {
            child,
            first,
            lines,
        }
    }

    /// A relay serving `wss://` with `cert` and `key`, and its port.
    async fn tls(cert: &Path, key: &Path, rate: u64) -> (Relay, u16) {
        let rate = rate.to_string();
        let relay = Relay::run(&[
            ("LOBBY_RELAY_CERT", cert.as_os_str()),
            ("LOBBY_RELAY_KEY", key.as_os_str()),
            ("LOBBY_RELAY_BYTES_PER_SECOND", OsStr::new(&rate)),
        ])
        .await;
        let port = relay
            .first
            .strip_prefix("lobby-relay listening on 127.0.0.1:")
            .and_then(|rest| rest.strip_suffix(" for wss://"))
            .unwrap_or_else(|| panic!("start line was {:?}", relay.first))
            .parse()
            .unwrap();
        (relay, port)
    }

    /// The program's exit status and its first line, for a program that is to stop at start.
    async fn stopped(vars: &[(&str, &OsStr)]) -> String {
        let mut relay = Relay::run(vars).await;
        let status = timeout(WAIT, relay.child.wait())
            .await
            .expect("the relay kept running")
            .unwrap();
        assert!(!status.success());
        relay.first
    }

    fn hang_up(&self) {
        let pid = self.child.id().unwrap().to_string();
        let status = std::process::Command::new("kill")
            .args(["-HUP", &pid])
            .status()
            .unwrap();
        assert!(status.success());
    }

    /// The program's resident memory, in kilobytes, as `ps` gives it.
    fn resident_kb(&self) -> u64 {
        let pid = self.child.id().unwrap().to_string();
        let out = std::process::Command::new("ps")
            .args(["-o", "rss=", "-p", &pid])
            .output()
            .unwrap();
        String::from_utf8(out.stdout)
            .unwrap()
            .trim()
            .parse()
            .unwrap()
    }

    /// The next line that starts `lobby-relay: `, skipping the session lines.
    async fn next_word(&mut self) -> String {
        loop {
            let line = timeout(WAIT, self.lines.next_line())
                .await
                .expect("no line within the wait")
                .unwrap()
                .expect("the program stopped");
            if line.starts_with("lobby-relay: ") {
                return line;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Clients

fn client_config(ca: &Path) -> ClientConfig {
    let mut roots = RootCertStore::empty();
    for cert in CertificateDer::pem_file_iter(ca).unwrap() {
        roots.add(cert.unwrap()).unwrap();
    }
    ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth()
}

fn server_name() -> ServerName<'static> {
    ServerName::try_from("127.0.0.1").unwrap()
}

#[derive(Debug)]
enum Failed {
    Tls(std::io::Error),
    WebSocket(WsError),
}

/// A `wss://` connection over `tcp` from a client whose only root is `ca`.
async fn wss_over(tcp: TcpStream, port: u16, ca: &Path) -> Result<Wss, Failed> {
    let connector = TlsConnector::from(Arc::new(client_config(ca)));
    let tls = connector
        .connect(server_name(), tcp)
        .await
        .map_err(Failed::Tls)?;
    let url = format!("wss://127.0.0.1:{port}/");
    client_async(url.as_str(), tls)
        .await
        .map(|(ws, _)| ws)
        .map_err(Failed::WebSocket)
}

async fn try_wss(port: u16, ca: &Path) -> Result<Wss, Failed> {
    let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    timeout(WAIT, wss_over(tcp, port, ca))
        .await
        .expect("connecting timed out")
}

async fn wss(port: u16, ca: &Path) -> Wss {
    try_wss(port, ca).await.expect("connecting failed")
}

/// A `wss://` client with a small receive buffer, for one that stops reading.
async fn slow_wss(port: u16, ca: &Path) -> Wss {
    let socket = TcpSocket::new_v4().unwrap();
    socket.set_recv_buffer_size(4096).unwrap();
    let tcp = socket
        .connect(format!("127.0.0.1:{port}").parse().unwrap())
        .await
        .unwrap();
    timeout(WAIT, wss_over(tcp, port, ca))
        .await
        .expect("connecting timed out")
        .expect("connecting failed")
}

/// That connecting failed in TLS, on the certificate, before any WebSocket.
fn assert_untrusted(result: Result<Wss, Failed>) {
    match result {
        Err(Failed::Tls(e)) => {
            let inner = e.get_ref().and_then(|e| e.downcast_ref::<rustls::Error>());
            assert!(
                matches!(inner, Some(rustls::Error::InvalidCertificate(_))),
                "{e:?}"
            );
        }
        Err(Failed::WebSocket(e)) => panic!("not a TLS error: {e}"),
        Ok(_) => panic!("a client that does not trust the certificate connected"),
    }
}

fn is_close(e: &WsError) -> bool {
    match e {
        WsError::ConnectionClosed | WsError::AlreadyClosed => true,
        WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake) => true,
        // A connection the relay drops ends with no TLS close_notify.
        WsError::Io(io) => matches!(
            io.kind(),
            std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::UnexpectedEof
        ),
        _ => false,
    }
}

/// The next frame on a connection. A Close frame, the end of the stream or a reset all count as closed.
async fn next(ws: &mut Wss) -> Result<Got, String> {
    loop {
        let item = timeout(WAIT, ws.next())
            .await
            .map_err(|_| "no frame within the wait".to_string())?;
        return match item {
            None => Ok(Got::Closed),
            Some(Ok(Message::Text(t))) => Ok(Got::Text(t.to_string())),
            Some(Ok(Message::Binary(b))) => Ok(Got::Binary(b.to_vec())),
            Some(Ok(Message::Close(_))) => Ok(Got::Closed),
            Some(Ok(_)) => continue,
            Some(Err(e)) if is_close(&e) => Ok(Got::Closed),
            Some(Err(e)) => Err(format!("read error {e}")),
        };
    }
}

async fn recv(ws: &mut Wss) -> Got {
    next(ws).await.unwrap()
}

async fn send_text(ws: &mut Wss, text: &str) {
    ws.send(Message::text(text)).await.unwrap();
}

async fn send_bytes(ws: &mut Wss, bytes: Vec<u8>) {
    ws.send(Message::binary(bytes)).await.unwrap();
}

async fn expect_text(ws: &mut Wss, text: &str) {
    assert_eq!(recv(ws).await, Got::Text(text.to_string()));
}

/// Proves nothing else was waiting on the connection: the next frame after `ping` is `pong`.
async fn ping_pong(ws: &mut Wss) {
    send_text(ws, r#"{"t":"ping"}"#).await;
    expect_text(ws, r#"{"t":"pong"}"#).await;
}

fn limits(rate: u64) -> String {
    format!(r#""limits":{{"maxMessageBytes":65536,"bytesPerSecond":{rate}}}"#)
}

fn guest_token(n: u32) -> String {
    format!("70ce00000000000000000000{n:08x}")
}

fn frame(kind: u8, participant: u32, body: &[u8]) -> Vec<u8> {
    let mut f = vec![kind];
    f.extend_from_slice(&participant.to_be_bytes());
    f.extend_from_slice(body);
    f
}

fn from_hex(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

/// A host with an open session, over `wss://`.
async fn host(port: u16, ca: &Path, rate: u64) -> Wss {
    let mut h = wss(port, ca).await;
    let open = format!(r#"{{"t":"open","v":1,"session":"{SESSION}","token":"{HOST_TOKEN}"}}"#);
    send_text(&mut h, &open).await;
    expect_text(
        &mut h,
        &format!(r#"{{"t":"opened","you":0,{}}}"#, limits(rate)),
    )
    .await;
    h
}

/// Guest `g` joined over `g`'s connection, with the host told.
async fn join(g: &mut Wss, h: &mut Wss, you: u32, rate: u64) {
    let token = guest_token(you);
    let join = format!(r#"{{"t":"join","v":1,"session":"{SESSION}","token":"{token}"}}"#);
    send_text(g, &join).await;
    let joined = format!(r#"{{"t":"joined","you":{you},{}}}"#, limits(rate));
    expect_text(g, &joined).await;
    expect_text(h, &format!(r#"{{"t":"arrived","participant":{you}}}"#)).await;
}

/// A data frame each way between host and guest 1, and a ping each.
async fn exchange(h: &mut Wss, g: &mut Wss, tag: u8) {
    send_bytes(h, frame(1, 1, &[tag])).await;
    assert_eq!(recv(g).await, Got::Binary(frame(1, 0, &[tag])));
    send_bytes(g, frame(2, 0, &[tag, tag])).await;
    assert_eq!(recv(h).await, Got::Binary(frame(2, 1, &[tag, tag])));
    ping_pong(h).await;
    ping_pong(g).await;
}

// ---------------------------------------------------------------------------
// The tests

#[tokio::test]
async fn a_client_that_trusts_the_certificate_plays_a_recorded_exchange_over_wss() {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    let (_relay, port) = Relay::tls(&a.cert, &a.key, RATE).await;

    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/data.json");
    let recording: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let steps = recording["steps"].as_array().unwrap();
    let mut conns: Vec<(String, Wss)> = Vec::new();
    for (i, step) in steps.iter().enumerate() {
        let from = step["from"].as_str().unwrap();
        if from == "relay" {
            let to = step["to"].as_str().unwrap();
            let (_, ws) = conns.iter_mut().find(|(role, _)| role == to).unwrap();
            let want = match (step.get("text"), step.get("hex")) {
                (Some(t), _) => Got::Text(t.as_str().unwrap().to_string()),
                (None, Some(h)) => Got::Binary(from_hex(h.as_str().unwrap())),
                (None, None) => Got::Closed,
            };
            assert_eq!(recv(ws).await, want, "data.json step {i}");
        } else {
            if !conns.iter().any(|(role, _)| role == from) {
                conns.push((from.to_string(), wss(port, &a.ca).await));
            }
            let (_, ws) = conns.iter_mut().find(|(role, _)| role == from).unwrap();
            match (step.get("text"), step.get("hex")) {
                (Some(t), _) => send_text(ws, t.as_str().unwrap()).await,
                (None, Some(h)) => send_bytes(ws, from_hex(h.as_str().unwrap())).await,
                (None, None) => panic!("data.json step {i} sends nothing"),
            }
        }
    }
    assert_eq!(conns.len(), 2);
    for (_, ws) in conns.iter_mut() {
        ping_pong(ws).await;
    }
}

#[tokio::test]
async fn a_client_that_does_not_trust_the_certificate_cannot_connect() {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    let other = pair(&folder, "other");
    let (_relay, port) = Relay::tls(&a.cert, &a.key, RATE).await;

    assert_untrusted(try_wss(port, &other.ca).await);
    // The relay is still serving.
    let mut h = host(port, &a.ca, RATE).await;
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn a_plain_ws_client_is_refused_when_a_certificate_is_set() {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    let (_relay, port) = Relay::tls(&a.cert, &a.key, RATE).await;

    let url = format!("ws://127.0.0.1:{port}/");
    let plain = timeout(Duration::from_secs(5), connect_async(url.as_str()))
        .await
        .expect("the plain client got no answer within 5 seconds");
    assert!(plain.is_err(), "a plain ws client connected");
    let mut h = host(port, &a.ca, RATE).await;
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn one_of_the_two_settings_without_the_other_stops_the_relay_with_words_that_say_which() {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    let line = Relay::stopped(&[("LOBBY_RELAY_CERT", a.cert.as_os_str())]).await;
    assert_eq!(
        line,
        "lobby-relay: LOBBY_RELAY_CERT is set but LOBBY_RELAY_KEY is not: set both for wss://, or neither for plain WebSocket"
    );
    let line = Relay::stopped(&[("LOBBY_RELAY_KEY", a.key.as_os_str())]).await;
    assert_eq!(
        line,
        "lobby-relay: LOBBY_RELAY_KEY is set but LOBBY_RELAY_CERT is not: set both for wss://, or neither for plain WebSocket"
    );
}

#[tokio::test]
async fn a_certificate_or_key_file_that_cannot_be_read_stops_the_relay_with_words_that_say_which() {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    let b = pair(&folder, "b");
    let missing = folder.path("missing.pem");
    let path = folder.0.to_str().unwrap();

    let line = Relay::stopped(&[
        ("LOBBY_RELAY_CERT", missing.as_os_str()),
        ("LOBBY_RELAY_KEY", a.key.as_os_str()),
    ])
    .await;
    assert!(line.starts_with("lobby-relay: "), "{line}");
    assert!(line.contains("LOBBY_RELAY_CERT"), "{line}");
    assert!(!line.contains("LOBBY_RELAY_KEY"), "{line}");
    assert!(!line.contains(path), "{line}");

    let line = Relay::stopped(&[
        ("LOBBY_RELAY_CERT", a.cert.as_os_str()),
        ("LOBBY_RELAY_KEY", missing.as_os_str()),
    ])
    .await;
    assert!(line.starts_with("lobby-relay: "), "{line}");
    assert!(line.contains("LOBBY_RELAY_KEY"), "{line}");
    assert!(!line.contains("LOBBY_RELAY_CERT"), "{line}");
    assert!(!line.contains(path), "{line}");

    // A certificate with another certificate's key.
    let line = Relay::stopped(&[
        ("LOBBY_RELAY_CERT", a.cert.as_os_str()),
        ("LOBBY_RELAY_KEY", b.key.as_os_str()),
    ])
    .await;
    assert!(line.starts_with("lobby-relay: "), "{line}");
    assert!(line.contains("LOBBY_RELAY_KEY"), "{line}");
    assert!(!line.contains(path), "{line}");
}

#[tokio::test]
async fn sighup_swaps_the_certificate_and_an_open_session_keeps_running() {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    let b = pair(&folder, "b");
    let (cert, key) = (folder.path("cert.pem"), folder.path("key.pem"));
    install(&a, &cert, &key);
    let (mut relay, port) = Relay::tls(&cert, &key, RATE).await;

    let mut h = host(port, &a.ca, RATE).await;
    let mut g = wss(port, &a.ca).await;
    join(&mut g, &mut h, 1, RATE).await;
    send_bytes(&mut h, frame(1, 1, &[0xa0])).await;
    assert_eq!(recv(&mut g).await, Got::Binary(frame(1, 0, &[0xa0])));

    install(&b, &cert, &key);
    relay.hang_up();
    assert_eq!(relay.next_word().await, "lobby-relay: certificate reloaded");

    // The open session goes on, over the connections made with certificate A.
    exchange(&mut h, &mut g, 0xb0).await;
    // New connections get certificate B.
    let mut fresh = wss(port, &b.ca).await;
    ping_pong(&mut fresh).await;
    assert_untrusted(try_wss(port, &a.ca).await);
}

#[tokio::test]
async fn a_sighup_with_a_file_that_cannot_be_read_keeps_the_certificate_in_use() {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    let (cert, key) = (folder.path("cert.pem"), folder.path("key.pem"));
    install(&a, &cert, &key);
    let (mut relay, port) = Relay::tls(&cert, &key, RATE).await;
    let mut h = host(port, &a.ca, RATE).await;

    std::fs::remove_file(&key).unwrap();
    relay.hang_up();
    let line = relay.next_word().await;
    assert!(
        line.starts_with("lobby-relay: kept the certificate in use: "),
        "{line}"
    );
    assert!(line.contains("LOBBY_RELAY_KEY"), "{line}");
    assert!(!line.contains(folder.0.to_str().unwrap()), "{line}");
    assert!(
        relay.child.try_wait().unwrap().is_none(),
        "the relay stopped"
    );

    ping_pong(&mut h).await;
    let mut fresh = wss(port, &a.ca).await;
    ping_pong(&mut fresh).await;
}

#[tokio::test]
async fn a_connection_that_never_finishes_the_tls_handshake_holds_up_no_one_and_is_dropped_within_10_seconds()
 {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    let (_relay, port) = Relay::tls(&a.cert, &a.key, RATE).await;

    let began = Instant::now();
    // One sends nothing, one the start of a record, and one a whole ClientHello and then nothing,
    // after the relay has answered it.
    let silent = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let mut partial = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    partial.write_all(&[0x16, 0x03, 0x01, 0x02]).await.unwrap();
    let mut hello = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let mut client = ClientConnection::new(Arc::new(client_config(&a.ca)), server_name()).unwrap();
    let mut bytes = Vec::new();
    client.write_tls(&mut bytes).unwrap();
    hello.write_all(&bytes).await.unwrap();

    // None of them holds up a client that does the whole handshake.
    let mut h = host(port, &a.ca, RATE).await;
    ping_pong(&mut h).await;

    // The relay drops each once the 10 seconds for the TLS handshake and the upgrade are up.
    for mut raw in [silent, partial, hello] {
        let mut buf = [0u8; 4096];
        let end = loop {
            let read = timeout_at(began + Duration::from_secs(12), raw.read(&mut buf))
                .await
                .expect("the connection was still open 12 seconds after it was made");
            match read {
                Ok(0) | Err(_) => break read,
                Ok(_) => {}
            }
        };
        assert!(matches!(end, Ok(0)) || end.is_err(), "{end:?}");
        assert!(
            began.elapsed() >= Duration::from_secs(9),
            "dropped too soon"
        );
    }
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn a_wss_receiver_that_does_not_read_is_closed_by_a_reliable_frame_and_the_session_goes_on() {
    let folder = Folder::new();
    let a = pair(&folder, "a");
    // The host sends 32 MB at once, far past the default rate this test is not about.
    let (relay, port) = Relay::tls(&a.cert, &a.key, UNTHROTTLED).await;
    let mut h = host(port, &a.ca, UNTHROTTLED).await;

    // A guest with a small receive buffer that stops reading once it has joined.
    let mut g = slow_wss(port, &a.ca).await;
    join(&mut g, &mut h, 1, UNTHROTTLED).await;
    let before = relay.resident_kb();

    const SIZE: usize = 60_000;
    let sent = (32 * 1024 * 1024usize).div_ceil(SIZE);
    let body = vec![0xfa; SIZE - 5];
    for _ in 0..sent {
        send_bytes(&mut h, frame(2, 1, &body)).await;
    }
    ping_pong(&mut h).await;
    // Every frame has been through the relay, and what waits for the guest is held to its queue
    // of 4 MB, the WebSocket and TLS buffers: far less than the 32 MB sent.
    let grown = relay.resident_kb().saturating_sub(before);
    assert!(grown < 16 * 1024, "the relay grew by {grown} KB");
    send_bytes(&mut h, frame(1, 1, &body)).await;
    expect_text(&mut h, r#"{"t":"left","participant":1}"#).await;
    // The host is not closed for its guest's queue.
    ping_pong(&mut h).await;

    let mut received = 0;
    while let Got::Binary(_) = recv(&mut g).await {
        received += 1;
    }
    assert!(received < sent, "{received} of {sent} frames arrived");
}
