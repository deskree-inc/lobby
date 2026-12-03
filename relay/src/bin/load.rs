#![forbid(unsafe_code)]
//! `load`: the relay's load test (the stage 4 plan, Task 85). It runs a relay in a process of its
//! own, with 2 worker threads and the per-address limits lifted, holds sessions open against it
//! from this process, and prints what the relay kept up with. With `--handshake-flood` it measures
//! open sessions over `wss://` while clients flood the relay with TLS handshakes. Everything binds
//! and connects to 127.0.0.1 only.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitCode, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use lobby_relay::{Limits, Tls, Tuning, serve_tls, serve_with};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::sync::{Semaphore, mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::{Instant, Interval, sleep_until, timeout, timeout_at};
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::client::Resumption;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{WebSocketStream, client_async};

const USAGE: &str = "usage: load --connections N --sessions S --seconds T\n       load --handshake-flood --seconds T";
/// The argument that makes this program the relay under test. Not for people.
const RELAY_ARG: &str = "--relay-under-test";
/// The relay's worker threads: the capacity target's 2 processors.
const RELAY_THREADS: usize = 2;
/// Connections being placed at once, well under the system's queue of 128 waiting connections.
const SETUP_AT_ONCE: usize = 64;
/// How long a connection has to connect and be answered `opened` or `joined`.
const SETUP_WAIT: Duration = Duration::from_secs(10);
/// How often each guest sends a frame: ten times a second.
const SEND_EVERY: Duration = Duration::from_millis(100);
/// How often each connection sends `{"t":"ping"}`, inside the relay's 60 seconds of silence.
const PING_EVERY: Duration = Duration::from_secs(15);
/// From the last connection placed to the start of the measurement.
const SETTLE: Duration = Duration::from_millis(500);
/// From the guests' last frame to the count.
const DRAIN: Duration = Duration::from_secs(2);
/// How often the relay's resident memory is read.
const SAMPLE_EVERY: Duration = Duration::from_millis(200);
const FLOOD_SESSIONS: usize = 8;
const FLOOD_CLIENTS: usize = 256;
const PING: &str = r#"{"t":"ping"}"#;

#[derive(Debug, PartialEq)]
enum Mode {
    Load {
        connections: u32,
        sessions: u32,
        seconds: u64,
    },
    Flood {
        seconds: u64,
    },
    /// The relay under test, plain or with a certificate and key.
    Relay(Option<(PathBuf, PathBuf)>),
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mode = match parse(&args) {
        Ok(mode) => mode,
        Err(e) => {
            eprintln!("load: {e}\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    let ran = match mode {
        Mode::Relay(tls) => return relay(tls),
        Mode::Load {
            connections,
            sessions,
            seconds,
        } => load(connections as usize, sessions as usize, seconds),
        Mode::Flood { seconds } => flood(seconds),
    };
    match ran {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("load: {e}");
            ExitCode::FAILURE
        }
    }
}

// ---------------------------------------------------------------------------
// Arguments

fn parse(args: &[String]) -> Result<Mode, String> {
    match args {
        [only] if only == RELAY_ARG => return Ok(Mode::Relay(None)),
        [first, cert, key] if first == RELAY_ARG => {
            return Ok(Mode::Relay(Some((cert.into(), key.into()))));
        }
        _ => {}
    }
    let (mut connections, mut sessions, mut seconds, mut flood) = (None, None, None, false);
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let slot = match arg.as_str() {
            "--handshake-flood" => {
                flood = true;
                continue;
            }
            "--connections" => &mut connections,
            "--sessions" => &mut sessions,
            "--seconds" => &mut seconds,
            _ => return Err(format!("unknown argument {arg:?}")),
        };
        let Some(value) = rest.next() else {
            return Err(format!("{arg} needs a number after it"));
        };
        let n = value
            .parse::<u32>()
            .ok()
            .filter(|n| *n >= 1)
            .ok_or_else(|| format!("{arg} must be a whole number of at least 1, not {value:?}"))?;
        *slot = Some(n);
    }
    let seconds = seconds.ok_or("--seconds is missing")?;
    if flood {
        if connections.is_some() || sessions.is_some() {
            return Err("--handshake-flood takes --seconds only".to_string());
        }
        return Ok(Mode::Flood {
            seconds: seconds.into(),
        });
    }
    let connections = connections.ok_or("--connections is missing")?;
    let sessions = sessions.ok_or("--sessions is missing")?;
    if u64::from(sessions) * 2 > u64::from(connections) {
        return Err(
            "--sessions may be at most half of --connections: each session needs a host and a guest"
                .to_string(),
        );
    }
    Ok(Mode::Load {
        connections,
        sessions,
        seconds: seconds.into(),
    })
}

