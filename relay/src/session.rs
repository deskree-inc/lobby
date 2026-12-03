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
/// At most this many of one guest's frames wait in the host's queue.
pub(crate) const GUEST_FRAMES: usize = 64;
/// At most this many bytes of one guest's frames wait in the host's queue. `max_message_bytes`
/// may be no more than this, so one allowed message always fits.
pub(crate) const GUEST_BYTES: usize = 1_048_576;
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

/// A queued frame, with the guest whose data it is when it is a guest's frame for the host. Such
/// a frame counts against that guest's allowance; every other frame counts against the queue's
/// own budget.
struct Queued {
    message: Message,
    len: usize,
    from: Option<u32>,
    /// For a `left` sent to the host: the gone place to remove once the frame leaves the queue.
    departure: Option<Seat>,
}

struct OutState {
    queue: VecDeque<Queued>,
    budget: QueueBudget,
    /// What each guest has waiting in this queue, when it is the host's.
    allowances: HashMap<u32, Allowance>,
    flow: Flow,
}

/// One guest's frames waiting in the host's queue: at most 64 frames and 1,048,576 bytes. A
/// guest's allowance is its own: what other guests send never changes it.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(crate) struct Allowance {
    frames: usize,
    bytes: usize,
}

impl Allowance {
    pub(crate) fn admit(&mut self, len: usize, kind: Kind) -> Admit {
        if self.frames < GUEST_FRAMES && self.bytes + len <= GUEST_BYTES {
            self.frames += 1;
            self.bytes += len;
            Admit::Queued
        } else if kind == Kind::Fast {
            Admit::Dropped
        } else {
            Admit::Full
        }
    }

    fn release(&mut self, len: usize) {
        self.frames -= 1;
        self.bytes -= len;
    }
}

impl OutState {
    fn admit(&mut self, len: usize, kind: Kind, from: Option<u32>) -> Admit {
        match from {
            Some(from) => self.allowances.entry(from).or_default().admit(len, kind),
            None => self.budget.admit(len, kind),
        }
    }

