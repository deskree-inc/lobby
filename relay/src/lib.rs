#![forbid(unsafe_code)]
//! The relay of `docs/relay/protocol.md`: it holds sessions in memory and forwards data frames by
//! their five-byte header. It writes nothing to disk, and its log holds one line when a session
//! opens and one when it ends.

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::net::TcpListener;

mod limits;
mod session;
mod tls;
mod wire;

pub use limits::Limits;
pub use tls::Tls;

/// Timing and numbering that tests shorten or move. Not a setting: the program always uses the
/// default.
#[derive(Clone, Copy, Debug)]
pub struct Tuning {
    /// How long a lost connection keeps its place for a resume.
    pub resume_window: Duration,
    /// The first guest's number; the next guests count up from it. At least 1.
    pub first_guest_number: u32,
    /// How long a connection has, from its acceptance, to be given a place.
    pub first_message_wait: Duration,
    /// How many joins one address may have answered within `join_window`.
    pub joins_per_address: u32,
    /// The sliding window of `joins_per_address`. More than zero.
    pub join_window: Duration,
}

impl Default for Tuning {
    fn default() -> Self {
        Tuning {
            resume_window: Duration::from_secs(30),
            first_guest_number: 1,
            first_message_wait: Duration::from_secs(10),
            joins_per_address: 10,
            join_window: Duration::from_secs(10),
        }
    }
}

/// Accepts plain WebSocket connections on any path until the listener fails. It fails at once with
/// `InvalidInput` when `limits.max_message_bytes` is over 1,048,576. The floor of 1,024 is checked
/// where the settings are read ([`Limits::from_vars`]), not here.
pub fn serve(listener: TcpListener, limits: Limits) -> impl Future<Output = std::io::Result<()>> {
    serve_with(listener, limits, Tuning::default())
}

/// [`serve`], with the timing and numbering of [`Tuning`] given.
pub fn serve_with(
    listener: TcpListener,
    limits: Limits,
    tuning: Tuning,
) -> impl Future<Output = std::io::Result<()>> {
    run(listener, limits, tuning, None)
}

/// [`serve`] for `wss://` only: every connection does a TLS handshake with the certificate `tls`
/// holds at its acceptance, in its own task and inside the time it has for the WebSocket upgrade,
/// before that upgrade.
pub fn serve_tls(
    listener: TcpListener,
    limits: Limits,
    tls: Arc<Tls>,
) -> impl Future<Output = std::io::Result<()>> {
    run(listener, limits, Tuning::default(), Some(tls))
}

fn run(
    listener: TcpListener,
    limits: Limits,
    tuning: Tuning,
    tls: Option<Arc<Tls>>,
) -> impl Future<Output = std::io::Result<()>> {
    let max_message_bytes = limits.max_message_bytes;
    let relay = Arc::new(session::Relay::new(limits, tuning));
    async move {
        if max_message_bytes > session::DATA_BYTES.min(session::GUEST_BYTES) as u64 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "max_message_bytes is larger than a connection's queue",
            ));
        }
        // Forgets, once a window, the addresses whose last joins have left it.
        let mut sweep = tokio::time::interval(tuning.join_window);
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let (stream, peer) = accepted?;
                    match &tls {
                        None => tokio::spawn(session::connection(relay.clone(), stream, peer.ip())),
                        Some(tls) => {
                            let stream = tls.stream(stream);
                            tokio::spawn(session::connection(relay.clone(), stream, peer.ip()))
                        }
                    };
                }
                _ = sweep.tick() => relay.sweep(),
            }
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) enum SessionEvent {
    Opened,
    Ended,
}

pub(crate) fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn session_line(event: SessionEvent, time: u64, participants: u64) -> String {
    let event = match event {
        SessionEvent::Opened => "opened",
        SessionEvent::Ended => "ended",
    };
    format!("time={time} session {event} participants={participants}")
}

/// The relay's only log: one line on standard error. It is given the event, the time and the
/// count, and nothing that could carry a token, a session id or a frame's bytes.
pub(crate) fn log_session(event: SessionEvent, time: u64, participants: u64) {
    eprintln!("{}", session_line(event, time, participants));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_line_holds_the_time_the_event_and_the_count() {
        assert_eq!(
            session_line(SessionEvent::Opened, 1764671405, 1),
            "time=1764671405 session opened participants=1"
        );
        assert_eq!(
            session_line(SessionEvent::Ended, 1764671460, 3),
            "time=1764671460 session ended participants=3"
        );
    }

    #[test]
    fn the_defaults_are_the_wire_s() {
        let limits = Limits::default();
        assert_eq!(
            (limits.max_message_bytes, limits.bytes_per_second),
            (65536, 1048576)
        );
        let tuning = Tuning::default();
        assert_eq!(tuning.resume_window, Duration::from_secs(30));
        assert_eq!(tuning.first_guest_number, 1);
        assert_eq!(tuning.first_message_wait, Duration::from_secs(10));
        assert_eq!(tuning.joins_per_address, 10);
        assert_eq!(tuning.join_window, Duration::from_secs(10));
    }
}