// ---------------------------------------------------------------------------
// Numbers

/// The `p`th percentile of `sorted` by nearest rank, or `None` for an empty list.
fn percentile(sorted: &[u64], p: usize) -> Option<u64> {
    let rank = (sorted.len() * p).div_ceil(100).max(1);
    sorted.get(rank - 1).copied()
}

/// Nanoseconds as milliseconds with one decimal, and the unit.
fn ms(ns: Option<u64>) -> String {
    match ns {
        Some(ns) => format!("{:.1} ms", ns as f64 / 1e6),
        None => "none".to_string(),
    }
}

/// Kilobytes as megabytes with one decimal.
fn mb(kb: u64) -> String {
    format!("{:.1} MB", kb as f64 / 1024.0)
}

/// Seconds of processor time from `ps -o time=`, written `[[dd-]hh:]mm:ss.ss`.
fn cpu_seconds(text: &str) -> Option<f64> {
    let text = text.trim();
    let (days, clock) = match text.split_once('-') {
        Some((days, clock)) => (days.parse::<f64>().ok()?, clock),
        None => (0.0, text),
    };
    let mut seconds = 0.0;
    for part in clock.split(':') {
        seconds = seconds * 60.0 + part.parse::<f64>().ok()?;
    }
    Some(days * 86400.0 + seconds)
}

/// One field of `ps` for `pid`, or `None` once the process is gone.
fn ps(pid: u32, field: &str) -> Option<String> {
    let out = Command::new("ps")
        .args(["-o", field, "-p", &pid.to_string()])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (!text.is_empty()).then_some(text)
}

// ---------------------------------------------------------------------------
// The relay under test

/// Runs the relay on 127.0.0.1 with the per-address limits lifted and prints its port on standard
/// output. It stops when standard input closes, so it never outlives the program that started it.
fn relay(tls: Option<(PathBuf, PathBuf)>) -> ExitCode {
    std::thread::spawn(|| {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        std::process::exit(0);
    });
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(RELAY_THREADS)
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(e) => {
            println!("no runtime: {e}");
            return ExitCode::FAILURE;
        }
    };
    let served = runtime.block_on(async {
        let limits = Limits {
            sessions_per_address: u32::MAX,
            connections_per_address: u32::MAX,
            ..Limits::default()
        };
        let tls = match tls {
            None => None,
            Some((cert, key)) => {
                let var = |name: &str| match name {
                    "LOBBY_RELAY_CERT" => Some(cert.clone().into_os_string()),
                    "LOBBY_RELAY_KEY" => Some(key.clone().into_os_string()),
                    _ => None,
                };
                match Tls::from_vars(var) {
                    Ok(tls) => tls.map(Arc::new),
                    Err(e) => return Err(e),
                }
            }
        };
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("cannot listen on 127.0.0.1: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        println!("{port}");
        let served = match tls {
            None => {
                let tuning = Tuning {
                    joins_per_address: u32::MAX,
                    ..Tuning::default()
                };
                serve_with(listener, limits, tuning).await
            }
            Some(tls) => serve_tls(listener, limits, tls).await,
        };
        served.map_err(|e| format!("the relay stopped: {e}"))
    });
    match served {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            println!("{e}");
            ExitCode::FAILURE
        }
    }
}

/// The relay's process, and the largest resident size `ps` has given for it. Dropping it stops
/// the relay.
struct RelayChild {
    child: Child,
    _stdin: Option<ChildStdin>,
    port: u16,
    peak_kb: Arc<AtomicU64>,
    sampling: Arc<AtomicBool>,
    sampler: Option<std::thread::JoinHandle<()>>,
}

