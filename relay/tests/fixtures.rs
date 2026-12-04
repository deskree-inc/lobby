//! The relay against its recorded exchanges, and the cases the security review of Task 79 left open.
//! Every relay here listens on 127.0.0.1 on a port the system picks.

use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use lobby_relay::{Limits, Tuning, serve, serve_with};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::time::{Instant, timeout};
use tokio_tungstenite::tungstenite::error::ProtocolError;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, client_async, connect_async};

const WAIT: Duration = Duration::from_secs(5);
const SESSION: &str = "5e55101d000000000000000000000b01";
const HOST_TOKEN: &str = "70ce0000000000000000000000000b00";

thread_local! {
    /// The rate the relay this test started tells each Lobby. Each test runs on a thread of its own.
    static RATE: std::cell::Cell<u64> = const { std::cell::Cell::new(1048576) };
}

/// The `limits` of `opened`, `joined` and `resumed`, from the relay this test started.
fn limits() -> String {
    let rate = RATE.with(|r| r.get());
    format!(r#""limits":{{"maxMessageBytes":65536,"bytesPerSecond":{rate}}}"#)
}

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// What a client sees next on its connection.
#[derive(Debug, PartialEq)]
enum Got {
    Text(String),
    Binary(Vec<u8>),
    Closed,
}

async fn start(tuning: Tuning) -> u16 {
    start_with(Limits::default(), tuning).await
}

async fn start_with(limits: Limits, tuning: Tuning) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    RATE.with(|r| r.set(limits.bytes_per_second));
    tokio::spawn(serve_with(listener, limits, tuning));
    port
}

/// A relay whose rate no test reaches, for a test that sends tens of megabytes at once.
async fn start_unthrottled() -> u16 {
    let limits = Limits {
        bytes_per_second: u64::MAX,
        ..Limits::default()
    };
    start_with(limits, Tuning::default()).await
}

async fn start_default() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    RATE.with(|r| r.set(Limits::default().bytes_per_second));
    tokio::spawn(serve(listener, Limits::default()));
    port
}

async fn connect(port: u16) -> Ws {
    connect_to(&format!("ws://127.0.0.1:{port}/")).await
}

async fn connect_to(url: &str) -> Ws {
    timeout(WAIT, connect_async(url))
        .await
        .expect("connecting timed out")
        .expect("connecting failed")
        .0
}

