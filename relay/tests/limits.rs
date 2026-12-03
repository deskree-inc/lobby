//! The relay's limits and its access key (Task 83). Every relay here listens on 127.0.0.1 on a
//! port the system picks; an address other than 127.0.0.1 reaches it only through the
//! `X-Forwarded-For` header of a relay that trusts it.

use std::process::Stdio;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use lobby_relay::{Limits, Tuning, serve_with};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::time::{Instant, sleep, sleep_until, timeout};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::error::ProtocolError;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, client_async, connect_async};

const WAIT: Duration = Duration::from_secs(5);
const HOST_LEFT: &str = r#"{"t":"ended","reason":"host-left"}"#;
const IDLE: &str = r#"{"t":"ended","reason":"idle"}"#;
const PING: &str = r#"{"t":"ping"}"#;
const PONG: &str = r#"{"t":"pong"}"#;
const LEAVE: &str = r#"{"t":"leave"}"#;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Debug, PartialEq)]
enum Got {
    Text(String),
    Binary(Vec<u8>),
    Closed,
}

async fn start(limits: Limits, tuning: Tuning) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(serve_with(listener, limits, tuning));
    port
}

async fn connect(port: u16) -> Ws {
    connect_as(port, &[]).await
}

/// A connection that sends one `X-Forwarded-For` header for each of `forwarded`.
async fn connect_as(port: u16, forwarded: &[&str]) -> Ws {
    let mut request = format!("ws://127.0.0.1:{port}/")
        .into_client_request()
        .unwrap();
    for value in forwarded {
        let value = value.parse().unwrap();
        request.headers_mut().append("x-forwarded-for", value);
    }
    timeout(WAIT, connect_async(request))
        .await
        .expect("connecting timed out")
        .expect("connecting failed")
        .0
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

fn is_close(e: &WsError) -> bool {
    match e {
        WsError::ConnectionClosed | WsError::AlreadyClosed => true,
        WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake) => true,
        WsError::Io(io) => io.kind() == std::io::ErrorKind::ConnectionReset,
        _ => false,
    }
}