impl RelayChild {
    fn start(tls: Option<(&Path, &Path)>) -> Result<RelayChild, String> {
        let exe = std::env::current_exe().map_err(|e| format!("cannot find this program: {e}"))?;
        let mut command = Command::new(exe);
        command.arg(RELAY_ARG);
        if let Some((cert, key)) = tls {
            command.arg(cert).arg(key);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("cannot start the relay: {e}"))?;
        let pid = child.id();
        let peak_kb = Arc::new(AtomicU64::new(0));
        let sampling = Arc::new(AtomicBool::new(true));
        let sampler = {
            let (peak_kb, sampling) = (peak_kb.clone(), sampling.clone());
            std::thread::spawn(move || {
                while sampling.load(Ordering::Relaxed) {
                    if let Some(kb) = ps(pid, "rss=").and_then(|t| t.parse::<u64>().ok()) {
                        peak_kb.fetch_max(kb, Ordering::Relaxed);
                    }
                    std::thread::sleep(SAMPLE_EVERY);
                }
            })
        };
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let mut relay = RelayChild {
            child,
            _stdin: stdin,
            port: 0,
            peak_kb,
            sampling,
            sampler: Some(sampler),
        };
        let mut line = String::new();
        if let Some(stdout) = stdout {
            let _ = BufReader::new(stdout).read_line(&mut line);
        }
        relay.port = line
            .trim()
            .parse()
            .map_err(|_| format!("the relay did not start: {}", line.trim()))?;
        Ok(relay)
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Stops sampling, then the relay, and gives the peak in kilobytes.
    fn stop(mut self) -> u64 {
        self.stop_sampling();
        self.peak_kb.load(Ordering::Relaxed)
    }

    fn stop_sampling(&mut self) {
        self.sampling.store(false, Ordering::Relaxed);
        if let Some(sampler) = self.sampler.take() {
            let _ = sampler.join();
        }
    }
}

impl Drop for RelayChild {
    fn drop(&mut self) {
        self.stop_sampling();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The relay's processor time in seconds, and when it was read.
async fn cpu_now(pid: u32) -> Result<(Instant, f64), String> {
    let read = tokio::task::spawn_blocking(move || ps(pid, "time="))
        .await
        .map_err(|e| e.to_string())?;
    let at = Instant::now();
    let seconds = read
        .as_deref()
        .and_then(cpu_seconds)
        .ok_or("cannot read the relay's processor time")?;
    Ok((at, seconds))
}

/// Processor time between two readings over their wall time, in percent of one processor.
fn processor_use(from: (Instant, f64), to: (Instant, f64)) -> f64 {
    let wall = to.0.duration_since(from.0).as_secs_f64();
    (to.1 - from.1) / wall * 100.0
}

// ---------------------------------------------------------------------------
// Clients

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

type Ws = WebSocketStream<Box<dyn Io>>;

/// The relay's port, and the TLS connector when it serves `wss://`.
struct Target {
    port: u16,
    tls: Option<TlsConnector>,
}

/// A TCP connection to the relay. With `zero_linger`, closing it resets it, so its port is never
/// left in `TIME_WAIT`.
async fn tcp(port: u16, zero_linger: bool) -> std::io::Result<TcpStream> {
    let addr: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .expect("a loopback address");
    let socket = TcpSocket::new_v4()?;
    if zero_linger {
        // Deprecated because a linger above zero blocks the thread on drop. Zero never blocks: the
        // close sends a reset at once.
        #[allow(deprecated)]
        socket.set_linger(Some(Duration::ZERO))?;
    }
    let stream = socket.connect(addr).await?;
    stream.set_nodelay(true)?;
    Ok(stream)
}

async fn connect_ws(target: &Target) -> Result<Ws, String> {
    let tcp = tcp(target.port, false)
        .await
        .map_err(|e| format!("connect error: {e}"))?;
    let (io, scheme): (Box<dyn Io>, &str) = match &target.tls {
        None => (Box::new(tcp), "ws"),
        Some(connector) => {
            let tls = connector
                .connect(server_name(), tcp)
                .await
                .map_err(|e| format!("TLS error: {e}"))?;
            (Box::new(tls), "wss")
        }
    };
    let url = format!("{scheme}://127.0.0.1:{}/", target.port);
    client_async(url.as_str(), io)
        .await
        .map(|(ws, _)| ws)
        .map_err(|e| format!("WebSocket upgrade error: {e}"))
}

fn server_name() -> ServerName<'static> {
    ServerName::try_from("127.0.0.1").expect("an IP address")
}

/// A client that trusts only `ca`, and makes a full handshake every time.
fn client_config(ca: &Path) -> Result<ClientConfig, String> {
    let mut roots = RootCertStore::empty();
    let certs = CertificateDer::pem_file_iter(ca).map_err(|e| format!("the test CA: {e}"))?;
    for cert in certs {
        let cert = cert.map_err(|e| format!("the test CA: {e}"))?;
        roots.add(cert).map_err(|e| format!("the test CA: {e}"))?;
    }
    let mut config = ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    config.resumption = Resumption::disabled();
    Ok(config)
}

fn session_id(session: usize) -> String {
    format!("10ad{session:028x}")
}

fn token(session: usize, place: usize) -> String {
    format!("70ce{session:020x}{place:08x}")
}

#[derive(Clone, Copy, PartialEq)]
enum Role {
    Host,
    Guest,
}

/// The times every connection works to.
#[derive(Clone, Copy)]
struct Plan {
    /// The guests start sending.
    start: Instant,
    /// Frames sent from here on count toward the second phase (the flood).
    split: Instant,
    /// The guests stop sending.
    stop: Instant,
    /// Every connection is counted, held or not.
    end: Instant,
}

/// What every connection shares.
#[derive(Clone)]
struct Party {
    target: Arc<Target>,
    gate: Arc<Semaphore>,
    ready: mpsc::UnboundedSender<()>,
    plan: watch::Receiver<Option<Plan>>,
    origin: Instant,
}

/// What one connection saw. A host keeps what it received per guest number; a guest what it sent.
struct Report {
    session: usize,
    number: u32,
    placed: bool,
    failure: Option<(Instant, String)>,
    sent: [u64; 2],
    received: HashMap<u32, [u64; 2]>,
    delays: [Vec<u64>; 2],
}

impl Report {
    fn held(&self) -> bool {
        self.placed && self.failure.is_none()
    }

