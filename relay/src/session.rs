//! Sessions in memory: who holds which place, where each frame goes, and each connection's
//! bounded outgoing queue. The shared state is behind one lock that is never held across an `.await`.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::Notify;
use tokio_tungstenite::accept_async_with_config;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

use crate::wire::{self, ClientMessage, DataKind, Parsed, SessionId, Token};
use crate::{Limits, SessionEvent, Tuning, log_session, unix_seconds};

/// At most this many frames wait for one connection.
pub(crate) const QUEUE_FRAMES: usize = 256;
/// At most this many bytes, counting each whole frame, wait for one connection.
pub(crate) const QUEUE_BYTES: usize = 4_194_304;
/// Data frames may fill the queue only up to here. The rest is kept for control messages, so the
/// relay can always tell a connection that someone left, even while data has filled its queue.
pub(crate) const DATA_FRAMES: usize = QUEUE_FRAMES - 32;
/// The bytes data frames may fill. `max_message_bytes` may be no more than this, so one allowed
/// message always fits an empty queue.
pub(crate) const DATA_BYTES: usize = QUEUE_BYTES - 4096;
/// How long a connection has to finish the WebSocket upgrade.
const HANDSHAKE_WAIT: Duration = Duration::from_secs(10);
/// How long a connection the relay closed may take, from the moment it was closed, to be written
/// its last frames and to answer the close, before it is dropped.
const CLOSE_WAIT: Duration = Duration::from_secs(5);

/// What a frame on its way to a connection is, for the queue's accounting.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Fast,
    Reliable,
    Control,
}