/// The next text or binary frame on a connection, or that it closed.
async fn recv(ws: &mut Ws) -> Got {
    loop {
        let item = timeout(WAIT, ws.next())
            .await
            .expect("no frame within 5 seconds");
        return match item {
            None => Got::Closed,
            Some(Ok(Message::Text(t))) => Got::Text(t.to_string()),
            Some(Ok(Message::Binary(b))) => Got::Binary(b.to_vec()),
            Some(Ok(Message::Close(_))) => Got::Closed,
            Some(Ok(_)) => continue,
            Some(Err(e)) if is_close(&e) => Got::Closed,
            Some(Err(e)) => panic!("read error {e}"),
        };
    }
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

/// `refused` with `code`, then the close.
async fn expect_refused(ws: &mut Ws, code: &str) {
    expect_text(ws, &refused(code)).await;
    expect_closed(ws).await;
}

async fn ping_pong(ws: &mut Ws) {
    send_text(ws, PING).await;
    expect_text(ws, PONG).await;
}

/// Closes from the client's side and waits until the relay has let the connection go, so it no
/// longer counts toward its address.
async fn finish(mut ws: Ws) {
    let _ = ws.close(None).await;
    loop {
        match timeout(WAIT, ws.next())
            .await
            .expect("the relay kept the connection")
        {
            None | Some(Err(_)) => return,
            Some(Ok(_)) => {}
        }
    }
}

fn session(n: u32) -> String {
    format!("5e55101d{n:024x}")
}

fn token(n: u32) -> String {
    format!("70ce{n:028x}")
}

fn open(s: u32) -> String {
    format!(
        r#"{{"t":"open","v":1,"session":"{}","token":"{}"}}"#,
        session(s),
        token(0)
    )
}

fn open_with_key(s: u32, key: &str) -> String {
    format!(
        r#"{{"t":"open","v":1,"session":"{}","token":"{}","accessKey":"{key}"}}"#,
        session(s),
        token(0)
    )
}

fn join(s: u32, you: u32) -> String {
    format!(
        r#"{{"t":"join","v":1,"session":"{}","token":"{}"}}"#,
        session(s),
        token(you)
    )
}

fn resume(s: u32, you: u32) -> String {
    format!(
        r#"{{"t":"resume","v":1,"session":"{}","token":"{}"}}"#,
        session(s),
        token(you)
    )
}

fn limits_text(l: &Limits) -> String {
    format!(
        r#""limits":{{"maxMessageBytes":{},"bytesPerSecond":{}}}"#,
        l.max_message_bytes, l.bytes_per_second
    )
}

fn opened(l: &Limits) -> String {
    format!(r#"{{"t":"opened","you":0,{}}}"#, limits_text(l))
}

fn joined(you: u32, l: &Limits) -> String {
    format!(r#"{{"t":"joined","you":{you},{}}}"#, limits_text(l))
}

fn resumed(you: u32, l: &Limits) -> String {
    format!(r#"{{"t":"resumed","you":{you},{}}}"#, limits_text(l))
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

fn frame(kind: u8, participant: u32, body: &[u8]) -> Vec<u8> {
    let mut f = vec![kind];
    f.extend_from_slice(&participant.to_be_bytes());
    f.extend_from_slice(body);
    f
}

/// A host with session `s` open.
async fn host(port: u16, s: u32, l: &Limits) -> Ws {
    let mut h = connect(port).await;
    send_text(&mut h, &open(s)).await;
    expect_text(&mut h, &opened(l)).await;
    h
}

/// A guest that joins session `s` as `you`, with the host told.
async fn guest(port: u16, s: u32, h: &mut Ws, you: u32, l: &Limits) -> Ws {
    let mut g = connect(port).await;
    send_text(&mut g, &join(s, you)).await;
    expect_text(&mut g, &joined(you, l)).await;
    expect_text(h, &arrived(you)).await;
    g
}

// ---------------------------------------------------------------------------
// The plan's tests

#[tokio::test]
async fn the_sixth_session_from_one_address_is_refused() {
    let l = Limits::default();
    assert_eq!(l.sessions_per_address, 5);
    let port = start(l.clone(), Tuning::default()).await;
    let mut hosts = Vec::new();
    for s in 1..=5 {
        hosts.push(host(port, s, &l).await);
    }
    let mut sixth = connect(port).await;
    send_text(&mut sixth, &open(6)).await;
    expect_refused(&mut sixth, "address-limit").await;
    // The refused open opened nothing.
    let mut probe = connect(port).await;
    send_text(&mut probe, &join(6, 1)).await;
    expect_refused(&mut probe, "no-session").await;

    // The five are untouched, and once one ends, an open succeeds again.
    for h in &mut hosts {
        ping_pong(h).await;
    }
    let mut first = hosts.remove(0);
    send_text(&mut first, LEAVE).await;
    expect_closed(&mut first).await;
    let _again = host(port, 7, &l).await;
}

#[tokio::test]
async fn the_seventeenth_participant_is_refused_with_session_full() {
    let l = Limits::default();
    assert_eq!(l.participants_per_session, 16);
    // Fifteen joins from one address, past the join cap this test is not about.
    let tuning = Tuning {
        joins_per_address: u32::MAX,
        ..Tuning::default()
    };
    let port = start(l.clone(), tuning).await;
    let mut h = host(port, 1, &l).await;
    let mut guests = Vec::new();
    for you in 1..=15 {
        guests.push(guest(port, 1, &mut h, you, &l).await);
    }
    let mut seventeenth = connect(port).await;
    send_text(&mut seventeenth, &join(1, 16)).await;
    expect_refused(&mut seventeenth, "session-full").await;
    ping_pong(&mut h).await;
    for g in &mut guests {
        ping_pong(g).await;
    }
    // Once a guest leaves and the host has been sent its `left`, a join succeeds again.
    send_text(&mut guests[0], LEAVE).await;
    expect_text(&mut h, &left(1)).await;
    let _back = guest(port, 1, &mut h, 16, &l).await;
}

#[tokio::test]
async fn a_guest_that_leaves_and_joins_again_against_a_host_that_does_not_read_is_refused_with_session_full_once_every_place_is_held()
 {
    const FRAMES: usize = 64;
    const FRAME_BYTES: usize = 16_384;
    const ALLOWANCE_BYTES: usize = FRAMES * FRAME_BYTES;
    // The filler sends 32 MB at once and one address joins 17 times: past the default rate and
    // join cap, which this test is not about.
    let l = Limits {
        bytes_per_second: u64::MAX,
        ..Limits::default()
    };
    let tuning = Tuning {
        joins_per_address: u32::MAX,
        ..Tuning::default()
    };
    let port = start(l.clone(), tuning).await;

    // A host with a small receive buffer that reads nothing once guests 1 and 2 have arrived.
    let mut h = slow_connect(port).await;
    send_text(&mut h, &open(1)).await;
    expect_text(&mut h, &opened(&l)).await;
    let mut filler = guest(port, 1, &mut h, 1, &l).await;
    let mut steady = guest(port, 1, &mut h, 2, &l).await;
    // Guest 1 fills the host's socket and write buffer, so what is queued from here on stays
    // queued, then leaves.
    let body = vec![0xf0; 60_000 - 5];
    for _ in 0..(32 * 1024 * 1024usize).div_ceil(60_000) {
        send_bytes(&mut filler, frame(2, 0, &body)).await;
    }
    ping_pong(&mut filler).await;
    send_text(&mut filler, LEAVE).await;
    expect_closed(&mut filler).await;

    // Guests join, fill their whole allowance with reliable frames, and leave, over and over.
    // Each gone place stays held while its frames wait, until every place is held.
    let mut cyclers = 0;
    for you in 3.. {
        let mut g = connect(port).await;
        send_text(&mut g, &join(1, you)).await;
        match recv(&mut g).await {
            Got::Text(t) if t == joined(you, &l) => {}
            Got::Text(t) if t == refused("session-full") => {
                expect_closed(&mut g).await;
                break;
            }
            got => panic!("join {you} got {got:?}"),
        }
        cyclers += 1;
        let body = vec![you as u8; FRAME_BYTES - 5];
        for _ in 0..FRAMES {
            send_bytes(&mut g, frame(1, 0, &body)).await;
        }
        ping_pong(&mut g).await;
        send_text(&mut g, LEAVE).await;
        expect_closed(&mut g).await;
        // A second guest inside its allowance sends meanwhile and is never closed.
        send_bytes(&mut steady, frame(1, 0, &[0x5e, you as u8])).await;
        ping_pong(&mut steady).await;
    }
    // Sixteen places: the host, guest 1, guest 2 and thirteen that left.
    assert_eq!(cyclers, 13);

    // The host reads: every frame the cycling guests and guest 2 sent was queued and arrives,
    // and no more than the places times one allowance was ever waiting for it.
    let (mut from_cyclers, mut cycler_bytes, mut from_steady) = (0, 0, Vec::new());
    let mut all_left = false;
    while !all_left || from_steady.len() < cyclers {
        match recv(&mut h).await {
            Got::Binary(b) => match u32::from_be_bytes(b[1..5].try_into().unwrap()) {
                1 => {}
                2 => from_steady.push(b[6]),
                _ => {
                    from_cyclers += 1;
                    cycler_bytes += b.len();
                }
            },
            Got::Text(t) if t == left(15) => all_left = true,
            Got::Text(t) => assert!(
                [left(1)]
                    .into_iter()
                    .chain((3..15).flat_map(|n| [arrived(n), left(n)]))
                    .chain([arrived(15)])
                    .any(|x| x == t),
                "the host got {t}"
            ),
            Got::Closed => panic!("the host was closed"),
        }
    }
    assert_eq!(from_cyclers, cyclers * FRAMES);
    assert_eq!(cycler_bytes, cyclers * ALLOWANCE_BYTES);
    assert!(from_cyclers + from_steady.len() <= 15 * FRAMES);
    assert_eq!(from_steady, (3..16).map(|n| n as u8).collect::<Vec<_>>());

    // The host is still open, guest 2 too, and a join succeeds again.
    ping_pong(&mut h).await;
    ping_pong(&mut steady).await;
    let _again = guest(port, 1, &mut h, 16, &l).await;
}

#[tokio::test]
async fn open_without_the_access_key_is_refused_when_one_is_set() {
    let l = Limits {
        access_key: Some("made-up-access-key".into()),
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut c = connect(port).await;
    send_text(&mut c, &open(1)).await;
    expect_refused(&mut c, "access-key").await;
    // Nothing was opened.
    let mut probe = connect(port).await;
    send_text(&mut probe, &join(1, 1)).await;
    expect_refused(&mut probe, "no-session").await;
    // With the key, the same open succeeds.
    let mut h = connect(port).await;
    send_text(&mut h, &open_with_key(1, "made-up-access-key")).await;
    expect_text(&mut h, &opened(&l)).await;
}

#[tokio::test]
async fn a_wrong_access_key_and_a_missing_one_give_the_same_refusal() {
    let l = Limits {
        access_key: Some("made-up-access-key".into()),
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let texts = [
        open(1),
        open_with_key(1, ""),
        open_with_key(1, "made-up-access-kez"),
        open_with_key(1, "Made-up-access-key"),
        open_with_key(1, "made-up"),
        open_with_key(1, "made-up-access-key-and-more"),
    ];
    for text in &texts {
        let mut c = connect(port).await;
        send_text(&mut c, text).await;
        assert_eq!(
            recv(&mut c).await,
            Got::Text(refused("access-key")),
            "{text}"
        );
        expect_closed(&mut c).await;
    }
}

#[tokio::test]
async fn join_needs_no_access_key() {
    let l = Limits {
        access_key: Some("made-up-access-key".into()),
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut h = connect(port).await;
    send_text(&mut h, &open_with_key(1, "made-up-access-key")).await;
    expect_text(&mut h, &opened(&l)).await;
    let g = guest(port, 1, &mut h, 1, &l).await;
    // Nor does resume.
    drop(g);
    let mut g = connect(port).await;
    send_text(&mut g, &resume(1, 1)).await;
    expect_text(&mut g, &resumed(1, &l)).await;
    send_bytes(&mut h, frame(1, 1, &[7])).await;
    assert_eq!(recv(&mut g).await, Got::Binary(frame(1, 0, &[7])));
}

#[tokio::test]
async fn a_message_over_the_size_limit_closes_the_connection_with_too_large() {
    let l = Limits {
        max_message_bytes: 1024,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut h = host(port, 1, &l).await;

    // One byte over, binary; over, as text; far over.
    let mut g1 = guest(port, 1, &mut h, 1, &l).await;
    send_bytes(&mut g1, frame(1, 0, &[0x0b; 1020])).await;
    expect_refused(&mut g1, "too-large").await;
    expect_text(&mut h, &left(1)).await;

    let mut g2 = guest(port, 1, &mut h, 2, &l).await;
    send_text(&mut g2, &format!("{PING}{}", " ".repeat(1500))).await;
    expect_refused(&mut g2, "too-large").await;
    expect_text(&mut h, &left(2)).await;

    let mut g3 = guest(port, 1, &mut h, 3, &l).await;
    let _ = g3
        .send(Message::binary(frame(1, 0, &vec![0x0b; 1024 * 1024])))
        .await;
    expect_refused(&mut g3, "too-large").await;
    expect_text(&mut h, &left(3)).await;

    // A message of exactly the limit is delivered.
    let mut g4 = guest(port, 1, &mut h, 4, &l).await;
    send_bytes(&mut g4, frame(1, 0, &[0x0c; 1019])).await;
    assert_eq!(recv(&mut h).await, Got::Binary(frame(1, 4, &[0x0c; 1019])));
    ping_pong(&mut h).await;
    ping_pong(&mut g4).await;
}

#[tokio::test]
async fn a_connection_over_its_rate_is_closed() {
    let l = Limits {
        max_message_bytes: 2048,
        bytes_per_second: 4096,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut h = host(port, 1, &l).await;

    // Data frames: three of 2,000 bytes at once are more than one second's 4,096.
    let mut g1 = guest(port, 1, &mut h, 1, &l).await;
    for i in 0..3u8 {
        send_bytes(&mut g1, frame(1, 0, &[i; 1995])).await;
    }
    expect_refused(&mut g1, "too-fast").await;
    let mut forwarded = 0;
    loop {
        match recv(&mut h).await {
            Got::Binary(b) => {
                assert_eq!(b, frame(1, 1, &[forwarded as u8; 1995]));
                forwarded += 1;
            }
            got => {
                assert_eq!(got, Got::Text(left(1)));
                break;
            }
        }
    }
    assert!((1..=2).contains(&forwarded), "{forwarded} frames forwarded");

    // A stream of WebSocket Ping frames counts the same.
    let mut g2 = guest(port, 1, &mut h, 2, &l).await;
    for _ in 0..100 {
        if g2
            .send(Message::Ping(vec![0x70; 100].into()))
            .await
            .is_err()
        {
            break;
        }
    }
    expect_refused(&mut g2, "too-fast").await;
    expect_text(&mut h, &left(2)).await;

    // So does a stream of empty ones: each costs its 6-byte header.
    let mut g3 = guest(port, 1, &mut h, 3, &l).await;
    for _ in 0..1000 {
        if g3.send(Message::Ping(Vec::new().into())).await.is_err() {
            break;
        }
    }
    expect_refused(&mut g3, "too-fast").await;
    expect_text(&mut h, &left(3)).await;
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn opened_and_joined_carry_the_relays_message_size_and_rate() {
    let l = Limits {
        max_message_bytes: 2048,
        bytes_per_second: 5000,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut h = connect(port).await;
    send_text(&mut h, &open(1)).await;
    expect_text(
        &mut h,
        r#"{"t":"opened","you":0,"limits":{"maxMessageBytes":2048,"bytesPerSecond":5000}}"#,
    )
    .await;
    let mut g = connect(port).await;
    send_text(&mut g, &join(1, 1)).await;
    expect_text(
        &mut g,
        r#"{"t":"joined","you":1,"limits":{"maxMessageBytes":2048,"bytesPerSecond":5000}}"#,
    )
    .await;
    drop(g);
    let mut g = connect(port).await;
    send_text(&mut g, &resume(1, 1)).await;
    expect_text(
        &mut g,
        r#"{"t":"resumed","you":1,"limits":{"maxMessageBytes":2048,"bytesPerSecond":5000}}"#,
    )
    .await;
}

#[tokio::test]
async fn a_connection_silent_for_idle_seconds_is_closed_and_one_that_pings_is_kept() {
    assert_eq!(Limits::default().idle_seconds, 60);
    let l = Limits {
        idle_seconds: 1,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut h = host(port, 1, &l).await;
    let mut kept = guest(port, 1, &mut h, 1, &l).await;
    let mut silent = guest(port, 1, &mut h, 2, &l).await;
    let began = Instant::now();
    let watcher = tokio::spawn(async move {
        let got = recv(&mut silent).await;
        let at = began.elapsed();
        expect_closed(&mut silent).await;
        (got, at)
    });

    // The host and guest 1 ping every 300 ms for 2.4 seconds; guest 2 sends nothing.
    let mut told = Vec::new();
    while began.elapsed() < Duration::from_millis(2400) {
        sleep(Duration::from_millis(300)).await;
        ping_pong(&mut kept).await;
        send_text(&mut h, PING).await;
        loop {
            match recv(&mut h).await {
                Got::Text(t) if t == PONG => break,
                Got::Text(t) => told.push(t),
                got => panic!("the host got {got:?}"),
            }
        }
    }
    let (got, at) = watcher.await.unwrap();
    assert_eq!(got, Got::Text(IDLE.to_string()));
    assert!(
        at >= Duration::from_millis(900) && at < Duration::from_millis(1900),
        "{at:?}"
    );
    assert_eq!(told, [left(2)]);

    // Now the host is silent: it is sent `idle`, and guest 1's session ends.
    let quiet = Instant::now();
    loop {
        send_text(&mut kept, PING).await;
        match recv(&mut kept).await {
            Got::Text(t) if t == PONG => sleep(Duration::from_millis(300)).await,
            Got::Text(t) if t == HOST_LEFT => break,
            got => panic!("guest 1 got {got:?}"),
        }
    }
    assert!(quiet.elapsed() >= Duration::from_millis(600));
    expect_closed(&mut kept).await;
    expect_text(&mut h, IDLE).await;
    expect_closed(&mut h).await;
}

#[tokio::test]
async fn two_ipv6_addresses_in_one_64_share_their_limits() {
    // Tests bind 127.0.0.1 only, so other addresses come through the forwarded header.
    let l = Limits {
        sessions_per_address: 1,
        trust_forwarded: true,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut a = connect_as(port, &["2001:db8:1:2::1"]).await;
    send_text(&mut a, &open(1)).await;
    expect_text(&mut a, &opened(&l)).await;
    let mut b = connect_as(port, &["2001:db8:1:2:ffff:ffff:ffff:ffff"]).await;
    send_text(&mut b, &open(2)).await;
    expect_refused(&mut b, "address-limit").await;
    let mut c = connect_as(port, &["2001:db8:1:3::1"]).await;
    send_text(&mut c, &open(3)).await;
    expect_text(&mut c, &opened(&l)).await;
}

#[tokio::test]
async fn with_trust_forwarded_unset_the_header_is_ignored() {
    let l = Limits {
        sessions_per_address: 1,
        ..Limits::default()
    };
    assert!(!l.trust_forwarded);
    let port = start(l.clone(), Tuning::default()).await;
    let mut a = connect_as(port, &["203.0.113.7"]).await;
    send_text(&mut a, &open(1)).await;
    expect_text(&mut a, &opened(&l)).await;
    // Another forwarded address, and none: all of them are 127.0.0.1.
    let mut b = connect_as(port, &["198.51.100.1"]).await;
    send_text(&mut b, &open(2)).await;
    expect_refused(&mut b, "address-limit").await;
    let mut c = connect(port).await;
    send_text(&mut c, &open(3)).await;
    expect_refused(&mut c, "address-limit").await;
}

// ---------------------------------------------------------------------------
// The planner's calls, and the connections cap

#[tokio::test]
async fn the_rate_bucket_refills_continuously_and_holds_one_seconds_allowance() {
    let l = Limits {
        max_message_bytes: 4096,
        bytes_per_second: 10_000,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    // Each frame costs its length and its header: the 106-byte open 112, a 4,096-byte frame 4,104,
    // a ping 18.
    assert_eq!(open(1).len(), 106);
    let data = |len: usize| frame(1, 1, &vec![0xda; len - 5]);

    // A second and a half of quiet fills the bucket to one second's allowance and no more:
    // 4,104 + 4,104 + 1,768 + 18 is 9,994.
    let mut h = host(port, 1, &l).await;
    sleep(Duration::from_millis(1500)).await;
    for len in [4096, 4096, 1760] {
        send_bytes(&mut h, data(len)).await;
    }
    ping_pong(&mut h).await;
    send_bytes(&mut h, data(4096)).await;
    expect_refused(&mut h, "too-fast").await;

    // Half a second after the bucket is emptied to 54 bytes, half the allowance is back.
    let mut h = host(port, 2, &l).await;
    for len in [4096, 4096, 1600] {
        send_bytes(&mut h, data(len)).await;
    }
    ping_pong(&mut h).await;
    sleep(Duration::from_millis(500)).await;
    send_bytes(&mut h, data(4096)).await;
    ping_pong(&mut h).await;
    send_bytes(&mut h, data(4096)).await;
    expect_refused(&mut h, "too-fast").await;
}

#[tokio::test]
async fn when_several_refusals_apply_the_first_in_order_is_sent() {
    // version, access-key, no-session, address-limit, session-full, too-large, too-fast.

    // One connection per address, an access key, and a rate under one place message (112
    // bytes with its header): every connection after the first is over its address's
    // connections, and every open, join or resume is too fast.
    let l = Limits {
        connections_per_address: 1,
        access_key: Some("k".into()),
        bytes_per_second: 64,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut first = connect(port).await;
    ping_pong(&mut first).await;
    let wrong_version = format!(
        r#"{{"t":"open","v":2,"session":"{}","token":"{}"}}"#,
        session(1),
        token(0)
    );
    for (text, code) in [
        (wrong_version, "version"),
        (open(1), "access-key"),
        (join(1, 1), "no-session"),
        (resume(1, 1), "no-session"),
        (open_with_key(1, "k"), "address-limit"),
    ] {
        let mut c = connect(port).await;
        send_text(&mut c, &text).await;
        assert_eq!(recv(&mut c).await, Got::Text(refused(code)), "{text}");
        expect_closed(&mut c).await;
    }

    // The sessions cap before the rate: a ping takes 18 bytes, so the open after it is too fast.
    let l = Limits {
        sessions_per_address: 1,
        bytes_per_second: 120,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let _h = host(port, 1, &l).await;
    let mut c = connect(port).await;
    ping_pong(&mut c).await;
    send_text(&mut c, &open(2)).await;
    expect_refused(&mut c, "address-limit").await;

    // A full session before the rate.
    let l = Limits {
        participants_per_session: 1,
        bytes_per_second: 120,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let _h = host(port, 1, &l).await;
    let mut c = connect(port).await;
    ping_pong(&mut c).await;
    send_text(&mut c, &join(1, 1)).await;
    expect_refused(&mut c, "session-full").await;

    // The connections cap before a full session.
    let l = Limits {
        participants_per_session: 1,
        connections_per_address: 1,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let _h = host(port, 1, &l).await;
    let mut c = connect(port).await;
    send_text(&mut c, &join(1, 1)).await;
    expect_refused(&mut c, "address-limit").await;

    // The join cap before a full session.
    let l = Limits {
        participants_per_session: 2,
        ..Limits::default()
    };
    let tuning = Tuning {
        joins_per_address: 1,
        ..Tuning::default()
    };
    let port = start(l.clone(), tuning).await;
    let mut h = host(port, 1, &l).await;
    let _g = guest(port, 1, &mut h, 1, &l).await;
    let mut c = connect(port).await;
    send_text(&mut c, &join(1, 2)).await;
    expect_refused(&mut c, "address-limit").await;

    // Too large before too fast: 129 bytes over a limit of 128, with 8 bytes left in the bucket.
    let l = Limits {
        max_message_bytes: 128,
        bytes_per_second: 120,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut h = host(port, 1, &l).await;
    send_bytes(&mut h, frame(1, 1, &[0xab; 124])).await;
    expect_refused(&mut h, "too-large").await;
}

#[tokio::test]
async fn a_place_that_is_away_still_counts_toward_the_caps_for_its_30_seconds() {
    assert_eq!(Tuning::default().resume_window, Duration::from_secs(30));
    let tuning = Tuning {
        resume_window: Duration::from_secs(1),
        ..Tuning::default()
    };

    // Connections and participants.
    let l = Limits {
        connections_per_address: 3,
        participants_per_session: 2,
        ..Limits::default()
    };
    let port = start(l.clone(), tuning).await;
    let mut h = host(port, 1, &l).await;
    let mut g = guest(port, 1, &mut h, 1, &l).await;
    // Guest 1's connection ends by itself; its end of stream comes once its place is away.
    let away_at = Instant::now();
    g.close(None).await.unwrap();
    while let Got::Text(_) | Got::Binary(_) = recv(&mut g).await {}

    let mut j = connect(port).await;
    send_text(&mut j, &join(1, 2)).await;
    expect_refused(&mut j, "session-full").await;
    finish(j).await;
    // The host and the away place are two of the three connections.
    let mut a = connect(port).await;
    ping_pong(&mut a).await;
    let mut b = connect(port).await;
    send_text(&mut b, PING).await;
    expect_refused(&mut b, "address-limit").await;
    finish(b).await;

    // After its 30 seconds (here 1) the place is gone, and counts toward nothing.
    expect_text(&mut h, &left(1)).await;
    assert!(away_at.elapsed() >= Duration::from_millis(900));
    let mut c = connect(port).await;
    ping_pong(&mut c).await;
    finish(a).await;
    let _g2 = guest(port, 1, &mut h, 2, &l).await;

    // Sessions: a host that is away still holds its session.
    let l = Limits {
        sessions_per_address: 1,
        ..Limits::default()
    };
    let port = start(l.clone(), tuning).await;
    let mut h = host(port, 1, &l).await;
    let away_at = Instant::now();
    h.close(None).await.unwrap();
    while let Got::Text(_) | Got::Binary(_) = recv(&mut h).await {}
    let mut o = connect(port).await;
    send_text(&mut o, &open(2)).await;
    expect_refused(&mut o, "address-limit").await;
    sleep_until(away_at + Duration::from_millis(1500)).await;
    let _h2 = host(port, 2, &l).await;
}

#[tokio::test]
async fn a_connection_with_no_place_counts_from_acceptance_and_is_closed_when_it_sends_no_first_message_in_time()
 {
    assert_eq!(
        Tuning::default().first_message_wait,
        Duration::from_secs(10)
    );
    let l = Limits {
        connections_per_address: 2,
        ..Limits::default()
    };
    let tuning = Tuning {
        first_message_wait: Duration::from_secs(2),
        ..Tuning::default()
    };
    let port = start(l.clone(), tuning).await;

    let mut a = connect(port).await;
    let a_at = Instant::now();
    ping_pong(&mut a).await;
    let mut b = connect(port).await;
    ping_pong(&mut b).await;
    // Two connections with no place hold the address's two.
    let mut c = connect(port).await;
    send_text(&mut c, PING).await;
    expect_refused(&mut c, "address-limit").await;
    finish(c).await;

    // A ping is answered but does not extend the wait: A is closed with no frame 2 seconds
    // after it was accepted, not 2 seconds after its last ping.
    sleep_until(a_at + Duration::from_millis(1200)).await;
    ping_pong(&mut a).await;
    expect_closed(&mut a).await;
    let at = a_at.elapsed();
    assert!(
        at >= Duration::from_millis(1900) && at < Duration::from_millis(2900),
        "{at:?}"
    );
    expect_closed(&mut b).await;
    finish(a).await;
    finish(b).await;

    // A connection given a place in time is not closed for it.
    let mut d = host(port, 1, &l).await;
    sleep(Duration::from_millis(2500)).await;
    ping_pong(&mut d).await;
}

#[tokio::test]
async fn an_access_key_sent_to_a_relay_that_has_none_is_ignored_and_an_empty_one_is_wrong() {
    let l = Limits::default();
    assert!(l.access_key.is_none());
    let port = start(l.clone(), Tuning::default()).await;
    for (s, key) in [(1, "anything"), (2, "")] {
        let mut h = connect(port).await;
        send_text(&mut h, &open_with_key(s, key)).await;
        expect_text(&mut h, &opened(&l)).await;
    }

    let l = Limits {
        access_key: Some("made-up-access-key".into()),
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut h = connect(port).await;
    send_text(&mut h, &open_with_key(1, "")).await;
    expect_refused(&mut h, "access-key").await;
}

/// Runs the built program with `LOBBY_RELAY_MAX_MESSAGE_BYTES` and nothing else of the relay's
/// settings, and returns its first line on standard error and the program.
async fn run_relay(max_message_bytes: &str) -> (String, tokio::process::Child) {
    let mut command = tokio::process::Command::new(env!("CARGO_BIN_EXE_lobby-relay"));
    for name in [
        "LOBBY_RELAY_SESSIONS_PER_ADDRESS",
        "LOBBY_RELAY_CONNECTIONS_PER_ADDRESS",
        "LOBBY_RELAY_PARTICIPANTS_PER_SESSION",
        "LOBBY_RELAY_BYTES_PER_SECOND",
        "LOBBY_RELAY_IDLE_SECONDS",
        "LOBBY_RELAY_ACCESS_KEY",
        "LOBBY_RELAY_TRUST_FORWARDED",
    ] {
        command.env_remove(name);
    }
    let mut child = command
        .env("LOBBY_RELAY_LISTEN", "127.0.0.1:0")
        .env("LOBBY_RELAY_MAX_MESSAGE_BYTES", max_message_bytes)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stderr.take().unwrap()).lines();
    let first = timeout(WAIT, lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap_or_default();
    (first, child)
}

#[tokio::test]
async fn max_message_bytes_below_1024_stops_the_relay_at_start_with_words_that_say_so() {
    let (line, mut child) = run_relay("1023").await;
    let status = timeout(WAIT, child.wait()).await.unwrap().unwrap();
    assert!(!status.success());
    assert_eq!(
        line,
        "lobby-relay: LOBBY_RELAY_MAX_MESSAGE_BYTES must be a whole number of at least 1024 and at most 1048576"
    );

    let (line, mut child) = run_relay("1024").await;
    assert!(
        line.starts_with("lobby-relay listening on 127.0.0.1:"),
        "{line}"
    );
    child.kill().await.unwrap();
}

#[tokio::test]
async fn one_address_may_join_10_times_in_10_seconds_then_gets_address_limit() {
    let defaults = Tuning::default();
    assert_eq!(
        (defaults.joins_per_address, defaults.join_window),
        (10, Duration::from_secs(10))
    );
    // A window of 3 seconds rather than 10, to see it slide.
    let tuning = Tuning {
        join_window: Duration::from_secs(3),
        ..Tuning::default()
    };
    let l = Limits::default();
    let port = start(l.clone(), tuning).await;
    let mut h = host(port, 1, &l).await;
    let first_join = Instant::now();
    let mut guests = Vec::new();
    for you in 1..=10 {
        guests.push(guest(port, 1, &mut h, you, &l).await);
    }
    let mut eleventh = connect(port).await;
    send_text(&mut eleventh, &join(1, 11)).await;
    expect_refused(&mut eleventh, "address-limit").await;
    // Leaving to join again does not help: the joins count, not the places.
    send_text(&mut guests[0], LEAVE).await;
    expect_text(&mut h, &left(1)).await;
    let mut again = connect(port).await;
    send_text(&mut again, &join(1, 11)).await;
    expect_refused(&mut again, "address-limit").await;

    // Once the first join has left the window, one more join is answered.
    sleep_until(first_join + Duration::from_millis(3100)).await;
    let _eleventh = guest(port, 1, &mut h, 11, &l).await;
    ping_pong(&mut h).await;
}

#[tokio::test]
async fn the_twenty_first_connection_from_one_address_is_refused_with_address_limit() {
    let l = Limits::default();
    assert_eq!(l.connections_per_address, 20);
    let port = start(l.clone(), Tuning::default()).await;
    let mut conns = Vec::new();
    for _ in 0..20 {
        let mut c = connect(port).await;
        ping_pong(&mut c).await;
        conns.push(c);
    }
    let mut over = connect(port).await;
    send_text(&mut over, PING).await;
    expect_refused(&mut over, "address-limit").await;
    finish(over).await;
    let mut over = connect(port).await;
    send_text(&mut over, &open(1)).await;
    expect_refused(&mut over, "address-limit").await;
    finish(over).await;

    // The twenty are served as before; once one of them goes, a new connection is accepted.
    for c in &mut conns {
        ping_pong(c).await;
    }
    finish(conns.pop().unwrap()).await;
    let _h = host(port, 1, &l).await;
}

#[tokio::test]
async fn with_trust_forwarded_set_the_last_entry_of_x_forwarded_for_is_the_address() {
    let l = Limits {
        sessions_per_address: 1,
        trust_forwarded: true,
        ..Limits::default()
    };
    let port = start(l.clone(), Tuning::default()).await;
    let mut s = 0;
    let mut open_as = async |forwarded: &[&str], answer: &str| {
        s += 1;
        let mut c = connect_as(port, forwarded).await;
        send_text(&mut c, &open(s)).await;
        assert_eq!(
            recv(&mut c).await,
            Got::Text(answer.into()),
            "{forwarded:?}"
        );
        c
    };
    let yes = opened(&l);
    let no = refused("address-limit");

    // The last entry counts, not the first.
    let _a = open_as(&["203.0.113.7, 198.51.100.1"], &yes).await;
    let _b = open_as(&["198.51.100.1"], &no).await;
    let _c = open_as(&["198.51.100.1 ,  203.0.113.7 "], &yes).await;
    // Of several headers, the last one's last entry; an IPv4-mapped address is its IPv4 one.
    let _d = open_as(&["198.51.100.9", "10.0.0.1, 192.0.2.4"], &yes).await;
    let _e = open_as(&["::ffff:192.0.2.4"], &no).await;
    // An entry that is not an address falls back to the connection's own, 127.0.0.1.
    let _f = open_as(&["203.0.113.8, not-an-address"], &yes).await;
    let _g = open_as(&[], &no).await;
}