    fn fail(&mut self, role: Role, what: String) {
        let who = match role {
            Role::Host => format!("the host of session {}", self.session),
            Role::Guest => format!("a guest of session {}", self.session),
        };
        self.failure = Some((Instant::now(), format!("{who}: {what}")));
    }
}

/// Connects, opens or joins, and once placed runs until the plan's end. The connection is given
/// back open, so no connection's close reaches another before every one is counted.
async fn participant(
    party: Party,
    role: Role,
    session: usize,
    place: usize,
    offset: Duration,
) -> (Report, Option<Ws>) {
    let mut report = Report {
        session,
        number: 0,
        placed: false,
        failure: None,
        sent: [0; 2],
        received: HashMap::new(),
        delays: [Vec::new(), Vec::new()],
    };
    let placed = {
        let _permit = party.gate.acquire().await;
        timeout(SETUP_WAIT, place_on(&party.target, role, session, place)).await
    };
    let _ = party.ready.send(());
    let (ws, number) = match placed {
        Ok(Ok(placed)) => placed,
        Ok(Err(e)) => {
            report.fail(role, e);
            return (report, None);
        }
        Err(_) => {
            report.fail(role, "timeout: not placed within 10 s".to_string());
            return (report, None);
        }
    };
    report.placed = true;
    report.number = number;
    let ws = run(ws, role, &mut report, party, offset).await;
    (report, ws)
}

/// A connection with its place in `session`, and its number.
async fn place_on(
    target: &Target,
    role: Role,
    session: usize,
    place: usize,
) -> Result<(Ws, u32), String> {
    let mut ws = connect_ws(target).await?;
    let (ask, answer) = match role {
        Role::Host => ("open", "opened"),
        Role::Guest => ("join", "joined"),
    };
    let text = format!(
        r#"{{"t":"{ask}","v":1,"session":"{}","token":"{}"}}"#,
        session_id(session),
        token(session, place)
    );
    ws.send(Message::text(text))
        .await
        .map_err(|e| format!("send error: {e}"))?;
    loop {
        match ws.next().await {
            Some(Ok(Message::Text(text))) => {
                let value: serde_json::Value = serde_json::from_str(text.as_str())
                    .map_err(|_| format!("the relay sent {text}"))?;
                if value["t"] == answer {
                    let you = value["you"].as_u64().and_then(|n| u32::try_from(n).ok());
                    return you
                        .map(|you| (ws, you))
                        .ok_or_else(|| format!("the relay sent {text}"));
                }
                return Err(format!("the relay sent {text} to {ask}"));
            }
            Some(Ok(Message::Close(_))) | None => {
                return Err(format!("closed by the relay before {answer}"));
            }
            Some(Err(e)) => return Err(format!("read error: {e}")),
            Some(Ok(_)) => {}
        }
    }
}

async fn tick(interval: &mut Option<Interval>) {
    match interval {
        Some(interval) => {
            interval.tick().await;
        }
        None => std::future::pending().await,
    }
}

/// Reads, pings and, for a guest, sends until the plan's end. Gives the connection back if it is
/// still open.
async fn run(
    mut ws: Ws,
    role: Role,
    report: &mut Report,
    mut party: Party,
    offset: Duration,
) -> Option<Ws> {
    let far = Instant::now() + Duration::from_secs(86400 * 365);
    let mut ping = tokio::time::interval_at(Instant::now() + PING_EVERY, PING_EVERY);
    let mut plan: Option<Plan> = None;
    let mut sending: Option<Interval> = None;
    let mut seq: u32 = 0;
    let origin = party.origin;
    let ns = |at: Instant| at.duration_since(origin).as_nanos() as u64;
    loop {
        let end = plan.map_or(far, |p| p.end);
        tokio::select! {
            biased;
            _ = sleep_until(end) => return Some(ws),
            changed = party.plan.changed(), if plan.is_none() => {
                if changed.is_err() {
                    return Some(ws);
                }
                plan = *party.plan.borrow_and_update();
                if let (Some(p), Role::Guest) = (plan, role) {
                    sending = Some(tokio::time::interval_at(p.start + offset, SEND_EVERY));
                }
            }
            _ = tick(&mut sending) => {
                let Some(p) = plan else { continue };
                let now = Instant::now();
                if now >= p.stop {
                    sending = None;
                    continue;
                }
                let sent = ns(now);
                let mut frame = vec![2, 0, 0, 0, 0];
                frame.extend_from_slice(&sent.to_be_bytes());
                frame.extend_from_slice(&seq.to_be_bytes());
                if let Err(e) = ws.send(Message::binary(frame)).await {
                    report.fail(role, format!("send error: {e}"));
                    return None;
                }
                report.sent[usize::from(now >= p.split)] += 1;
                seq += 1;
            }
            _ = ping.tick() => {
                if let Err(e) = ws.send(Message::text(PING)).await {
                    report.fail(role, format!("send error: {e}"));
                    return None;
                }
            }
            item = ws.next() => match item {
                Some(Ok(Message::Binary(bytes))) if role == Role::Host && bytes.len() >= 17 => {
                    let guest = u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]);
                    let mut sent = [0; 8];
                    sent.copy_from_slice(&bytes[5..13]);
                    let sent = u64::from_be_bytes(sent);
                    let phase = plan.map_or(0, |p| usize::from(sent >= ns(p.split)));
                    report.received.entry(guest).or_default()[phase] += 1;
                    report.delays[phase].push(ns(Instant::now()).saturating_sub(sent));
                }
                Some(Ok(Message::Text(text))) => {
                    let t = serde_json::from_str::<serde_json::Value>(text.as_str())
                        .ok()
                        .and_then(|v| v["t"].as_str().map(str::to_string));
                    match (t.as_deref(), role) {
                        (Some("pong"), _) | (Some("arrived" | "left"), Role::Host) => {}
                        _ => {
                            report.fail(role, format!("the relay sent {text}"));
                            return Some(ws);
                        }
                    }
                }
                Some(Ok(Message::Close(_))) | None => {
                    report.fail(role, "closed by the relay".to_string());
                    return None;
                }
                Some(Err(e)) => {
                    report.fail(role, format!("read error: {e}"));
                    return None;
                }
                Some(Ok(_)) => {}
            },
        }
    }
}