impl From<DataKind> for Kind {
    fn from(kind: DataKind) -> Self {
        match kind {
            DataKind::Fast => Kind::Fast,
            DataKind::Reliable => Kind::Reliable,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Admit {
    /// The frame fits and is queued.
    Queued,
    /// A fast frame that does not fit: dropped, and the connection kept.
    Dropped,
    /// A reliable or control frame that does not fit: the connection is closed.
    Full,
}

/// The accounting of one connection's outgoing queue: 256 frames or 4,194,304 bytes, whichever
/// comes first. It never grows past either. Data frames stop at 224 frames or 4,190,208 bytes,
/// so that the rest is always free for control messages.
#[derive(Default)]
pub(crate) struct QueueBudget {
    frames: usize,
    bytes: usize,
}

impl QueueBudget {
    pub(crate) fn admit(&mut self, len: usize, kind: Kind) -> Admit {
        let (frames, bytes) = match kind {
            Kind::Control => (QUEUE_FRAMES, QUEUE_BYTES),
            Kind::Fast | Kind::Reliable => (DATA_FRAMES, DATA_BYTES),
        };
        if self.frames < frames && self.bytes + len <= bytes {
            self.frames += 1;
            self.bytes += len;
            Admit::Queued
        } else if kind == Kind::Fast {
            Admit::Dropped
        } else {
            Admit::Full
        }
    }

    pub(crate) fn release(&mut self, len: usize) {
        self.frames -= 1;
        self.bytes -= len;
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Flow {
    Open,
    /// The relay is closing it: what is queued is written, then a Close frame, and nothing more.
    Sealed,
    /// Dropped at once, with nothing more written.
    Killed,
}

/// A queued frame, with the guest whose data it is when it is a guest's frame for the host.
struct Queued {
    message: Message,
    len: usize,
    from: Option<u32>,
}

struct OutState {
    queue: VecDeque<Queued>,
    budget: QueueBudget,
    /// The frames and bytes each sending guest holds in this queue.
    shares: HashMap<u32, Share>,
    flow: Flow,
}

/// What one guest holds of a queue.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
struct Share {
    frames: usize,
    bytes: usize,
}

impl Share {
    /// The larger of its two fractions, frames of the data frames and bytes of the data bytes,
    /// scaled by both budgets so that it is a whole number.
    fn size(&self) -> usize {
        (self.frames * DATA_BYTES).max(self.bytes * DATA_FRAMES)
    }
}

impl OutState {
    fn release(&mut self, q: &Queued) {
        self.budget.release(q.len);
        if let Some(from) = q.from
            && let Some(share) = self.shares.get_mut(&from)
        {
            share.frames -= 1;
            share.bytes -= q.len;
            if share.frames == 0 {
                self.shares.remove(&from);
            }
        }
    }
}

/// One connection's outgoing queue.
struct Outbox {
    state: Mutex<OutState>,
    ready: Notify,
    sealed: Notify,
    killed: Notify,
}

enum Next {
    Send(Message),
    Close,
    Wait,
}

impl Outbox {
    fn new() -> Self {
        Outbox {
            state: Mutex::new(OutState {
                queue: VecDeque::new(),
                budget: QueueBudget::default(),
                shares: HashMap::new(),
                flow: Flow::Open,
            }),
            ready: Notify::new(),
            sealed: Notify::new(),
            killed: Notify::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, OutState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn is_open(&self) -> bool {
        self.lock().flow == Flow::Open
    }

    /// Queues a frame unless the connection is closing. `Full` means the caller must close someone.
    fn push(&self, message: Message, len: usize, kind: Kind) -> Admit {
        self.push_from(message, len, kind, None)
    }

    /// [`Outbox::push`], counting the frame against the guest `from` when it is a guest's frame.
    fn push_from(&self, message: Message, len: usize, kind: Kind, from: Option<u32>) -> Admit {
        let mut s = self.lock();
        if s.flow != Flow::Open {
            return Admit::Dropped;
        }
        let admit = s.budget.admit(len, kind);
        if admit == Admit::Queued {
            if let Some(from) = from {
                let share = s.shares.entry(from).or_default();
                share.frames += 1;
                share.bytes += len;
            }
            s.queue.push_back(Queued { message, len, from });
            self.ready.notify_one();
        }
        admit
    }

    /// The guest whose frames should leave this queue so that `sender`'s data frame of `len` bytes
    /// fits: the one holding the largest share, when that is not `sender` (who wins a tie) and
    /// taking its frames out makes room. `None` means `sender` is to be closed instead.
    fn to_evict(&self, sender: u32, len: usize) -> Option<u32> {
        let s = self.lock();
        let mine = s.shares.get(&sender).copied().unwrap_or_default().size();
        let (largest, share) = s
            .shares
            .iter()
            .filter(|(_, share)| share.size() > mine)
            .max_by_key(|(from, share)| (share.size(), std::cmp::Reverse(**from)))?;
        let fits = s.budget.frames - share.frames < DATA_FRAMES
            && s.budget.bytes - share.bytes + len <= DATA_BYTES;
        fits.then_some(*largest)
    }

    /// Takes every frame of the guest `from` out of this queue.
    fn purge(&self, from: u32) {
        let mut s = self.lock();
        let queue = std::mem::take(&mut s.queue);
        for q in queue {
            if q.from == Some(from) {
                s.release(&q);
            } else {
                s.queue.push_back(q);
            }
        }
    }

    /// Stops taking frames; what is queued is still written, then a Close frame.
    fn seal(&self) {
        let mut s = self.lock();
        if s.flow == Flow::Open {
            s.flow = Flow::Sealed;
            self.ready.notify_one();
            self.sealed.notify_one();
        }
    }

    /// Drops the connection at once, with nothing more written.
    fn kill(&self) {
        let mut s = self.lock();
        s.flow = Flow::Killed;
        s.queue.clear();
        s.budget = QueueBudget::default();
        s.shares.clear();
        self.killed.notify_one();
    }

    fn next(&self) -> Next {
        let mut s = self.lock();
        if let Some(q) = s.queue.pop_front() {
            s.release(&q);
            return Next::Send(q.message);
        }
        match s.flow {
            Flow::Open => Next::Wait,
            Flow::Sealed | Flow::Killed => Next::Close,
        }
    }
}

/// Where a connection sits: a session and its number there.
#[derive(Clone)]
struct Seat {
    session: SessionId,
    number: u32,
}

/// One WebSocket connection.
pub(crate) struct Conn {
    id: u64,
    outbox: Outbox,
    /// Changed only while the relay's state lock is held.
    seat: Mutex<Option<Seat>>,
}

impl Conn {
    fn seat(&self) -> MutexGuard<'_, Option<Seat>> {
        self.seat.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// A participant's place in a session.
struct Place {
    token: Token,
    /// The connection holding it, or `None` while it is away.
    conn: Option<Arc<Conn>>,
    /// Counts the times it went away, so a resume window that has been overtaken does nothing.
    away: u64,
}

struct Session {
    places: BTreeMap<u32, Place>,
    /// The next guest number, or `None` once 4294967295 has been handed out.
    next_guest: Option<u32>,
    /// Everyone who ever held a place, the host included.
    ever: u64,
}

/// How the relay closes a connection itself.
enum Closing {
    Refuse(&'static str),
    Ended(&'static str),
    Silent,
    Kill,
}

/// A place to free once the current change is done, so that one close causing another is a loop,
/// not a recursion.
enum Free {
    Guest(SessionId, u32),
    Session(SessionId),
}

pub(crate) struct Relay {
    sessions: Mutex<HashMap<SessionId, Session>>,
    limits: Limits,
    tuning: Tuning,
    next_conn: AtomicU64,
}

type Sessions = HashMap<SessionId, Session>;

impl Relay {
    pub(crate) fn new(limits: Limits, tuning: Tuning) -> Self {
        Relay {
            sessions: Mutex::new(HashMap::new()),
            limits,
            tuning,
            next_conn: AtomicU64::new(0),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Sessions> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A text frame from `conn`.
    fn text(self: &Arc<Self>, conn: &Arc<Conn>, text: &str) {
        // Parsed before the lock is taken, so one large frame holds up no other connection.
        let parsed = wire::parse(text);
        let mut sessions = self.lock();
        if !conn.outbox.is_open() {
            return;
        }
        let mut frees = Vec::new();
        let seat = conn.seat().clone();
        match (parsed, seat) {
            (Parsed::Version, _) => close(conn, Closing::Refuse("version"), &mut frees),
            (Parsed::Invalid, _) => close(conn, Closing::Silent, &mut frees),
            (Parsed::Message(ClientMessage::Ping), _) => {
                deliver(conn, wire::pong(), &mut frees);
            }
            (
                Parsed::Message(
                    ClientMessage::Open { .. }
                    | ClientMessage::Join { .. }
                    | ClientMessage::Resume { .. },
                ),
                Some(_),
            ) => close(conn, Closing::Silent, &mut frees),
            (Parsed::Message(ClientMessage::Drop { .. } | ClientMessage::Leave), None) => {
                close(conn, Closing::Silent, &mut frees)
            }
            (Parsed::Message(ClientMessage::Open { session, token }), None) => {
                self.open(&mut sessions, conn, session, token, &mut frees);
            }
            (Parsed::Message(ClientMessage::Join { session, token }), None) => {
                self.join(&mut sessions, conn, session, token, &mut frees);
            }
            (Parsed::Message(ClientMessage::Resume { session, token }), None) => {
                self.resume(&mut sessions, conn, session, token, &mut frees);
            }
            (Parsed::Message(ClientMessage::Drop { participant }), Some(seat)) => {
                drop_guest(&mut sessions, conn, &seat, participant, &mut frees);
            }
            (Parsed::Message(ClientMessage::Leave), Some(_)) => {
                close(conn, Closing::Silent, &mut frees);
            }
        }
        free_all(&mut sessions, frees);
    }

    fn open(
        &self,
        sessions: &mut Sessions,
        conn: &Arc<Conn>,
        id: SessionId,
        token: Token,
        frees: &mut Vec<Free>,
    ) {
        if sessions.contains_key(&id) {
            close(conn, Closing::Silent, frees);
            return;
        }
        let host = Place {
            token,
            conn: Some(conn.clone()),
            away: 0,
        };
        sessions.insert(
            id.clone(),
            Session {
                places: BTreeMap::from([(0, host)]),
                next_guest: Some(self.tuning.first_guest_number),
                ever: 1,
            },
        );
        *conn.seat() = Some(Seat {
            session: id,
            number: 0,
        });
        log_session(SessionEvent::Opened, unix_seconds(), 1);
        deliver(conn, wire::opened(&self.limits), frees);
    }

    fn join(
        &self,
        sessions: &mut Sessions,
        conn: &Arc<Conn>,
        id: SessionId,
        token: Token,
        frees: &mut Vec<Free>,
    ) {
        let Some(session) = sessions.get_mut(&id) else {
            close(conn, Closing::Refuse("no-session"), frees);
            return;
        };
        let mut held = false;
        for place in session.places.values() {
            held |= place.token.matches(&token);
        }
        if held {
            close(conn, Closing::Silent, frees);
            return;
        }
        let Some(number) = session.next_guest else {
            close(conn, Closing::Refuse("session-full"), frees);
            return;
        };
        session.next_guest = number.checked_add(1);
        session.ever += 1;
        session.places.insert(
            number,
            Place {
                token,
                conn: Some(conn.clone()),
                away: 0,
            },
        );
        *conn.seat() = Some(Seat {
            session: id,
            number,
        });
        let host = session.places.get(&0).and_then(|p| p.conn.clone());
        deliver(conn, wire::joined(number, &self.limits), frees);
        if let Some(host) = host {
            deliver(&host, wire::arrived(number), frees);
        }
    }

    fn resume(
        &self,
        sessions: &mut Sessions,
        conn: &Arc<Conn>,
        id: SessionId,
        token: Token,
        frees: &mut Vec<Free>,
    ) {
        let Some(session) = sessions.get_mut(&id) else {
            close(conn, Closing::Refuse("no-session"), frees);
            return;
        };
        // Every place is compared, without stopping at a match.
        let mut found = None;
        for (number, place) in &session.places {
            let matched = place.token.matches(&token);
            found = if matched { Some(*number) } else { found };
        }
        let Some(number) = found else {
            close(conn, Closing::Refuse("no-session"), frees);
            return;
        };
        let place = session.places.get_mut(&number).expect("found above");
        if let Some(old) = place.conn.take() {
            // Replaced: closed with no frame, and its place is not freed.
            *old.seat() = None;
            old.outbox.kill();
        }
        place.conn = Some(conn.clone());
        place.away += 1;
        *conn.seat() = Some(Seat {
            session: id,
            number,
        });
        deliver(conn, wire::resumed(number, &self.limits), frees);
    }

    /// A binary frame from `conn`.
    fn binary(self: &Arc<Self>, conn: &Arc<Conn>, frame: Vec<u8>) {
        let mut sessions = self.lock();
        if !conn.outbox.is_open() {
            return;
        }
        let mut frees = Vec::new();
        let seat = conn.seat().clone();
        match (wire::data_header(&frame), seat) {
            (Some((kind, named)), Some(seat)) => {
                route(&sessions, conn, &seat, kind, named, frame, &mut frees);
            }
            _ => close(conn, Closing::Silent, &mut frees),
        }
        free_all(&mut sessions, frees);
    }

    /// A message over `max_message_bytes`, refused by the socket before it was read: the sender
    /// is closed at once and loses its place.
    fn too_large(self: &Arc<Self>, conn: &Arc<Conn>) {
        let mut sessions = self.lock();
        let mut frees = Vec::new();
        close(conn, Closing::Kill, &mut frees);
        free_all(&mut sessions, frees);
    }

    /// The connection ended by itself: a Close from the client, the end of the stream or a read
    /// error. Its place is kept for the resume window.
    fn lost(self: &Arc<Self>, conn: &Arc<Conn>) {
        let mut sessions = self.lock();
        if !conn.outbox.is_open() {
            return;
        }
        conn.outbox.kill();
        let Some(seat) = conn.seat().take() else {
            return;
        };
        let Some(place) = sessions
            .get_mut(&seat.session)
            .and_then(|s| s.places.get_mut(&seat.number))
        else {
            return;
        };
        if place.conn.as_ref().is_none_or(|c| c.id != conn.id) {
            return;
        }
        place.conn = None;
        place.away += 1;
        let away = place.away;
        let relay = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(relay.tuning.resume_window).await;
            relay.expire(seat, away);
        });
    }

    /// The resume window has passed: the place is gone unless it was resumed meanwhile.
    fn expire(&self, seat: Seat, away: u64) {
        let mut sessions = self.lock();
        let still_away = sessions
            .get(&seat.session)
            .and_then(|s| s.places.get(&seat.number))
            .is_some_and(|p| p.conn.is_none() && p.away == away);
        if still_away {
            free_all(&mut sessions, vec![free_of(seat)]);
        }
    }
}

fn free_of(seat: Seat) -> Free {
    if seat.number == 0 {
        Free::Session(seat.session)
    } else {
        Free::Guest(seat.session, seat.number)
    }
}

/// The relay closes `conn` itself. Its place, if any, is freed at once.
fn close(conn: &Arc<Conn>, how: Closing, frees: &mut Vec<Free>) {
    if !conn.outbox.is_open() {
        return;
    }
    let last = match how {
        Closing::Refuse(code) => Some(wire::refused(code)),
        Closing::Ended(reason) => Some(wire::ended(reason)),
        Closing::Silent | Closing::Kill => None,
    };
    if matches!(how, Closing::Kill) {
        conn.outbox.kill();
    } else if let Some(text) = last {
        let len = text.len();
        match conn.outbox.push(Message::text(text), len, Kind::Control) {
            Admit::Queued => conn.outbox.seal(),
            _ => conn.outbox.kill(),
        }
    } else {
        conn.outbox.seal();
    }
    if let Some(seat) = conn.seat().take() {
        frees.push(free_of(seat));
    }
}

/// Queues a control frame; a connection whose queue is full is closed.
fn deliver(conn: &Arc<Conn>, text: String, frees: &mut Vec<Free>) {
    let len = text.len();
    if conn.outbox.push(Message::text(text), len, Kind::Control) == Admit::Full {
        close(conn, Closing::Kill, frees);
    }
}

/// Sends a data frame on: a guest's to the host with the guest's number, the host's to the guest
/// it names with `0`. A frame for someone away or not in the session is dropped. When the
/// receiver's queue has no room, a fast frame is dropped. A reliable one from the host closes the
/// guest it is for. A reliable one from a guest takes out the frames of the guest holding the
/// largest share of the host's queue, closing that guest if it is connected, and is then queued;
/// but only when that guest is not the sender and taking its frames out makes room. Otherwise the
/// sender is closed and its frame dropped. At most one guest is closed for one frame, a guest who
/// is away keeps its place, and the host is never closed this way.
fn route(
    sessions: &Sessions,
    sender: &Arc<Conn>,
    from: &Seat,
    kind: DataKind,
    named: u32,
    mut frame: Vec<u8>,
    frees: &mut Vec<Free>,
) {
    let Some(session) = sessions.get(&from.session) else {
        return;
    };
    let (to, written) = if from.number == 0 {
        (named, 0)
    } else {
        (0, from.number)
    };
    if from.number == 0 && to == 0 {
        return;
    }
    let Some(receiver) = session.places.get(&to).and_then(|p| p.conn.clone()) else {
        return;
    };
    wire::set_participant(&mut frame, written);
    let len = frame.len();
    if to != 0 {
        if receiver
            .outbox
            .push(Message::binary(frame), len, kind.into())
            == Admit::Full
        {
            close(&receiver, Closing::Kill, frees);
        }
        return;
    }
    let message = Message::binary(frame);
    let push = |message| {
        receiver
            .outbox
            .push_from(message, len, kind.into(), Some(from.number))
    };
    if push(message.clone()) != Admit::Full {
        return;
    }
    match receiver.outbox.to_evict(from.number, len) {
        Some(largest) => {
            receiver.outbox.purge(largest);
            if let Some(conn) = session.places.get(&largest).and_then(|p| p.conn.clone()) {
                close(&conn, Closing::Silent, frees);
            }
            push(message);
        }
        None => close(sender, Closing::Silent, frees),
    }
}

/// `drop` from `conn`, which sits at `seat`.
fn drop_guest(
    sessions: &mut Sessions,
    conn: &Arc<Conn>,
    seat: &Seat,
    participant: u32,
    frees: &mut Vec<Free>,
) {
    if seat.number != 0 {
        close(conn, Closing::Refuse("not-host"), frees);
        return;
    }
    if participant == 0 {
        return;
    }
    let Some(place) = sessions
        .get_mut(&seat.session)
        .and_then(|s| s.places.get_mut(&participant))
    else {
        return;
    };
    match place.conn.take() {
        Some(guest) => close(&guest, Closing::Ended("dropped"), frees),
        None => frees.push(Free::Guest(seat.session.clone(), participant)),
    }
}

/// Frees places until nothing more follows: a guest's place is gone and the host is told; a
/// host's place is gone and the session ends for every guest.
fn free_all(sessions: &mut Sessions, mut frees: Vec<Free>) {
    while let Some(free) = frees.pop() {
        match free {
            Free::Guest(id, number) => {
                let Some(session) = sessions.get_mut(&id) else {
                    continue;
                };
                if session.places.remove(&number).is_none() {
                    continue;
                }
                if let Some(host) = session.places.get(&0).and_then(|p| p.conn.clone()) {
                    deliver(&host, wire::left(number), &mut frees);
                }
            }
            Free::Session(id) => {
                let Some(session) = sessions.remove(&id) else {
                    continue;
                };
                for (number, place) in session.places {
                    let Some(conn) = place.conn else { continue };
                    if number == 0 {
                        close(&conn, Closing::Silent, &mut frees);
                    } else {
                        close(&conn, Closing::Ended("host-left"), &mut frees);
                    }
                }
                log_session(SessionEvent::Ended, unix_seconds(), session.ever);
            }
        }
    }
}

/// Serves one connection until it ends. Generic over the stream, so a TLS stream fits as well.
pub(crate) async fn connection<S>(relay: Arc<Relay>, stream: S)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let max = usize::try_from(relay.limits.max_message_bytes).unwrap_or(usize::MAX);
    let config = WebSocketConfig::default()
        .max_message_size(Some(max))
        .max_frame_size(Some(max));
    let handshake = accept_async_with_config(stream, Some(config));
    let Ok(Ok(ws)) = tokio::time::timeout(HANDSHAKE_WAIT, handshake).await else {
        return;
    };
    let conn = Arc::new(Conn {
        id: relay.next_conn.fetch_add(1, Ordering::Relaxed),
        outbox: Outbox::new(),
        seat: Mutex::new(None),
    });
    let (mut sink, mut source) = ws.split();

    let reading = async {
        while let Some(item) = source.next().await {
            match item {
                Ok(Message::Text(text)) => relay.text(&conn, text.as_str()),
                Ok(Message::Binary(bytes)) => relay.binary(&conn, bytes.to_vec()),
                Err(WsError::Capacity(_)) => {
                    relay.too_large(&conn);
                    break;
                }
                Ok(Message::Close(_)) | Err(_) => break,
                Ok(_) => {}
            }
        }
    };
    let writing = async {
        loop {
            match conn.outbox.next() {
                Next::Send(message) => sink.send(message).await?,
                Next::Close => {
                    sink.send(Message::Close(None)).await?;
                    return Ok::<(), tokio_tungstenite::tungstenite::Error>(());
                }
                Next::Wait => conn.outbox.ready.notified().await,
            }
        }
    };
    // Once the relay closes the connection, a client that does not read cannot keep it open.
    let deadline = async {
        conn.outbox.sealed.notified().await;
        tokio::time::sleep(CLOSE_WAIT).await;
    };
    tokio::pin!(reading, writing, deadline);

    tokio::select! {
        () = &mut reading => relay.lost(&conn),
        written = &mut writing => {
            if written.is_err() {
                relay.lost(&conn);
            } else {
                // The relay closed it: wait for the client's answer, reading nothing.
                tokio::select! {
                    () = &mut reading => {}
                    () = &mut deadline => {}
                }
            }
        }
        () = &mut deadline => {}
        () = conn.outbox.killed.notified() => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_frame_count_is_reached_first() {
        let mut b = QueueBudget::default();
        for _ in 0..DATA_FRAMES {
            assert_eq!(b.admit(10, Kind::Reliable), Admit::Queued);
        }
        assert_eq!(b.admit(10, Kind::Fast), Admit::Dropped);
        assert_eq!(b.admit(10, Kind::Reliable), Admit::Full);
        for _ in DATA_FRAMES..QUEUE_FRAMES {
            assert_eq!(b.admit(10, Kind::Control), Admit::Queued);
        }
        assert_eq!(b.admit(10, Kind::Control), Admit::Full);
        assert_eq!((b.frames, b.bytes), (QUEUE_FRAMES, 10 * QUEUE_FRAMES));
        b.release(10);
        assert_eq!(b.admit(10, Kind::Fast), Admit::Dropped);
        assert_eq!(b.admit(10, Kind::Control), Admit::Queued);
    }

    #[test]
    fn the_byte_count_is_reached_first() {
        let mut b = QueueBudget::default();
        assert_eq!(b.admit(DATA_BYTES - 100, Kind::Fast), Admit::Queued);
        assert_eq!(b.admit(100, Kind::Reliable), Admit::Queued);
        assert_eq!((b.frames, b.bytes), (2, DATA_BYTES));
        assert_eq!(b.admit(1, Kind::Fast), Admit::Dropped);
        assert_eq!(b.admit(1, Kind::Reliable), Admit::Full);
        assert_eq!(
            b.admit(QUEUE_BYTES - DATA_BYTES, Kind::Control),
            Admit::Queued
        );
        assert_eq!(b.bytes, QUEUE_BYTES);
        assert_eq!(b.admit(1, Kind::Control), Admit::Full);
        b.release(100);
        assert_eq!(b.admit(100, Kind::Reliable), Admit::Full);
        assert_eq!(b.admit(100, Kind::Control), Admit::Queued);
    }

    #[test]
    fn a_dropped_or_refused_frame_is_not_counted() {
        let mut b = QueueBudget::default();
        assert_eq!(b.admit(DATA_BYTES, Kind::Reliable), Admit::Queued);
        assert_eq!(b.admit(5, Kind::Fast), Admit::Dropped);
        assert_eq!(b.admit(5, Kind::Reliable), Admit::Full);
        assert_eq!((b.frames, b.bytes), (1, DATA_BYTES));
    }

    #[test]
    fn one_message_of_the_largest_allowed_size_fits_an_empty_queue() {
        let mut b = QueueBudget::default();
        let largest = usize::try_from(Limits::default().max_message_bytes).unwrap();
        assert!(largest <= DATA_BYTES);
        assert_eq!(b.admit(DATA_BYTES, Kind::Reliable), Admit::Queued);
    }

    #[test]
    fn a_share_is_the_larger_of_its_frame_and_byte_fractions() {
        let tiny_many = Share {
            frames: 112,
            bytes: 112 * 6,
        };
        let one_large = Share {
            frames: 1,
            bytes: 60_000,
        };
        let half_bytes = Share {
            frames: 3,
            bytes: DATA_BYTES / 2,
        };
        assert!(tiny_many.size() > one_large.size());
        assert_eq!(tiny_many.size(), half_bytes.size().max(tiny_many.size()));
        assert_eq!(
            Share {
                frames: DATA_FRAMES,
                bytes: 0
            }
            .size(),
            Share {
                frames: 0,
                bytes: DATA_BYTES
            }
            .size()
        );
    }

    #[test]
    fn the_guest_with_the_largest_share_is_evicted_only_when_that_makes_room() {
        let outbox = Outbox::new();
        let frame = |n: usize| Message::binary(vec![1u8; n]);
        // Guest 1 holds many tiny frames, guest 2 one large one.
        for _ in 0..150 {
            outbox.push_from(frame(6), 6, Kind::Fast, Some(1));
        }
        outbox.push_from(frame(60_000), 60_000, Kind::Reliable, Some(2));
        for _ in 0..73 {
            outbox.push_from(frame(6), 6, Kind::Fast, Some(3));
        }
        assert_eq!(
            outbox.push_from(frame(6), 6, Kind::Reliable, Some(2)),
            Admit::Full
        );
        // By frames guest 1 holds the most; guest 2 is not taken for its bytes.
        assert_eq!(outbox.to_evict(2, 6), Some(1));
        assert_eq!(outbox.to_evict(4, 6), Some(1));
        // The largest is the sender itself: nobody else goes.
        assert_eq!(outbox.to_evict(1, 6), None);
        outbox.purge(1);
        {
            let s = outbox.lock();
            assert_eq!(s.queue.len(), 74);
            assert_eq!(s.budget.frames, 74);
            assert_eq!(s.budget.bytes, 60_000 + 73 * 6);
            assert_eq!(s.shares.get(&1), None);
            assert_eq!(
                s.shares.get(&2),
                Some(&Share {
                    frames: 1,
                    bytes: 60_000
                })
            );
        }
        // Writing a frame releases its share.
        while let Next::Send(_) = outbox.next() {}
        assert!(outbox.lock().shares.is_empty());
    }

    #[test]
    fn no_guest_is_evicted_when_taking_its_frames_out_would_not_make_room() {
        let outbox = Outbox::new();
        let frame = |n: usize| Message::binary(vec![1u8; n]);
        // Guest 1 holds the largest share, by frames, but few bytes. Guests 2 to 4 hold the bytes.
        for _ in 0..150 {
            outbox.push_from(frame(10), 10, Kind::Fast, Some(1));
        }
        let big = (DATA_BYTES - 2000) / 63;
        for guest in 2..=4 {
            for _ in 0..21 {
                outbox.push_from(frame(big), big, Kind::Fast, Some(guest));
            }
        }
        let shares = outbox.lock().shares.clone();
        assert!((2..=4).all(|g| shares[&1].size() > shares[&g].size()));
        // Taking guest 1's frames out frees 1,500 bytes: not enough for 60,000, enough for 1,000.
        assert_eq!(outbox.to_evict(5, 60_000), None);
        assert_eq!(outbox.to_evict(5, 1000), Some(1));
        // A tie goes to the sender.
        let tie = Outbox::new();
        tie.push_from(frame(10), 10, Kind::Fast, Some(5));
        tie.push_from(frame(10), 10, Kind::Fast, Some(6));
        assert_eq!(tie.to_evict(5, 10), None);
        assert_eq!(tie.to_evict(6, 10), None);
    }

    #[test]
    fn an_outbox_never_holds_more_than_its_budget() {
        let outbox = Outbox::new();
        let frame = || Message::binary(vec![2u8; 60_000]);
        let mut queued = 0;
        for _ in 0..100 {
            if outbox.push(frame(), 60_000, Kind::Fast) == Admit::Queued {
                queued += 1;
            }
        }
        assert_eq!(queued, DATA_BYTES / 60_000);
        assert_eq!(outbox.push(frame(), 60_000, Kind::Reliable), Admit::Full);
        assert_eq!(outbox.lock().queue.len(), queued);
    }
}