    fn release(&mut self, q: &Queued) {
        match q.from {
            Some(from) => {
                if let Some(allowance) = self.allowances.get_mut(&from) {
                    allowance.release(q.len);
                    if allowance.frames == 0 {
                        self.allowances.remove(&from);
                    }
                }
            }
            None => self.budget.release(q.len),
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
    /// A frame to write, with the gone place to remove now that it has left the queue.
    Send(Message, Option<Seat>),
    Close,
    Wait,
}

impl Outbox {
    fn new() -> Self {
        Outbox {
            state: Mutex::new(OutState {
                queue: VecDeque::new(),
                budget: QueueBudget::default(),
                allowances: HashMap::new(),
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

    /// [`Outbox::push`] for a guest's data frame for the host, counted against that guest's own
    /// allowance.
    fn push_from(&self, message: Message, len: usize, kind: Kind, from: Option<u32>) -> Admit {
        let mut s = self.lock();
        if s.flow != Flow::Open {
            return Admit::Dropped;
        }
        let admit = s.admit(len, kind, from);
        if admit == Admit::Queued {
            s.queue.push_back(Queued {
                message,
                len,
                from,
                departure: None,
            });
            self.ready.notify_one();
        }
        admit
    }

    /// Queues `left` for the host, carrying the gone place it releases once it is taken off the
    /// queue to be written.
    fn push_departure(&self, text: String, seat: Seat) -> Admit {
        let mut s = self.lock();
        if s.flow != Flow::Open {
            return Admit::Dropped;
        }
        let len = text.len();
        let admit = s.admit(len, Kind::Control, None);
        if admit == Admit::Queued {
            s.queue.push_back(Queued {
                message: Message::text(text),
                len,
                from: None,
                departure: Some(seat),
            });
            self.ready.notify_one();
        }
        admit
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

    /// Drops the connection at once, with nothing more written. Returns the gone places whose
    /// `left` was still queued, for the caller to remove.
    #[must_use]
    fn kill(&self) -> Vec<Seat> {
        let mut s = self.lock();
        s.flow = Flow::Killed;
        let departures = s.queue.drain(..).filter_map(|q| q.departure).collect();
        s.budget = QueueBudget::default();
        s.allowances.clear();
        self.killed.notify_one();
        departures
    }

    fn next(&self) -> Next {
        let mut s = self.lock();
        if let Some(q) = s.queue.pop_front() {
            s.release(&q);
            return Next::Send(q.message, q.departure);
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
    fn new(id: u64) -> Self {
        Conn {
            id,
            outbox: Outbox::new(),
            seat: Mutex::new(None),
        }
    }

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
    /// The guest has left for good, but the host has not yet been sent its `left`. The place
    /// stays taken, with no connection, and its token matches nothing.
    gone: bool,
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
    /// Remove a gone place: its `left` has left the host's queue, or the queue was thrown away.
    Forget(Seat),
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
            gone: false,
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
            held |= place.token.matches(&token) & !place.gone;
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
                gone: false,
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
            let matched = place.token.matches(&token) & !place.gone;
            found = if matched { Some(*number) } else { found };
        }
        let Some(number) = found else {
            close(conn, Closing::Refuse("no-session"), frees);
            return;
        };
        let place = session.places.get_mut(&number).expect("found above");
        let mut forget = Vec::new();
        if let Some(old) = place.conn.take() {
            // Replaced: closed with no frame, and its place is not freed.
            *old.seat() = None;
            forget = old.outbox.kill();
        }
        place.conn = Some(conn.clone());
        place.away += 1;
        *conn.seat() = Some(Seat {
            session: id,
            number,
        });
        frees.extend(forget.into_iter().map(Free::Forget));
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
        let forget = conn.outbox.kill().into_iter().map(Free::Forget).collect();
        free_all(&mut sessions, forget);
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

    /// The next frame to write to `conn`. When it is the host's `left` for a gone place, that
    /// place is removed now: the frame is off the queue, and the guest's data went before it.
    fn take_next(&self, conn: &Conn) -> Next {
        let next = conn.outbox.next();
        if let Next::Send(_, Some(seat)) = &next {
            free_all(&mut self.lock(), vec![Free::Forget(seat.clone())]);
        }
        next
    }

    /// The connection's task has ended: whatever is still queued is thrown away, and so are the
    /// gone places waiting on it.
    fn finished(&self, conn: &Conn) {
        let mut sessions = self.lock();
        let forget = conn.outbox.kill().into_iter().map(Free::Forget).collect();
        free_all(&mut sessions, forget);
    }

    /// The resume window has passed: the place is gone unless it was resumed meanwhile.
    fn expire(&self, seat: Seat, away: u64) {
        let mut sessions = self.lock();
        let still_away = sessions
            .get(&seat.session)
            .and_then(|s| s.places.get(&seat.number))
            .is_some_and(|p| p.conn.is_none() && !p.gone && p.away == away);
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
        frees.extend(conn.outbox.kill().into_iter().map(Free::Forget));
    } else if let Some(text) = last {
        let len = text.len();
        match conn.outbox.push(Message::text(text), len, Kind::Control) {
            Admit::Queued => conn.outbox.seal(),
            _ => frees.extend(conn.outbox.kill().into_iter().map(Free::Forget)),
        }
    } else {
        conn.outbox.seal();
    }
    if let Some(seat) = conn.seat().take() {
        frees.push(free_of(seat));
    }
}

/// Queues a control frame. A guest whose queue is full is closed. The host never is: a control
/// frame for a host that has 256 control frames waiting unread is dropped.
fn deliver(conn: &Arc<Conn>, text: String, frees: &mut Vec<Free>) {
    let len = text.len();
    let is_host = conn.seat().as_ref().is_some_and(|seat| seat.number == 0);
    if conn.outbox.push(Message::text(text), len, Kind::Control) == Admit::Full && !is_host {
        close(conn, Closing::Kill, frees);
    }
}

/// Sends a data frame on: a guest's to the host with the guest's number, the host's to the guest
/// it names with `0`. A frame for someone away or not in the session is dropped. A guest's frame
/// for the host counts against that guest's own allowance in the host's queue: past it, a fast
/// frame is dropped and a reliable one closes the sender. The host's frame for a guest counts
/// against that guest's queue: past it, a fast frame is dropped and a reliable one closes that
/// guest. The host is never closed this way, and no guest for another's frames.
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
    if receiver
        .outbox
        .push_from(Message::binary(frame), len, kind.into(), Some(from.number))
        == Admit::Full
    {
        close(sender, Closing::Silent, frees);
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
        .filter(|place| !place.gone)
    else {
        return;
    };
    match place.conn.take() {
        Some(guest) => close(&guest, Closing::Ended("dropped"), frees),
        None => frees.push(Free::Guest(seat.session.clone(), participant)),
    }
}

/// Frees places until nothing more follows. A guest's place is gone and the host is told: while
/// the host is connected, the place stays taken until its `left` leaves the host's queue. A
/// host's place is gone and the session ends for every guest.
fn free_all(sessions: &mut Sessions, mut frees: Vec<Free>) {
    while let Some(free) = frees.pop() {
        match free {
            Free::Guest(id, number) => {
                let Some(session) = sessions.get_mut(&id) else {
                    continue;
                };
                let host = session.places.get(&0).and_then(|p| p.conn.clone());
                let Some(place) = session.places.get_mut(&number).filter(|p| !p.gone) else {
                    continue;
                };
                let seat = Seat {
                    session: id,
                    number,
                };
                let held = host.is_some_and(|host| {
                    host.outbox.push_departure(wire::left(number), seat) == Admit::Queued
                });
                if held {
                    place.conn = None;
                    place.gone = true;
                } else {
                    session.places.remove(&number);
                }
            }
            Free::Forget(seat) => {
                if let Some(session) = sessions.get_mut(&seat.session)
                    && session.places.get(&seat.number).is_some_and(|p| p.gone)
                {
                    session.places.remove(&seat.number);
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
    let conn = Arc::new(Conn::new(relay.next_conn.fetch_add(1, Ordering::Relaxed)));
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
            match relay.take_next(&conn) {
                Next::Send(message, _) => sink.send(message).await?,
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
    relay.finished(&conn);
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
        assert!(largest <= GUEST_BYTES);
        assert_eq!(b.admit(DATA_BYTES, Kind::Reliable), Admit::Queued);
        assert_eq!(
            Allowance::default().admit(GUEST_BYTES, Kind::Reliable),
            Admit::Queued
        );
    }

    #[test]
    fn a_guests_allowance_is_64_frames_or_1_mb() {
        let mut a = Allowance::default();
        for _ in 0..GUEST_FRAMES {
            assert_eq!(a.admit(6, Kind::Reliable), Admit::Queued);
        }
        assert_eq!(a.admit(6, Kind::Fast), Admit::Dropped);
        assert_eq!(a.admit(6, Kind::Reliable), Admit::Full);
        a.release(6);
        assert_eq!(a.admit(6, Kind::Reliable), Admit::Queued);

        let mut a = Allowance::default();
        assert_eq!(a.admit(GUEST_BYTES - 10, Kind::Fast), Admit::Queued);
        assert_eq!(a.admit(10, Kind::Fast), Admit::Queued);
        assert_eq!(a.admit(1, Kind::Fast), Admit::Dropped);
        assert_eq!(a.admit(1, Kind::Reliable), Admit::Full);
        assert_eq!((a.frames, a.bytes), (2, GUEST_BYTES));
    }

    #[test]
    fn each_guest_has_its_own_allowance_in_the_hosts_queue() {
        let outbox = Outbox::new();
        let frame = |n: usize| Message::binary(vec![1u8; n]);
        for _ in 0..GUEST_FRAMES {
            assert_eq!(
                outbox.push_from(frame(6), 6, Kind::Fast, Some(1)),
                Admit::Queued
            );
        }
        assert_eq!(
            outbox.push_from(frame(6), 6, Kind::Reliable, Some(1)),
            Admit::Full
        );
        // Guest 1's full allowance changes nothing for guest 2, or for control frames.
        assert_eq!(
            outbox.push_from(frame(60_000), 60_000, Kind::Reliable, Some(2)),
            Admit::Queued
        );
        assert_eq!(
            outbox.push(Message::text("{}"), 2, Kind::Control),
            Admit::Queued
        );
        {
            let s = outbox.lock();
            assert_eq!(s.queue.len(), GUEST_FRAMES + 2);
            assert_eq!(
                s.allowances[&1],
                Allowance {
                    frames: GUEST_FRAMES,
                    bytes: 6 * GUEST_FRAMES
                }
            );
            assert_eq!(
                s.allowances[&2],
                Allowance {
                    frames: 1,
                    bytes: 60_000
                }
            );
            assert_eq!((s.budget.frames, s.budget.bytes), (1, 2));
        }
        // Writing a frame releases it from its own allowance.
        assert!(matches!(outbox.next(), Next::Send(_, _)));
        assert_eq!(
            outbox.push_from(frame(6), 6, Kind::Reliable, Some(1)),
            Admit::Queued
        );
        while let Next::Send(_, _) = outbox.next() {}
        let s = outbox.lock();
        assert!(s.allowances.is_empty());
        assert_eq!((s.budget.frames, s.budget.bytes), (0, 0));
    }

    #[test]
    fn the_hosts_control_frames_stop_at_256_without_closing_it() {
        let outbox = Outbox::new();
        for _ in 0..QUEUE_FRAMES {
            assert_eq!(
                outbox.push(Message::text("{}"), 2, Kind::Control),
                Admit::Queued
            );
        }
        assert_eq!(
            outbox.push(Message::text("{}"), 2, Kind::Control),
            Admit::Full
        );
        // A guest's data still has its own allowance.
        assert_eq!(
            outbox.push_from(Message::binary(vec![1u8; 9]), 9, Kind::Reliable, Some(1)),
            Admit::Queued
        );
    }

    // A relay driven directly, with no sockets: `take_next` stands for the host's connection
    // writing its next frame.

    const SID: &str = "5e55101d000000000000000000000c01";

    fn new_relay() -> Arc<Relay> {
        Arc::new(Relay::new(Limits::default(), Tuning::default()))
    }

    fn new_conn(relay: &Relay) -> Arc<Conn> {
        Arc::new(Conn::new(relay.next_conn.fetch_add(1, Ordering::Relaxed)))
    }

    fn token(n: u32) -> String {
        format!("70ce00000000000000000000{n:08x}")
    }

    fn place_msg(t: &str, n: u32) -> String {
        format!(
            r#"{{"t":"{t}","v":1,"session":"{SID}","token":"{}"}}"#,
            token(n)
        )
    }

    /// Everything waiting for `conn`, written in order.
    fn drain(relay: &Relay, conn: &Conn) -> Vec<Message> {
        let mut written = Vec::new();
        while let Next::Send(message, _) = relay.take_next(conn) {
            written.push(message);
        }
        written
    }

    /// The session's places, with whether each is gone.
    fn places(relay: &Relay) -> Vec<(u32, bool)> {
        let sessions = relay.lock();
        assert_eq!(sessions.len(), 1);
        sessions
            .values()
            .flat_map(|session| session.places.iter().map(|(n, p)| (*n, p.gone)))
            .collect()
    }

    fn allowance(conn: &Conn, guest: u32) -> Option<Allowance> {
        conn.outbox.lock().allowances.get(&guest).copied()
    }

    fn host(relay: &Arc<Relay>) -> Arc<Conn> {
        let h = new_conn(relay);
        relay.text(&h, &place_msg("open", 0));
        drain(relay, &h);
        h
    }

    fn guest(relay: &Arc<Relay>, h: &Conn, n: u32) -> Arc<Conn> {
        let g = new_conn(relay);
        relay.text(&g, &place_msg("join", n));
        drain(relay, h);
        g
    }

    #[tokio::test]
    async fn a_guests_place_is_held_until_the_host_has_been_sent_its_left() {
        let relay = new_relay();
        let h = host(&relay);
        let g = guest(&relay, &h, 1);
        for i in 0..GUEST_FRAMES {
            relay.binary(&g, vec![1, 0, 0, 0, 0, i as u8]);
        }
        relay.text(&g, r#"{"t":"leave"}"#);

        // The host has read nothing: the place is held, gone, and the allowance still counted.
        assert_eq!(places(&relay), vec![(0, false), (1, true)]);
        assert_eq!(allowance(&h, 1).map(|a| a.frames), Some(GUEST_FRAMES));
        // A gone place matches no token.
        let again = new_conn(&relay);
        relay.text(&again, &place_msg("resume", 1));
        assert_eq!(
            drain(&relay, &again),
            vec![Message::text(wire::refused("no-session"))]
        );

        // Writing the guest's data empties its allowance; the place goes with `left`.
        for _ in 0..GUEST_FRAMES {
            assert!(matches!(
                relay.take_next(&h),
                Next::Send(Message::Binary(_), None)
            ));
        }
        assert_eq!(allowance(&h, 1), None);
        assert_eq!(places(&relay), vec![(0, false), (1, true)]);
        assert_eq!(drain(&relay, &h), vec![Message::text(wire::left(1))]);
        assert_eq!(places(&relay), vec![(0, false)]);
        assert!(h.outbox.lock().allowances.is_empty());
    }

    #[tokio::test]
    async fn a_thousand_joins_and_leaves_leave_only_the_host() {
        let relay = new_relay();
        let h = host(&relay);
        for n in 1..=1000 {
            let g = guest(&relay, &h, n);
            relay.text(&g, r#"{"t":"leave"}"#);
            assert_eq!(drain(&relay, &h), vec![Message::text(wire::left(n))]);
        }
        assert_eq!(places(&relay), vec![(0, false)]);
        assert!(h.outbox.lock().allowances.is_empty());
    }

    #[tokio::test]
    async fn gone_places_go_when_the_hosts_queue_is_thrown_away() {
        let relay = new_relay();
        let h = host(&relay);
        let gs: Vec<_> = (1..=3).map(|n| guest(&relay, &h, n)).collect();
        for (n, g) in gs.iter().enumerate() {
            relay.binary(g, vec![1, 0, 0, 0, 0, n as u8]);
            relay.text(g, r#"{"t":"leave"}"#);
        }
        assert_eq!(
            places(&relay),
            vec![(0, false), (1, true), (2, true), (3, true)]
        );

        // The host's connection is lost: its queue goes, and the gone places with it.
        relay.lost(&h);
        assert_eq!(places(&relay), vec![(0, false)]);

        // The host resumes: only `resumed` waits for it, and nothing comes back.
        let back = new_conn(&relay);
        relay.text(&back, &place_msg("resume", 0));
        assert_eq!(
            drain(&relay, &back),
            vec![Message::text(wire::resumed(0, &Limits::default()))]
        );
        assert_eq!(places(&relay), vec![(0, false)]);

        // A guest leaving while the host is away is removed at once.
        let g = guest(&relay, &back, 4);
        relay.lost(&back);
        relay.text(&g, r#"{"t":"leave"}"#);
        assert_eq!(places(&relay), vec![(0, false)]);

        // A replaced host connection throws its queue away too.
        let h2 = new_conn(&relay);
        relay.text(&h2, &place_msg("resume", 0));
        drain(&relay, &h2);
        let g = guest(&relay, &h2, 5);
        relay.text(&g, r#"{"t":"leave"}"#);
        assert_eq!(places(&relay), vec![(0, false), (5, true)]);
        let h3 = new_conn(&relay);
        relay.text(&h3, &place_msg("resume", 0));
        assert_eq!(places(&relay), vec![(0, false)]);
        assert!(h2.outbox.lock().queue.is_empty());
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