/// Every connection, placed or given up on, waiting for the plan.
struct Seated {
    tasks: Vec<JoinHandle<(Report, Option<Ws>)>>,
    plan: watch::Sender<Option<Plan>>,
}

/// Opens `sessions` sessions, then joins the rest of `connections` to them as guests, as evenly as
/// the numbers allow, a bounded number at a time.
async fn seat(target: Arc<Target>, connections: usize, sessions: usize, origin: Instant) -> Seated {
    let (plan, plan_rx) = watch::channel(None);
    let (ready, mut ready_rx) = mpsc::unbounded_channel();
    let party = Party {
        target,
        gate: Arc::new(Semaphore::new(SETUP_AT_ONCE)),
        ready,
        plan: plan_rx,
        origin,
    };
    let mut tasks = Vec::with_capacity(connections);
    for session in 0..sessions {
        let party = party.clone();
        tasks.push(tokio::spawn(participant(
            party,
            Role::Host,
            session,
            0,
            Duration::ZERO,
        )));
    }
    for _ in 0..sessions {
        ready_rx.recv().await;
    }
    let guests = connections - sessions;
    for g in 0..guests {
        // Spread over the tenth of a second, so the guests do not all send at once.
        let offset = SEND_EVERY.mul_f64(g as f64 / guests as f64);
        let party = party.clone();
        tasks.push(tokio::spawn(participant(
            party,
            Role::Guest,
            g % sessions,
            g / sessions + 1,
            offset,
        )));
    }
    for _ in 0..guests {
        ready_rx.recv().await;
    }
    Seated { tasks, plan }
}