/// The next frame on a connection. A Close frame, the end of the stream or a reset all count as closed.
async fn next(ws: &mut Ws) -> Result<Got, String> {
    loop {
        let item = timeout(WAIT, ws.next())
            .await
            .map_err(|_| "no frame within 5 seconds".to_string())?;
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

fn is_close(e: &WsError) -> bool {
    match e {
        WsError::ConnectionClosed | WsError::AlreadyClosed => true,
        WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake) => true,
        WsError::Io(io) => io.kind() == std::io::ErrorKind::ConnectionReset,
        _ => false,
    }
}

async fn recv(ws: &mut Ws) -> Got {
    next(ws).await.unwrap()
}

async fn send_text(ws: &mut Ws, text: &str) {
    ws.send(Message::text(text)).await.unwrap();
}

async fn send_bytes(ws: &mut Ws, bytes: Vec<u8>) {
    ws.send(Message::binary(bytes)).await.unwrap();
}

async fn expect_text(ws: &mut Ws, text: &str) {
    assert_eq!(recv(ws).await, Got::Text(text.to_string()));
}

async fn expect_closed(ws: &mut Ws) {
    assert_eq!(recv(ws).await, Got::Closed);
}

/// Proves nothing else was waiting on the connection: the next frame after `ping` is `pong`.
async fn ping_pong(ws: &mut Ws) {
    send_text(ws, r#"{"t":"ping"}"#).await;
    expect_text(ws, r#"{"t":"pong"}"#).await;
}

fn open(session: &str, token: &str) -> String {
    format!(r#"{{"t":"open","v":1,"session":"{session}","token":"{token}"}}"#)
}

fn join(session: &str, token: &str) -> String {
    format!(r#"{{"t":"join","v":1,"session":"{session}","token":"{token}"}}"#)
}

fn resume(session: &str, token: &str) -> String {
    format!(r#"{{"t":"resume","v":1,"session":"{session}","token":"{token}"}}"#)
}

fn guest_token(n: u32) -> String {
    format!("70ce00000000000000000000{n:08x}")
}

fn opened() -> String {
    format!(r#"{{"t":"opened","you":0,{}}}"#, limits())
}

fn joined(you: u32) -> String {
    format!(r#"{{"t":"joined","you":{you},{}}}"#, limits())
}

fn resumed(you: u32) -> String {
    format!(r#"{{"t":"resumed","you":{you},{}}}"#, limits())
}

fn arrived(p: u32) -> String {
    format!(r#"{{"t":"arrived","participant":{p}}}"#)
}

fn left(p: u32) -> String {
    format!(r#"{{"t":"left","participant":{p}}}"#)
}

fn refused(code: &str) -> String {
    format!(r#"{{"t":"refused","code":"{code}"}}"#)
}

const HOST_LEFT: &str = r#"{"t":"ended","reason":"host-left"}"#;

fn frame(kind: u8, participant: u32, body: &[u8]) -> Vec<u8> {
    let mut f = vec![kind];
    f.extend_from_slice(&participant.to_be_bytes());
    f.extend_from_slice(body);
    f
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

/// A client with a small receive buffer, for one that stops reading.
async fn slow_connect(port: u16) -> Ws {
    let socket = TcpSocket::new_v4().unwrap();
    socket.set_recv_buffer_size(4096).unwrap();
    let stream = socket
        .connect(format!("127.0.0.1:{port}").parse().unwrap())
        .await
        .unwrap();
    let url = format!("ws://127.0.0.1:{port}/");
    client_async(url.as_str(), MaybeTlsStream::Plain(stream))
        .await
        .unwrap()
        .0
}

/// A host with an open session.
async fn host(port: u16, session: &str) -> Ws {
    let mut h = connect(port).await;
    send_text(&mut h, &open(session, HOST_TOKEN)).await;
    expect_text(&mut h, &opened()).await;
    h
}

/// A guest that joins as `you`, with the host told.
async fn guest(port: u16, session: &str, h: &mut Ws, you: u32) -> Ws {
    let mut g = connect(port).await;
    send_text(&mut g, &join(session, &guest_token(you))).await;
    expect_text(&mut g, &joined(you)).await;
    expect_text(h, &arrived(you)).await;
    g
}

// ---------------------------------------------------------------------------
// The fixture player

type Conns = HashMap<(String, u64), Ws>;

async fn play(file: &str, steps: &[serde_json::Value], limits: Limits) -> Result<(), String> {
    let port = start_with(limits, Tuning::default()).await;
    play_at(&format!("ws://127.0.0.1:{port}/"), file, steps)
        .await
        .map(|_| ())
}

/// Plays a recording against the relay at `url`, and hands back the connections still open.
async fn play_at(url: &str, file: &str, steps: &[serde_json::Value]) -> Result<Conns, String> {
    let mut conns = Conns::new();
    for (i, step) in steps.iter().enumerate() {
        let fail = |m: String| format!("{file} step {i}: {m}");
        let n = step.get("n").and_then(|n| n.as_u64()).unwrap_or(1);
        let from = step["from"]
            .as_str()
            .ok_or_else(|| fail("no from".into()))?;
        if from == "relay" {
            let to = step["to"].as_str().ok_or_else(|| fail("no to".into()))?;
            let key = (to.to_string(), n);
            let ws = conns
                .get_mut(&key)
                .ok_or_else(|| fail("no connection".into()))?;
            let got = next(ws).await.map_err(&fail)?;
            let want = if let Some(t) = step.get("text") {
                Got::Text(t.as_str().unwrap().to_string())
            } else if let Some(h) = step.get("hex") {
                Got::Binary(from_hex(h.as_str().unwrap()))
            } else {
                Got::Closed
            };
            if got != want {
                return Err(fail(format!("expected {want:?}, got {got:?}")));
            }
            if want == Got::Closed {
                conns.remove(&key);
            }
        } else {
            let key = (from.to_string(), n);
            if step.get("close").is_some() {
                conns.remove(&key);
                continue;
            }
            if !conns.contains_key(&key) {
                conns.insert(key.clone(), connect_to(url).await);
            }
            let ws = conns.get_mut(&key).unwrap();
            let sent = if let Some(t) = step.get("text") {
                ws.send(Message::text(t.as_str().unwrap())).await
            } else {
                let h = step["hex"].as_str().ok_or_else(|| fail("no hex".into()))?;
                ws.send(Message::binary(from_hex(h))).await
            };
            sent.map_err(|e| fail(format!("send failed: {e}")))?;
        }
    }
    for ((role, n), ws) in conns.iter_mut() {
        let fail = |m: String| format!("{file} after the last step, {role} {n}: {m}");
        ws.send(Message::text(r#"{"t":"ping"}"#))
            .await
            .map_err(|e| fail(format!("send failed: {e}")))?;
        let got = next(ws).await.map_err(&fail)?;
        if got != Got::Text(r#"{"t":"pong"}"#.into()) {
            return Err(fail(format!("expected pong, got {got:?}")));
        }
    }
    Ok(conns)
}

#[tokio::test]
async fn every_recorded_exchange_plays_back_exactly() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures");
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    let mut played = 0;
    for path in files {
        let file = format!("fixtures/{}", path.file_name().unwrap().to_string_lossy());
        let text = std::fs::read_to_string(&path).unwrap();
        let recording: serde_json::Value =
            serde_json::from_str(&text).unwrap_or_else(|e| panic!("{file}: not JSON: {e}"));
        if recording.get("relay").is_some() {
            continue;
        }
        let steps = recording["steps"].as_array().unwrap();
        if let Err(e) = play(&file, steps, Limits::default()).await {
            panic!("{e}");
        }
        played += 1;
    }
    assert!(played >= 12, "only {played} recordings played");
}

/// The one test that contacts a relay it did not start, such as the container (relay/README.md).
#[tokio::test]
#[ignore = "needs a running relay at RELAY_UNDER_TEST"]
async fn a_recorded_exchange_plays_back_exactly_against_a_running_relay() {
    let url = std::env::var("RELAY_UNDER_TEST")
        .expect("set RELAY_UNDER_TEST to the ws:// address of a running relay");
    let file = "fixtures/data.json";
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
    let recording: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let steps = recording["steps"].as_array().unwrap();
    let mut conns = play_at(&url, file, steps)
        .await
        .unwrap_or_else(|e| panic!("{e}"));
    // The host leaves, so the relay holds no session and the test can run again at once.
    let h = conns
        .get_mut(&("host".to_string(), 1))
        .expect("the host's connection");
    send_text(h, r#"{"t":"leave"}"#).await;
    expect_closed(h).await;
}

/// The limits a recording's `relay` object names, each by its name in the specification.
fn limits_named(file: &str, settings: &serde_json::Value) -> Limits {
    let mut limits = Limits::default();
    let settings = settings
        .as_object()
        .unwrap_or_else(|| panic!("{file}: relay is not an object"));
    for (name, value) in settings {
        let number = || {
            value
                .as_u64()
                .unwrap_or_else(|| panic!("{file}: {name} is not a whole number"))
        };
        let count = || u32::try_from(number()).unwrap();
        match name.as_str() {
            "sessionsPerAddress" => limits.sessions_per_address = count(),
            "connectionsPerAddress" => limits.connections_per_address = count(),
            "participantsPerSession" => limits.participants_per_session = count(),
            "maxMessageBytes" => limits.max_message_bytes = number(),
            "bytesPerSecond" => limits.bytes_per_second = number(),
            "idleSeconds" => limits.idle_seconds = number(),
            "accessKey" => {
                let key = value.as_str();
                limits.access_key = Some(
                    key.unwrap_or_else(|| panic!("{file}: accessKey is not a string"))
                        .into(),
                );
            }
            _ => panic!("{file}: unknown setting {name}"),
        }
    }
    limits
}

#[tokio::test]
async fn every_recorded_exchange_that_needs_a_limit_or_the_access_key_plays_back_exactly() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures");
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    let mut played = Vec::new();
    for path in files {
        let file = format!("fixtures/{}", path.file_name().unwrap().to_string_lossy());
        let text = std::fs::read_to_string(&path).unwrap();
        let recording: serde_json::Value =
            serde_json::from_str(&text).unwrap_or_else(|e| panic!("{file}: not JSON: {e}"));
        let Some(settings) = recording.get("relay") else {
            continue;
        };
        let limits = limits_named(&file, settings);
        let steps = recording["steps"].as_array().unwrap();
        if let Err(e) = play(&file, steps, limits).await {
            panic!("{e}");
        }
        played.push(file);
    }
    assert_eq!(
        played,
        [
            "fixtures/refused-access-key.json",
            "fixtures/refused-address-limit.json",
            "fixtures/refused-session-full.json",
            "fixtures/refused-too-fast.json",
            "fixtures/refused-too-large.json",
        ]
    );
}

// ---------------------------------------------------------------------------
// The plan's tests

#[tokio::test]
async fn a_guests_frame_reaches_the_host_with_the_guests_number_whatever_number_the_guest_wrote() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let mut g1 = guest(port, SESSION, &mut h, 1).await;
    let mut g2 = guest(port, SESSION, &mut h, 2).await;
    for (me, other, ws) in [(1u32, 2u32, &mut g1), (2, 1, &mut g2)] {
        let written = [0, 7, me, other, u32::MAX];
        for (i, p) in written.iter().enumerate() {
            let kind = if i % 2 == 0 { 1 } else { 2 };
            send_bytes(ws, frame(kind, *p, &[0xbe, 0xef, me as u8, i as u8])).await;
        }
        for i in 0..written.len() {
            let kind = if i % 2 == 0 { 1 } else { 2 };
            assert_eq!(
                recv(&mut h).await,
                Got::Binary(frame(kind, me, &[0xbe, 0xef, me as u8, i as u8]))
            );
        }
    }
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn a_frame_for_a_participant_who_is_away_is_dropped_and_nothing_is_kept() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let g = guest(port, SESSION, &mut h, 1).await;
    drop(g);
    send_bytes(&mut h, frame(1, 1, &[0xaa, 1])).await;
    send_bytes(&mut h, frame(2, 1, &[0xaa, 2])).await;
    send_bytes(&mut h, frame(1, 0, &[0xaa, 3])).await;
    send_bytes(&mut h, frame(1, 99, &[0xaa, 4])).await;
    ping_pong(&mut h).await;
    let mut g = connect(port).await;
    send_text(&mut g, &resume(SESSION, &guest_token(1))).await;
    expect_text(&mut g, &resumed(1)).await;
    send_bytes(&mut h, frame(1, 1, &[0x5a, 0x5a])).await;
    assert_eq!(recv(&mut g).await, Got::Binary(frame(1, 0, &[0x5a, 0x5a])));
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn the_host_leaving_ends_the_session_for_every_guest() {
    // (a) The host sends leave.
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let mut g1 = guest(port, SESSION, &mut h, 1).await;
    let mut g2 = guest(port, SESSION, &mut h, 2).await;
    send_text(&mut h, r#"{"t":"leave"}"#).await;
    for g in [&mut g1, &mut g2] {
        expect_text(g, HOST_LEFT).await;
        expect_closed(g).await;
    }
    expect_closed(&mut h).await;

    // (b) The host's connection is lost and the resume window passes.
    let port = start(Tuning {
        resume_window: Duration::from_millis(200),
        ..Tuning::default()
    })
    .await;
    let mut h = host(port, SESSION).await;
    let mut g1 = guest(port, SESSION, &mut h, 1).await;
    let mut g2 = guest(port, SESSION, &mut h, 2).await;
    drop(h);
    for g in [&mut g1, &mut g2] {
        expect_text(g, HOST_LEFT).await;
        expect_closed(g).await;
    }
    let mut g3 = connect(port).await;
    send_text(&mut g3, &join(SESSION, &guest_token(3))).await;
    expect_text(&mut g3, &refused("no-session")).await;
    expect_closed(&mut g3).await;
}

#[tokio::test]
async fn resume_within_30_seconds_keeps_the_participants_number_and_after_it_is_refused_with_no_session()
 {
    assert_eq!(Tuning::default().resume_window, Duration::from_secs(30));
    assert_eq!(Tuning::default().first_guest_number, 1);

    // (a) Within the window.
    let port = start(Tuning::default()).await;
    let mut h = host(port, SESSION).await;
    let g = guest(port, SESSION, &mut h, 1).await;
    drop(g);
    let mut g = connect(port).await;
    send_text(&mut g, &resume(SESSION, &guest_token(1))).await;
    expect_text(&mut g, &resumed(1)).await;
    ping_pong(&mut h).await;
    let mut wrong = connect(port).await;
    send_text(&mut wrong, &resume(SESSION, &guest_token(9))).await;
    expect_text(&mut wrong, &refused("no-session")).await;
    expect_closed(&mut wrong).await;
    ping_pong(&mut g).await;

    // (b) After the window.
    let port = start(Tuning {
        resume_window: Duration::from_millis(200),
        ..Tuning::default()
    })
    .await;
    let mut h = host(port, SESSION).await;
    let g = guest(port, SESSION, &mut h, 1).await;
    drop(g);
    expect_text(&mut h, &left(1)).await;
    let mut g = connect(port).await;
    send_text(&mut g, &resume(SESSION, &guest_token(1))).await;
    expect_text(&mut g, &refused("no-session")).await;
    expect_closed(&mut g).await;
}

#[tokio::test]
async fn an_unknown_control_message_closes_the_connection() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let bad = [
        r#"{"t":"hello"}"#,
        "not json at all",
        r#"{"t":"ping","x":1}"#,
    ];
    for (i, text) in bad.iter().enumerate() {
        // Before a place.
        let mut c = connect(port).await;
        send_text(&mut c, text).await;
        expect_closed(&mut c).await;

        // After a place: the guest is closed, the host told, and the place is gone.
        let you = i as u32 + 1;
        let mut g = guest(port, SESSION, &mut h, you).await;
        send_text(&mut g, text).await;
        expect_closed(&mut g).await;
        expect_text(&mut h, &left(you)).await;
        let mut again = connect(port).await;
        send_text(&mut again, &resume(SESSION, &guest_token(you))).await;
        expect_text(&mut again, &refused("no-session")).await;
        expect_closed(&mut again).await;
    }
    ping_pong(&mut h).await;
}

// ---------------------------------------------------------------------------
// The security review's calls

#[tokio::test]
async fn a_connection_the_relay_closes_loses_its_place_at_once() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let mut g1 = guest(port, SESSION, &mut h, 1).await;
    let mut g2 = guest(port, SESSION, &mut h, 2).await;

    send_bytes(&mut g1, vec![1, 0, 0]).await;
    expect_closed(&mut g1).await;
    expect_text(&mut h, &left(1)).await;

    send_bytes(&mut g2, frame(3, 0, &[1, 2])).await;
    expect_closed(&mut g2).await;
    expect_text(&mut h, &left(2)).await;

    let mut g3 = guest(port, SESSION, &mut h, 3).await;
    let mut g4 = guest(port, SESSION, &mut h, 4).await;
    send_text(&mut h, r#"{"t":"hello"}"#).await;
    expect_closed(&mut h).await;
    for g in [&mut g3, &mut g4] {
        expect_text(g, HOST_LEFT).await;
        expect_closed(g).await;
    }
}

#[tokio::test]
async fn a_join_with_a_token_already_held_in_the_session_is_closed_and_changes_nothing() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let g1 = guest(port, SESSION, &mut h, 1).await;
    drop(g1);
    for token in [HOST_TOKEN.to_string(), guest_token(1)] {
        let mut c = connect(port).await;
        send_text(&mut c, &join(SESSION, &token)).await;
        expect_closed(&mut c).await;
    }
    ping_pong(&mut h).await;
    let _g2 = guest(port, SESSION, &mut h, 2).await;
}

#[tokio::test]
async fn a_resume_that_is_not_well_formed_is_closed_and_a_well_formed_one_for_an_unknown_session_gets_no_session()
 {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let _g = guest(port, SESSION, &mut h, 1).await;
    let short = &guest_token(1)[..31];
    let extra = format!(
        r#"{{"t":"resume","v":1,"session":"{SESSION}","token":"{}","x":1}}"#,
        guest_token(1)
    );
    for text in [resume(SESSION, short), extra] {
        let mut c = connect(port).await;
        send_text(&mut c, &text).await;
        expect_closed(&mut c).await;
    }
    let mut c = connect(port).await;
    send_text(
        &mut c,
        &resume("5e55101d0000000000000000000ffff1", &guest_token(1)),
    )
    .await;
    expect_text(&mut c, &refused("no-session")).await;
    expect_closed(&mut c).await;
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn a_v_other_than_1_gets_version_whatever_else_the_message_holds() {
    let port = start_default().await;
    let mut texts = Vec::new();
    for t in ["open", "join", "resume"] {
        for v in ["2", r#""1""#, "1.0"] {
            texts.push(format!(
                r#"{{"t":"{t}","v":{v},"session":"{SESSION}","token":"{HOST_TOKEN}"}}"#
            ));
        }
    }
    texts.push(r#"{"t":"join","v":2,"session":"nope","token":"x","extra":true}"#.to_string());
    for text in &texts {
        let mut c = connect(port).await;
        send_text(&mut c, text).await;
        expect_text(&mut c, &refused("version")).await;
        expect_closed(&mut c).await;
    }

    let mut h = host(port, SESSION).await;
    let mut g1 = guest(port, SESSION, &mut h, 1).await;
    let mut g2 = guest(port, SESSION, &mut h, 2).await;
    send_text(
        &mut h,
        &format!(r#"{{"t":"open","v":2,"session":"{SESSION}","token":"{HOST_TOKEN}"}}"#),
    )
    .await;
    expect_text(&mut h, &refused("version")).await;
    expect_closed(&mut h).await;
    for g in [&mut g1, &mut g2] {
        expect_text(g, HOST_LEFT).await;
        expect_closed(g).await;
    }
}

#[tokio::test]
async fn a_drop_naming_nobody_is_ignored() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let mut g1 = guest(port, SESSION, &mut h, 1).await;
    let mut g2 = guest(port, SESSION, &mut h, 2).await;
    send_text(&mut g2, r#"{"t":"leave"}"#).await;
    expect_closed(&mut g2).await;
    expect_text(&mut h, &left(2)).await;
    for p in [0, 5, 2] {
        send_text(&mut h, &format!(r#"{{"t":"drop","participant":{p}}}"#)).await;
    }
    ping_pong(&mut h).await;
    send_bytes(&mut h, frame(1, 1, &[7, 7])).await;
    assert_eq!(recv(&mut g1).await, Got::Binary(frame(1, 0, &[7, 7])));

    for (i, p) in ["-1", "4294967296", r#""1""#].iter().enumerate() {
        let session = format!("5e55101d0000000000000000000c000{i}");
        let mut h = host(port, &session).await;
        send_text(&mut h, &format!(r#"{{"t":"drop","participant":{p}}}"#)).await;
        expect_closed(&mut h).await;
    }
}

#[tokio::test]
async fn a_session_that_has_handed_out_every_number_refuses_the_next_join_with_session_full() {
    let port = start(Tuning {
        first_guest_number: u32::MAX,
        ..Tuning::default()
    })
    .await;
    let mut h = host(port, SESSION).await;
    let _g = guest(port, SESSION, &mut h, u32::MAX).await;
    let mut c = connect(port).await;
    send_text(&mut c, &join(SESSION, &guest_token(7))).await;
    expect_text(&mut c, &refused("session-full")).await;
    expect_closed(&mut c).await;
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn a_resume_replaces_a_connection_that_still_looks_open_and_closes_it_with_no_frame() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let mut first = guest(port, SESSION, &mut h, 1).await;
    let mut second = connect(port).await;
    send_text(&mut second, &resume(SESSION, &guest_token(1))).await;
    expect_text(&mut second, &resumed(1)).await;
    expect_closed(&mut first).await;
    ping_pong(&mut h).await;
    send_bytes(&mut h, frame(1, 1, &[0xc0, 0xff, 0xee])).await;
    assert_eq!(
        recv(&mut second).await,
        Got::Binary(frame(1, 0, &[0xc0, 0xff, 0xee]))
    );
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn a_receiver_that_does_not_read_loses_fast_frames_and_is_closed_by_a_reliable_one() {
    // The host sends 32 MB at once, far past the default rate this test is not about.
    let port = start_unthrottled().await;
    let mut h = host(port, SESSION).await;

    // A guest with a small receive buffer that stops reading once it has joined.
    let mut g = slow_connect(port).await;
    send_text(&mut g, &join(SESSION, &guest_token(1))).await;
    expect_text(&mut g, &joined(1)).await;
    expect_text(&mut h, &arrived(1)).await;

    const SIZE: usize = 60_000;
    let sent = (32 * 1024 * 1024usize).div_ceil(SIZE);
    let body = vec![0xfa; SIZE - 5];
    for _ in 0..sent {
        send_bytes(&mut h, frame(2, 1, &body)).await;
    }
    ping_pong(&mut h).await;
    send_bytes(&mut h, frame(1, 1, &body)).await;
    expect_text(&mut h, &left(1)).await;
    // The host is not closed for its guest's queue.
    ping_pong(&mut h).await;

    let mut received = 0;
    while let Got::Binary(_) = recv(&mut g).await {
        received += 1;
    }
    assert!(received < sent, "{received} of {sent} frames arrived");
}

#[tokio::test]
async fn the_log_holds_only_session_lines_with_no_token_session_id_or_payload() {
    let mut child = tokio::process::Command::new(env!("CARGO_BIN_EXE_lobby-relay"))
        .env("LOBBY_RELAY_LISTEN", "127.0.0.1:0")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stderr.take().unwrap()).lines();
    let mut log = Vec::new();
    let first = timeout(WAIT, lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let port: u16 = first
        .strip_prefix("lobby-relay listening on 127.0.0.1:")
        .unwrap_or_else(|| panic!("start line was {first:?}"))
        .parse()
        .unwrap();
    assert_ne!(port, 0);
    log.push(first);

    let payload = [0xd1, 0x5c, 0x10, 0x5e, 0xd0];
    let mut h = host(port, SESSION).await;
    let mut g = guest(port, SESSION, &mut h, 1).await;
    send_bytes(&mut h, frame(1, 1, &payload)).await;
    assert_eq!(recv(&mut g).await, Got::Binary(frame(1, 0, &payload)));
    send_bytes(&mut g, frame(2, 0, &payload)).await;
    assert_eq!(recv(&mut h).await, Got::Binary(frame(2, 1, &payload)));
    send_text(&mut h, r#"{"t":"leave"}"#).await;
    expect_closed(&mut h).await;

    loop {
        let line = timeout(WAIT, lines.next_line())
            .await
            .expect("no session ended line within 5 seconds")
            .unwrap()
            .expect("the program stopped");
        let done = line.contains("session ended");
        log.push(line);
        if done {
            break;
        }
    }
    child.kill().await.unwrap();
    while let Ok(Ok(Some(line))) = timeout(WAIT, lines.next_line()).await {
        log.push(line);
    }

    let matches = |line: &str, rest: &str| {
        line.strip_prefix("time=")
            .and_then(|l| l.split_once(' '))
            .is_some_and(|(secs, tail)| {
                !secs.is_empty() && secs.bytes().all(|b| b.is_ascii_digit()) && tail == rest
            })
    };
    assert_eq!(log.len(), 3, "log was {log:?}");
    assert!(matches(&log[1], "session opened participants=1"), "{log:?}");
    assert!(matches(&log[2], "session ended participants=2"), "{log:?}");
    let all = log.join("\n");
    for secret in [
        SESSION.to_string(),
        HOST_TOKEN.to_string(),
        guest_token(1),
        to_hex(&payload),
    ] {
        assert!(!all.contains(&secret), "the log holds {secret}");
    }
}

// ---------------------------------------------------------------------------
// The size cap, the queue rule for the host, the handshake and control text

const MAX: usize = 65536;

#[tokio::test]
async fn a_message_of_exactly_the_size_limit_is_delivered_and_closes_nobody() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let mut g = guest(port, SESSION, &mut h, 1).await;
    let body = vec![0x3c; MAX - 5];
    send_bytes(&mut g, frame(1, 0, &body)).await;
    assert_eq!(recv(&mut h).await, Got::Binary(frame(1, 1, &body)));
    send_bytes(&mut h, frame(1, 1, &body)).await;
    assert_eq!(recv(&mut g).await, Got::Binary(frame(1, 0, &body)));
    ping_pong(&mut h).await;
    ping_pong(&mut g).await;
}

#[tokio::test]
async fn a_message_over_the_size_limit_closes_its_sender_and_the_session_goes_on() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let mut g1 = guest(port, SESSION, &mut h, 1).await;
    let mut g2 = guest(port, SESSION, &mut h, 2).await;
    let mut g3 = guest(port, SESSION, &mut h, 3).await;

    // Far over the limit, and one byte over it.
    for (ws, you, len) in [(&mut g1, 1, 1024 * 1024), (&mut g3, 3, MAX + 1)] {
        let _ = ws
            .send(Message::binary(frame(1, 0, &vec![0x0b; len - 5])))
            .await;
        expect_text(ws, &refused("too-large")).await;
        expect_closed(ws).await;
        expect_text(&mut h, &left(you)).await;
    }

    ping_pong(&mut h).await;
    send_bytes(&mut h, frame(1, 2, &[1, 2, 3])).await;
    assert_eq!(recv(&mut g2).await, Got::Binary(frame(1, 0, &[1, 2, 3])));
    send_bytes(&mut g2, frame(1, 0, &[4, 5, 6])).await;
    assert_eq!(recv(&mut h).await, Got::Binary(frame(1, 2, &[4, 5, 6])));
    ping_pong(&mut g2).await;
}

#[tokio::test]
async fn a_guest_flooding_a_host_that_does_not_read_is_itself_closed_and_the_session_goes_on() {
    // Guest 1 sends 32 MB at once, far past the default rate this test is not about.
    let port = start_unthrottled().await;
    let mut h = slow_connect(port).await;
    send_text(&mut h, &open(SESSION, HOST_TOKEN)).await;
    expect_text(&mut h, &opened()).await;
    let mut g1 = guest(port, SESSION, &mut h, 1).await;
    let mut g2 = guest(port, SESSION, &mut h, 2).await;

    // The host stops reading while guest 1 floods it with reliable frames.
    const SIZE: usize = 60_000;
    let sent = (32 * 1024 * 1024usize).div_ceil(SIZE);
    let body = vec![0xf1; SIZE - 5];
    for _ in 0..sent {
        if g1.send(Message::binary(frame(1, 0, &body))).await.is_err() {
            break;
        }
    }
    expect_closed(&mut g1).await;

    // The host reads its backlog, then hears that guest 1 left, and is still open.
    let mut received = 0;
    loop {
        match recv(&mut h).await {
            Got::Binary(_) => received += 1,
            Got::Text(t) => {
                assert_eq!(t, left(1));
                break;
            }
            Got::Closed => panic!("the host was closed"),
        }
    }
    assert!(received < sent, "{received} of {sent} frames arrived");
    ping_pong(&mut h).await;
    send_bytes(&mut h, frame(1, 2, &[9])).await;
    assert_eq!(recv(&mut g2).await, Got::Binary(frame(1, 0, &[9])));
    send_bytes(&mut g2, frame(1, 0, &[8])).await;
    assert_eq!(recv(&mut h).await, Got::Binary(frame(1, 2, &[8])));
}

#[tokio::test]
async fn a_connection_that_does_not_finish_the_upgrade_within_10_seconds_is_dropped() {
    let port = start_default().await;
    let mut raw = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let began = Instant::now();
    // The one wait over 5 seconds: the relay's handshake time is 10 seconds, and Tuning has no
    // field for it.
    let mut buf = [0u8; 16];
    let read = timeout(Duration::from_secs(13), raw.read(&mut buf))
        .await
        .expect("the connection was still open after 13 seconds");
    assert!(matches!(read, Ok(0)) || read.is_err(), "{read:?}");
    assert!(
        began.elapsed() >= Duration::from_secs(9),
        "dropped too soon"
    );
}

#[tokio::test]
async fn control_text_over_4_kb_closes_the_connection_without_being_parsed() {
    let port = start_default().await;
    let mut h = host(port, SESSION).await;
    let nested = |len: usize| {
        let depth = (len - r#"{"t":"ping","x":}"#.len()) / 2;
        let text = format!(
            r#"{{"t":"ping","x":{}{}}}"#,
            "[".repeat(depth),
            "]".repeat(depth)
        );
        assert_eq!(text.len(), len);
        text
    };
    for len in [4095, 4097, 60001] {
        let mut c = connect(port).await;
        send_text(&mut c, &nested(len)).await;
        expect_closed(&mut c).await;
    }
    // A guest holding a place is closed the same way, and loses it.
    let mut g = guest(port, SESSION, &mut h, 1).await;
    send_text(&mut g, &nested(4097)).await;
    expect_closed(&mut g).await;
    expect_text(&mut h, &left(1)).await;
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn serve_refuses_a_message_size_larger_than_a_queue_can_hold() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let limits = Limits {
        max_message_bytes: 1_048_577,
        ..Limits::default()
    };
    let result = timeout(WAIT, serve_with(listener, limits, Tuning::default()))
        .await
        .expect("serve kept running");
    assert_eq!(result.unwrap_err().kind(), std::io::ErrorKind::InvalidInput);
}

/// A host with a small receive buffer that has stopped reading, and a session with `guests`
/// guests (numbers 2 onwards). Guest 1 filled the host's socket buffers with fast frames, then
/// left, so that what the relay queues for the host from here on stays queued.
async fn stalled_host(port: u16, guests: u32) -> (Ws, Vec<Ws>) {
    let mut h = slow_connect(port).await;
    send_text(&mut h, &open(SESSION, HOST_TOKEN)).await;
    expect_text(&mut h, &opened()).await;
    let mut filler = guest(port, SESSION, &mut h, 1).await;
    let mut gs = Vec::new();
    for you in 2..2 + guests {
        gs.push(guest(port, SESSION, &mut h, you).await);
    }
    const SIZE: usize = 60_000;
    let body = vec![0xf0; SIZE - 5];
    for _ in 0..(32 * 1024 * 1024usize).div_ceil(SIZE) {
        send_bytes(&mut filler, frame(2, 0, &body)).await;
    }
    ping_pong(&mut filler).await;
    send_text(&mut filler, r#"{"t":"leave"}"#).await;
    expect_closed(&mut filler).await;
    (h, gs)
}

/// Sends `count` tiny frames of `kind`, then waits for `pong`, so the relay has handled them all.
async fn tiny_frames(ws: &mut Ws, kind: u8, count: usize) {
    for i in 0..count {
        send_bytes(ws, frame(kind, 0, &[i as u8])).await;
    }
    ping_pong(ws).await;
}

/// Reads the host's backlog until `until` is true of what it has seen. Every text frame must be
/// one of `allowed`.
async fn read_backlog(h: &mut Ws, allowed: &[String], mut until: impl FnMut(&Got) -> bool) {
    loop {
        let got = recv(h).await;
        match &got {
            Got::Text(t) => assert!(allowed.contains(t), "the host got {t}"),
            Got::Binary(_) => {}
            Got::Closed => panic!("the host was closed"),
        }
        if until(&got) {
            return;
        }
    }
}

#[tokio::test]
async fn a_second_guests_frame_is_delivered_while_the_flooder_is_closed() {
    // stalled_host's filler sends 32 MB at once, far past the default rate this test is not about.
    let port = start_unthrottled().await;
    let (mut h, mut gs) = stalled_host(port, 2).await;
    let mut quiet = gs.pop().unwrap();
    let mut flooder = gs.pop().unwrap();

    // Guest 2 fills its own allowance with fast frames; the rest are dropped.
    tiny_frames(&mut flooder, 2, 200).await;
    // Guest 3's one reliable frame has room in its own allowance.
    send_bytes(&mut quiet, frame(1, 0, &[0x51, 0x7e])).await;
    ping_pong(&mut quiet).await;
    // Guest 2's reliable frame is over its own allowance: guest 2 is closed.
    send_bytes(&mut flooder, frame(1, 0, &[0xff])).await;
    expect_closed(&mut flooder).await;
    ping_pong(&mut quiet).await;

    let (mut delivered, mut told, mut flooded) = (false, false, 0);
    read_backlog(&mut h, &[left(1), left(2)], |got| {
        if let Got::Binary(b) = got {
            delivered |= *b == frame(1, 3, &[0x51, 0x7e]);
            flooded += usize::from(b[1..5] == 2u32.to_be_bytes());
        }
        told |= *got == Got::Text(left(2));
        delivered && told
    })
    .await;
    assert_eq!(flooded, 64, "guest 2's frames that reached the host");
    ping_pong(&mut h).await;
    send_bytes(&mut h, frame(1, 3, &[7])).await;
    assert_eq!(recv(&mut quiet).await, Got::Binary(frame(1, 0, &[7])));
}

#[tokio::test]
async fn many_tiny_frames_reach_a_guests_frame_allowance() {
    // stalled_host's filler sends 32 MB at once, far past the default rate this test is not about.
    let port = start_unthrottled().await;
    let (mut h, mut gs) = stalled_host(port, 2).await;
    let mut tiny = gs.pop().unwrap();
    let mut large = gs.pop().unwrap();

    // Guest 2 queues one large frame. Guest 3 queues 64 tiny reliable frames and is still open.
    send_bytes(&mut large, frame(1, 0, &vec![0x1a; 60_000 - 5])).await;
    ping_pong(&mut large).await;
    tiny_frames(&mut tiny, 1, 64).await;
    // The 65th is over its frame allowance, though it holds only 64 bytes.
    send_bytes(&mut tiny, frame(1, 0, &[0x41])).await;
    expect_closed(&mut tiny).await;
    ping_pong(&mut large).await;

    let (mut big, mut from_tiny) = (false, 0);
    read_backlog(&mut h, &[left(1), left(3)], |got| {
        if let Got::Binary(b) = got {
            big |= b.len() == 60_000 && b[1..5] == 2u32.to_be_bytes();
            from_tiny += usize::from(b[1..5] == 3u32.to_be_bytes());
        }
        *got == Got::Text(left(3))
    })
    .await;
    assert!(big, "guest 2's frame did not reach the host");
    assert_eq!(from_tiny, 64);
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn an_away_guest_keeps_its_place_through_another_guests_flood() {
    // stalled_host's filler sends 32 MB at once, far past the default rate this test is not about.
    let port = start_unthrottled().await;
    let (mut h, mut gs) = stalled_host(port, 2).await;
    let mut flooder = gs.pop().unwrap();
    let mut away = gs.pop().unwrap();

    // Guest 2 queues tiny frames for the host, then closes its connection itself. The end of its
    // stream comes only once the relay has marked its place away.
    tiny_frames(&mut away, 2, 30).await;
    away.close(None).await.unwrap();
    while let Got::Text(_) | Got::Binary(_) = recv(&mut away).await {}

    // Guest 3 floods the host with tiny reliable frames until it is closed itself.
    for i in 0..2000u32 {
        if flooder
            .send(Message::binary(frame(1, 0, &i.to_be_bytes())))
            .await
            .is_err()
        {
            break;
        }
    }
    expect_closed(&mut flooder).await;

    read_backlog(&mut h, &[left(1), left(3)], |got| {
        *got == Got::Text(left(3))
    })
    .await;
    ping_pong(&mut h).await;

    // Guest 2's place is still there.
    let mut back = connect(port).await;
    send_text(&mut back, &resume(SESSION, &guest_token(2))).await;
    expect_text(&mut back, &resumed(2)).await;
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn a_guest_inside_its_allowance_loses_nothing_while_another_fills_its_own_and_leaves() {
    // stalled_host's filler sends 32 MB at once, far past the default rate this test is not about.
    let port = start_unthrottled().await;
    let (mut h, mut gs) = stalled_host(port, 2).await;
    let mut steady = gs.pop().unwrap();
    let mut leaver = gs.pop().unwrap();

    // Guest 2 fills its allowance with reliable frames and leaves; guest 3 sends 30 meanwhile.
    for i in 0..64u8 {
        send_bytes(&mut leaver, frame(1, 0, &[0x2, i])).await;
        if i < 30 {
            send_bytes(&mut steady, frame(1, 0, &[0x3, i])).await;
        }
    }
    ping_pong(&mut leaver).await;
    send_text(&mut leaver, r#"{"t":"leave"}"#).await;
    expect_closed(&mut leaver).await;
    ping_pong(&mut steady).await;

    // The host reads every frame of both, in order, then guest 2's `left`, and is still open.
    let (mut from_leaver, mut from_steady) = (Vec::new(), Vec::new());
    read_backlog(&mut h, &[left(1), left(2)], |got| {
        if let Got::Binary(b) = got {
            match u32::from_be_bytes(b[1..5].try_into().unwrap()) {
                2 => from_leaver.push(b[6]),
                3 => from_steady.push(b[6]),
                _ => {}
            }
        }
        *got == Got::Text(left(2))
    })
    .await;
    assert_eq!(from_leaver, (0..64).collect::<Vec<u8>>());
    assert_eq!(from_steady, (0..30).collect::<Vec<u8>>());
    ping_pong(&mut h).await;
    ping_pong(&mut steady).await;
    send_bytes(&mut h, frame(1, 3, &[9])).await;
    assert_eq!(recv(&mut steady).await, Got::Binary(frame(1, 0, &[9])));
}

#[tokio::test]
async fn a_client_streaming_websocket_pings_without_reading_gets_a_bounded_answer() {
    // 40 MB of WebSocket Pings at once, far past the default rate this test is not about.
    let port = start_unthrottled().await;
    let mut h = host(port, SESSION).await;

    // 40 MB of WebSocket Ping frames, each with the largest payload, and nothing read.
    let mut c = slow_connect(port).await;
    const PAYLOAD: usize = 125;
    let pings = 40 * 1024 * 1024 / PAYLOAD;
    for i in 0..pings {
        let ping = Message::Ping(vec![0x70; PAYLOAD].into());
        let sent = if i % 1000 == 999 {
            c.send(ping).await
        } else {
            c.feed(ping).await
        };
        if sent.is_err() {
            break;
        }
    }
    let _ = c.send(Message::text(r#"{"t":"ping"}"#)).await;

    // The relay answered only what its write buffer and the sockets hold: far fewer pongs.
    let mut pongs = 0usize;
    loop {
        match timeout(WAIT, c.next())
            .await
            .expect("no frame within 5 seconds")
        {
            Some(Ok(Message::Pong(_))) => pongs += 1,
            Some(Ok(Message::Text(t))) => {
                assert_eq!(t.as_str(), r#"{"t":"pong"}"#);
                break;
            }
            Some(Ok(_)) => {}
            None => break,
            Some(Err(e)) if is_close(&e) => break,
            Some(Err(e)) => panic!("read error {e}"),
        }
    }
    assert!(
        pongs * (PAYLOAD + 2) < 8 * 1024 * 1024,
        "{pongs} pongs for {pings} pings"
    );

    // Everyone else is served as before.
    ping_pong(&mut h).await;
}