impl Seated {
    /// Starts the plan and waits for every connection's report.
    async fn finish(self, plan: Plan) -> (Vec<Report>, Vec<Ws>) {
        let _ = self.plan.send(Some(plan));
        let mut reports = Vec::with_capacity(self.tasks.len());
        let mut open = Vec::new();
        for task in self.tasks {
            if let Ok((report, ws)) = task.await {
                reports.push(report);
                open.extend(ws);
            }
        }
        (reports, open)
    }
}

/// The counts over every connection, per phase.
struct Tally {
    held: usize,
    sent: [u64; 2],
    received: [u64; 2],
    lost: [u64; 2],
    delays: [Vec<u64>; 2],
    first_failure: Option<String>,
}

fn tally(reports: Vec<Report>) -> Tally {
    let mut t = Tally {
        held: reports.iter().filter(|r| r.held()).count(),
        sent: [0; 2],
        received: [0; 2],
        lost: [0; 2],
        delays: [Vec::new(), Vec::new()],
        first_failure: reports
            .iter()
            .filter_map(|r| r.failure.as_ref())
            .min_by_key(|(at, _)| *at)
            .map(|(_, what)| what.clone()),
    };
    let hosts: HashMap<usize, &Report> = reports
        .iter()
        .filter(|r| r.placed && r.number == 0)
        .map(|r| (r.session, r))
        .collect();
    for guest in reports.iter().filter(|r| r.number != 0) {
        let got = hosts
            .get(&guest.session)
            .and_then(|h| h.received.get(&guest.number))
            .copied()
            .unwrap_or([0; 2]);
        for (phase, (sent, got)) in guest.sent.iter().zip(got).enumerate() {
            t.sent[phase] += sent;
            t.received[phase] += got;
            t.lost[phase] += sent.saturating_sub(got);
        }
    }
    for report in reports {
        for (phase, delays) in report.delays.into_iter().enumerate() {
            t.delays[phase].extend(delays);
        }
    }
    for delays in t.delays.iter_mut() {
        delays.sort_unstable();
    }
    t
}

fn client_runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Runtime::new().map_err(|e| format!("no runtime: {e}"))
}

// ---------------------------------------------------------------------------
// The load run

fn load(connections: usize, sessions: usize, seconds: u64) -> Result<(), String> {
    let relay = RelayChild::start(None)?;
    let runtime = client_runtime()?;
    let target = Arc::new(Target {
        port: relay.port,
        tls: None,
    });
    let (reports, open) = runtime.block_on(async move {
        let origin = Instant::now();
        let seated = seat(target, connections, sessions, origin).await;
        let start = Instant::now() + SETTLE;
        let stop = start + Duration::from_secs(seconds);
        let plan = Plan {
            start,
            split: stop,
            stop,
            end: stop + DRAIN,
        };
        seated.finish(plan).await
    });
    let peak_kb = relay.stop();
    drop(open);
    let t = tally(reports);
    println!("connections held: {} of {connections}", t.held);
    println!("messages sent: {}", t.sent[0]);
    println!("messages received: {}", t.received[0]);
    println!("messages lost: {}", t.lost[0]);
    println!(
        "messages a second: {}",
        (t.received[0] as f64 / seconds as f64).round()
    );
    println!("delay p50: {}", ms(percentile(&t.delays[0], 50)));
    println!("delay p99: {}", ms(percentile(&t.delays[0], 99)));
    println!("relay peak memory: {}", mb(peak_kb));
    if t.held < connections {
        let what = t.first_failure.as_deref().unwrap_or("unknown");
        println!("first failure: {what}");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// The TLS handshake flood

/// A folder of its own under the system's temp folder, removed when dropped.
struct Folder(PathBuf);

impl Folder {
    fn new() -> Result<Folder, String> {
        let path = std::env::temp_dir().join(format!("lobby-relay-load-{}", std::process::id()));
        std::fs::create_dir(&path).map_err(|e| format!("cannot make a temp folder: {e}"))?;
        Ok(Folder(path))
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

fn openssl(folder: &Path, args: &[&str]) -> Result<(), String> {
    let out = Command::new("openssl")
        .args(args)
        .current_dir(folder)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("the flood needs openssl on PATH: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "openssl {}: {}",
            args[0],
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

/// Makes a CA and a server certificate in `folder`.
fn pair(folder: &Path) -> Result<Pair, String> {
    std::fs::write(
        folder.join("server.ext"),
        "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n",
    )
    .map_err(|e| format!("cannot write the certificate's extensions: {e}"))?;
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
            "req",
            "-new",
            "-x509",
            "-key",
            "ca.key",
            "-out",
            "ca.pem",
            "-days",
            "2",
            "-subj",
            "/CN=lobby relay load test CA",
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
        openssl(folder, args)?;
    }
    Ok(Pair {
        ca: folder.join("ca.pem"),
        cert: folder.join("server.pem"),
        key: folder.join("server.key"),
    })
}

/// The flood's handshakes, and the first that failed.
#[derive(Default)]
struct Handshakes {
    completed: AtomicU64,
    failed: AtomicU64,
    first_failure: Mutex<Option<String>>,
}

/// Connects, finishes a TLS handshake and resets the connection, over and over until `until`. A
/// handshake still under way at `until` counts neither way.
async fn flood_client(port: u16, connector: TlsConnector, until: Instant, count: Arc<Handshakes>) {
    while Instant::now() < until {
        let handshake = async {
            let tcp = tcp(port, true)
                .await
                .map_err(|e| format!("connect error: {e}"))?;
            connector
                .connect(server_name(), tcp)
                .await
                .map(drop)
                .map_err(|e| format!("TLS error: {e}"))
        };
        match timeout_at(until, handshake).await {
            Err(_) => return,
            Ok(Ok(())) => {
                count.completed.fetch_add(1, Ordering::Relaxed);
            }
            Ok(Err(e)) => {
                count.failed.fetch_add(1, Ordering::Relaxed);
                let mut first = count
                    .first_failure
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                first.get_or_insert(e);
            }
        }
    }
}

fn flood(seconds: u64) -> Result<(), String> {
    let folder = Folder::new()?;
    let pair = pair(&folder.0)?;
    let connector = TlsConnector::from(Arc::new(client_config(&pair.ca)?));
    let relay = RelayChild::start(Some((&pair.cert, &pair.key)))?;
    let (port, pid, peak_kb) = (relay.port, relay.pid(), relay.peak_kb.clone());
    let runtime = client_runtime()?;
    let target = Arc::new(Target {
        port,
        tls: Some(connector.clone()),
    });
    let count = Arc::new(Handshakes::default());
    let measured = runtime.block_on({
        let count = count.clone();
        async move {
            let origin = Instant::now();
            let seated = seat(target, FLOOD_SESSIONS * 2, FLOOD_SESSIONS, origin).await;
            let phase = Duration::from_secs(seconds);
            let start = Instant::now() + SETTLE;
            let plan = Plan {
                start,
                split: start + phase,
                stop: start + phase * 2,
                end: start + phase * 2 + DRAIN,
            };
            let sessions = tokio::spawn(seated.finish(plan));
            sleep_until(plan.start).await;
            let quiet = cpu_now(pid).await?;
            sleep_until(plan.split).await;
            let flooding = cpu_now(pid).await?;
            peak_kb.store(0, Ordering::Relaxed);
            let clients: Vec<_> = (0..FLOOD_CLIENTS)
                .map(|_| {
                    tokio::spawn(flood_client(
                        port,
                        connector.clone(),
                        plan.stop,
                        count.clone(),
                    ))
                })
                .collect();
            for client in clients {
                let _ = client.await;
            }
            let done = cpu_now(pid).await?;
            let flood_peak_kb = peak_kb.load(Ordering::Relaxed);
            let (reports, open) = sessions.await.map_err(|e| e.to_string())?;
            Ok::<_, String>((
                processor_use(quiet, flooding),
                processor_use(flooding, done),
                flood_peak_kb,
                reports,
                open,
            ))
        }
    });
    drop(relay);
    drop(folder);
    let (quiet_use, flood_use, flood_peak_kb, reports, open) = measured?;
    drop(open);
    let t = tally(reports);
    let completed = count.completed.load(Ordering::Relaxed);
    let failed = count.failed.load(Ordering::Relaxed);
    println!("handshakes: {completed} (failed: {failed})");
    println!(
        "handshakes a second: {}",
        (completed as f64 / seconds as f64).round()
    );
    println!("relay processor use, quiet: {quiet_use:.0} %");
    println!("relay processor use, flood: {flood_use:.0} %");
    println!("relay peak memory, flood: {}", mb(flood_peak_kb));
    for (phase, name) in ["quiet", "flood"].into_iter().enumerate() {
        println!(
            "open sessions, {name}: p50 {}, p99 {}, lost {}",
            ms(percentile(&t.delays[phase], 50)),
            ms(percentile(&t.delays[phase], 99)),
            t.lost[phase]
        );
    }
    println!("open sessions held: {} of {}", t.held, FLOOD_SESSIONS * 2);
    if failed > 0 {
        let first = count
            .first_failure
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        println!(
            "first handshake failure: {}",
            first.as_deref().unwrap_or("unknown")
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(text: &str) -> Vec<String> {
        text.split_whitespace().map(str::to_string).collect()
    }

    #[test]
    fn the_load_percentiles_of_a_known_list() {
        let list: Vec<u64> = (1..=100).collect();
        assert_eq!(percentile(&list, 50), Some(50));
        assert_eq!(percentile(&list, 99), Some(99));
        let list: Vec<u64> = (1..=1000).collect();
        assert_eq!(percentile(&list, 50), Some(500));
        assert_eq!(percentile(&list, 99), Some(990));
        assert_eq!(percentile(&[1, 3, 5], 50), Some(3));
        assert_eq!(percentile(&[1, 3, 5], 99), Some(5));
        assert_eq!(percentile(&[7], 99), Some(7));
        assert_eq!(percentile(&[], 50), None);
    }

    #[test]
    fn the_load_arguments_are_read() {
        assert_eq!(
            parse(&args("--connections 1000 --sessions 125 --seconds 30")),
            Ok(Mode::Load {
                connections: 1000,
                sessions: 125,
                seconds: 30
            })
        );
        assert_eq!(
            parse(&args("--handshake-flood --seconds 5")),
            Ok(Mode::Flood { seconds: 5 })
        );
    }

    #[test]
    fn a_load_argument_that_is_missing_or_not_a_number_stops_with_a_message() {
        for (line, message) in [
            ("--connections 16 --sessions 2", "--seconds is missing"),
            ("--sessions 2 --seconds 2", "--connections is missing"),
            ("--connections 16 --seconds 2", "--sessions is missing"),
            (
                "--connections 16 --sessions 2 --seconds",
                "--seconds needs a number after it",
            ),
            (
                "--connections many --sessions 2 --seconds 2",
                r#"--connections must be a whole number of at least 1, not "many""#,
            ),
            (
                "--connections 16 --sessions 2 --seconds 0",
                r#"--seconds must be a whole number of at least 1, not "0""#,
            ),
            (
                "--connections 16 --sessions -2 --seconds 2",
                r#"--sessions must be a whole number of at least 1, not "-2""#,
            ),
            ("--handshake-flood", "--seconds is missing"),
            ("--connection 16", r#"unknown argument "--connection""#),
        ] {
            assert_eq!(parse(&args(line)), Err(message.to_string()), "{line}");
        }
    }

    #[test]
    fn a_load_run_with_more_sessions_than_half_its_connections_stops_with_a_message() {
        assert_eq!(
            parse(&args("--connections 16 --sessions 9 --seconds 2")),
            Err(
                "--sessions may be at most half of --connections: each session needs a host and a guest"
                    .to_string()
            )
        );
        assert!(parse(&args("--connections 16 --sessions 8 --seconds 2")).is_ok());
    }

    #[test]
    fn the_load_reads_processor_time_as_ps_writes_it() {
        assert_eq!(cpu_seconds("0:01.50"), Some(1.5));
        assert_eq!(cpu_seconds(" 61:16.81\n"), Some(3676.81));
        assert_eq!(cpu_seconds("1:00:00.00"), Some(3600.0));
        assert_eq!(cpu_seconds("1-00:00:01.00"), Some(86401.0));
        assert_eq!(cpu_seconds(""), None);
    }
}
