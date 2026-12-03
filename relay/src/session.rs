//! Sessions in memory: who holds which place, where each frame goes, and each connection's
//! bounded outgoing queue. The shared state is behind one lock that is never held across an `.await`.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite};
use tokio::sync::Notify;
use tokio_tungstenite::accept_hdr_async_with_config;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

use crate::limits::{self, Addr, Bucket, Usage, frame_cost};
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
/// tungstenite's write buffer: it writes to the socket once this much is buffered.
const WRITE_BUFFER: usize = 128 * 1024;
/// The most a WebSocket frame header from the relay adds to a message: 2 bytes, plus 8 for the
/// longest length; frames from the relay are not masked.
const FRAME_HEADER: usize = 10;
/// Room over one largest message for the pongs tungstenite answers WebSocket pings with.
const WRITE_MARGIN: usize = 4096;

/// The most tungstenite may buffer to write to one connection. Its own rule is that this must be
/// more than its write buffer, and at least the write buffer plus one message: so the write
/// buffer, one frame of the largest allowed message, and a small margin. Past it, tungstenite
/// keeps one pending pong in a single slot instead of buffering more.
pub(crate) fn max_write_buffer(max_message_bytes: usize) -> usize {
    WRITE_BUFFER + max_message_bytes + FRAME_HEADER + WRITE_MARGIN
}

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
    /// For a `left` sent to the host: the gone place it is about.
    departure: Option<Seat>,
    /// A `pong`: at most one waits at a time.
    pong: bool,
}

/// What taking a frame off a queue settles for a gone place.
enum Released {
    /// The host's `left` for that place has left the queue.
    Left(Seat),
    /// That guest's last frame waiting for the host has left the queue.
    Allowance(u32),
}

struct OutState {
    queue: VecDeque<Queued>,
    budget: QueueBudget,
    /// What each guest has waiting in this queue, when it is the host's.
    allowances: HashMap<u32, Allowance>,
    /// A `pong` is waiting in this queue.
    pong_waiting: bool,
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

    /// Releases a frame taken off the queue. Returns the guest whose allowance it emptied.
    fn release(&mut self, q: &Queued) -> Option<u32> {
        if q.pong {
            self.pong_waiting = false;
        }
        match q.from {
            Some(from) => {
                let allowance = self.allowances.get_mut(&from)?;
                allowance.release(q.len);
                if allowance.frames > 0 {
                    return None;
                }
                self.allowances.remove(&from);
                Some(from)
            }
            None => {
                self.budget.release(q.len);
                None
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
    /// A frame to write, with what its leaving the queue settles for a gone place.
    Send(Message, Option<Released>),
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
                pong_waiting: false,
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
                pong: false,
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
                pong: false,
            });
            self.ready.notify_one();
        }
        admit
    }

    /// Queues a `pong`, unless one is already waiting: then nothing is queued.
    fn push_pong(&self) -> Admit {
        let mut s = self.lock();
        if s.flow != Flow::Open || s.pong_waiting {
            return Admit::Dropped;
        }
        let text = wire::pong();
        let len = text.len();
        let admit = s.admit(len, Kind::Control, None);
        if admit == Admit::Queued {
            s.pong_waiting = true;
            s.queue.push_back(Queued {
                message: Message::text(text),
                len,
                from: None,
                departure: None,
                pong: true,
            });
            self.ready.notify_one();
        }
        admit
    }

    /// Whether frames of the guest `from` wait in this queue.
    fn holds(&self, from: u32) -> bool {
        self.lock().allowances.contains_key(&from)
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
        s.pong_waiting = false;
        self.killed.notify_one();
        departures
    }

    fn next(&self) -> Next {
        let mut s = self.lock();
        if let Some(q) = s.queue.pop_front() {
            let emptied = s.release(&q);
            let released = match (q.departure, emptied) {
                (Some(seat), _) => Some(Released::Left(seat)),
                (None, Some(guest)) => Some(Released::Allowance(guest)),
                (None, None) => None,
            };
            return Next::Send(q.message, released);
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
    /// The address it counts toward.
    addr: Addr,
    /// It was accepted while its address already held its connections: its first message is
    /// refused with `address-limit`.
    over: bool,
    outbox: Outbox,
    /// Changed only while the relay's state lock is held.
    seat: Mutex<Option<Seat>>,
}

impl Conn {
    fn new(id: u64, addr: Addr, over: bool) -> Self {
        Conn {
            id,
            addr,
            over,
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
    /// The address of the connection that last held it, which it counts toward while away.
    addr: Addr,
    /// Counts the times it went away, so a resume window that has been overtaken does nothing.
    away: u64,
    /// The guest has left for good, but its `left` or its data still waits in the host's queue.
    /// The place stays taken, with no connection, and its token matches nothing.
    gone: bool,
    /// The host's `left` for this gone place is still waiting in the host's queue.
    left_waiting: bool,
}

struct Session {
    /// The address of the connection that opened it, which it counts toward while it exists.
    addr: Addr,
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
    /// Remove a gone place whose `left` was in a host queue that was thrown away.
    Forget(Seat),
    /// Remove every gone place of a session: the host's queue was thrown away.
    Sweep(SessionId),
    /// A frame for this gone place left the host's queue: its `left` when the flag is set, else
    /// that guest's last data. Remove the place once neither waits.
    Release(Seat, bool),
}

pub(crate) struct Relay {
    state: Mutex<State>,
    limits: Limits,
    tuning: Tuning,
    next_conn: AtomicU64,
}

type Sessions = HashMap<SessionId, Session>;

struct State {
    sessions: Sessions,
    /// What each address holds, for the caps.
    usage: Usage,
}

impl Relay {
    pub(crate) fn new(limits: Limits, tuning: Tuning) -> Self {
        Relay {
            state: Mutex::new(State {
                sessions: HashMap::new(),
                usage: Usage::new(tuning.join_window),
            }),
            limits,
            tuning,
            next_conn: AtomicU64::new(0),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A connection from `addr` finished its upgrade. Returns whether its address already held
    /// its connections.
    fn accepted(&self, addr: Addr) -> bool {
        let mut state = self.lock();
        let over = state.usage.connections(addr) >= self.limits.connections_per_address;
        state.usage.connected(addr);
        over
    }

    /// Forgets the addresses that hold nothing now that their joins have left the window.
    pub(crate) fn sweep(&self) {
        self.lock().usage.sweep(Instant::now());
    }

    /// A text frame from `conn`. `too_fast` says it was over the connection's rate: it is refused
    /// with `too-fast` unless an earlier refusal in the order applies, or it is not valid.
    fn text(self: &Arc<Self>, conn: &Arc<Conn>, text: &str, too_fast: bool) {
        // Parsed before the lock is taken, so one large frame holds up no other connection.
        let parsed = wire::parse(text);
        let mut state = self.lock();
        if !conn.outbox.is_open() {
            return;
        }
        let mut frees = Vec::new();
        let seat = conn.seat().clone();
        match (parsed, seat) {
            (Parsed::Version, _) => close(conn, Closing::Refuse("version"), &mut frees),
            (Parsed::Invalid, _) => close(conn, Closing::Silent, &mut frees),
            (Parsed::Message(ClientMessage::Ping), seat) => {
                let is_host = seat.as_ref().is_some_and(|seat| seat.number == 0);
                if let Some(code) = last_refusal(conn, too_fast) {
                    close(conn, Closing::Refuse(code), &mut frees);
                } else if conn.outbox.push_pong() == Admit::Full && !is_host {
                    close(conn, Closing::Kill, &mut frees);
                }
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
            (
                Parsed::Message(ClientMessage::Open {
                    session,
                    token,
                    access_key,
                }),
                None,
            ) => {
                let sent = access_key.as_deref();
                self.open(&mut state, conn, session, token, sent, too_fast, &mut frees);
            }
            (Parsed::Message(ClientMessage::Join { session, token }), None) => {
                self.join(&mut state, conn, session, token, too_fast, &mut frees);
            }
            (Parsed::Message(ClientMessage::Resume { session, token }), None) => {
                self.resume(&mut state, conn, session, token, too_fast, &mut frees);
            }
            (Parsed::Message(ClientMessage::Drop { .. }), Some(seat))
                if too_fast && seat.number == 0 =>
            {
                close(conn, Closing::Refuse("too-fast"), &mut frees);
            }
            (Parsed::Message(ClientMessage::Drop { participant }), Some(seat)) => {
                drop_guest(&mut state.sessions, conn, &seat, participant, &mut frees);
            }
            (Parsed::Message(ClientMessage::Leave), Some(_)) => {
                let how = if too_fast {
                    Closing::Refuse("too-fast")
                } else {
                    Closing::Silent
                };
                close(conn, how, &mut frees);
            }
        }
        free_all(&mut state, frees);
    }

    /// `open`. The refusals, in their order: `access-key`, `address-limit`, then `too-fast`.
    #[allow(clippy::too_many_arguments)]
    fn open(
        &self,
        state: &mut State,
        conn: &Arc<Conn>,
        id: SessionId,
        token: Token,
        access_key: Option<&str>,
        too_fast: bool,
        frees: &mut Vec<Free>,
    ) {
        // A key sent to a relay with none is ignored; a missing or empty one is a wrong one.
        if let Some(key) = &self.limits.access_key
            && !limits::key_matches(key, access_key.unwrap_or(""))
        {
            close(conn, Closing::Refuse("access-key"), frees);
            return;
        }
        if conn.over || state.usage.sessions(conn.addr) >= self.limits.sessions_per_address {
            close(conn, Closing::Refuse("address-limit"), frees);
            return;
        }
        if state.sessions.contains_key(&id) {
            close(conn, Closing::Silent, frees);
            return;
        }
        if too_fast {
            close(conn, Closing::Refuse("too-fast"), frees);
            return;
        }
        let host = Place {
            token,
            conn: Some(conn.clone()),
            addr: conn.addr,
            away: 0,
            gone: false,
            left_waiting: false,
        };
        state.sessions.insert(
            id.clone(),
            Session {
                addr: conn.addr,
                places: BTreeMap::from([(0, host)]),
                next_guest: Some(self.tuning.first_guest_number),
                ever: 1,
            },
        );
        state.usage.opened(conn.addr);
        *conn.seat() = Some(Seat {
            session: id,
            number: 0,
        });
        log_session(SessionEvent::Opened, unix_seconds(), 1);
        deliver(conn, wire::opened(&self.limits), frees);
    }

    /// `join`. The refusals, in their order: `no-session`, `address-limit`, `session-full`, then
    /// `too-fast`.
    fn join(
        &self,
        state: &mut State,
        conn: &Arc<Conn>,
        id: SessionId,
        token: Token,
        too_fast: bool,
        frees: &mut Vec<Free>,
    ) {
        let State { sessions, usage } = state;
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
        let now = Instant::now();
        if conn.over || !usage.may_join(conn.addr, now, self.tuning.joins_per_address) {
            close(conn, Closing::Refuse("address-limit"), frees);
            return;
        }
        // Every place counts: the host's, those away and those gone but still held.
        let most = usize::try_from(self.limits.participants_per_session).unwrap_or(usize::MAX);
        let number = session.next_guest.filter(|_| session.places.len() < most);
        let Some(number) = number else {
            close(conn, Closing::Refuse("session-full"), frees);
            return;
        };
        if too_fast {
            close(conn, Closing::Refuse("too-fast"), frees);
            return;
        }
        usage.joined(conn.addr, now);
        session.next_guest = number.checked_add(1);
        session.ever += 1;
        session.places.insert(
            number,
            Place {
                token,
                conn: Some(conn.clone()),
                addr: conn.addr,
                away: 0,
                gone: false,
                left_waiting: false,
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

    /// `resume`. The refusals, in their order: `no-session`, `address-limit`, then `too-fast`.
    fn resume(
        &self,
        state: &mut State,
        conn: &Arc<Conn>,
        id: SessionId,
        token: Token,
        too_fast: bool,
        frees: &mut Vec<Free>,
    ) {
        let State { sessions, usage } = state;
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
        // A place away from this same address already counts toward it: resuming moves that count
        // to this connection, so the address holds no more than before.
        let moves = place.conn.is_none() && place.addr == conn.addr;
        if conn.over && !moves {
            close(conn, Closing::Refuse("address-limit"), frees);
            return;
        }
        if too_fast {
            close(conn, Closing::Refuse("too-fast"), frees);
            return;
        }
        let mut forget = Vec::new();
        match place.conn.take() {
            Some(old) => {
                // Replaced: closed with no frame, and its place is not freed.
                *old.seat() = None;
                forget = old.outbox.kill();
                if number == 0 {
                    frees.push(Free::Sweep(id.clone()));
                }
            }
            None => usage.back(place.addr, Instant::now()),
        }
        place.conn = Some(conn.clone());
        place.addr = conn.addr;
        place.away += 1;
        *conn.seat() = Some(Seat {
            session: id,
            number,
        });
        frees.extend(forget.into_iter().map(Free::Forget));
        deliver(conn, wire::resumed(number, &self.limits), frees);
    }

    /// A binary frame from `conn`. `too_fast` says it was over the connection's rate.
    fn binary(self: &Arc<Self>, conn: &Arc<Conn>, frame: Vec<u8>, too_fast: bool) {
        let mut state = self.lock();
        if !conn.outbox.is_open() {
            return;
        }
        let mut frees = Vec::new();
        let seat = conn.seat().clone();
        match (wire::data_header(&frame), seat) {
            (Some(_), Some(_)) if too_fast => {
                close(conn, Closing::Refuse("too-fast"), &mut frees);
            }
            (Some((kind, named)), Some(seat)) => {
                route(&state.sessions, conn, &seat, kind, named, frame, &mut frees);
            }
            _ => close(conn, Closing::Silent, &mut frees),
        }
        free_all(&mut state, frees);
    }

    /// A WebSocket Ping or Pong frame over the connection's rate.
    fn too_fast(self: &Arc<Self>, conn: &Arc<Conn>) {
        let mut state = self.lock();
        let mut frees = Vec::new();
        let code = last_refusal(conn, true).expect("too fast");
        close(conn, Closing::Refuse(code), &mut frees);
        free_all(&mut state, frees);
    }

    /// A message over `max_message_bytes`, refused by the socket before it was read: the sender
    /// gets `too-large`, or `address-limit` for a connection with no place over its address's
    /// connections, is closed, and loses its place at once.
    fn too_large(self: &Arc<Self>, conn: &Arc<Conn>) {
        let mut state = self.lock();
        let mut frees = Vec::new();
        let code = last_refusal(conn, false).unwrap_or("too-large");
        close(conn, Closing::Refuse(code), &mut frees);
        free_all(&mut state, frees);
    }

    /// Its wait ran out: a connection with a place was silent for `idle_seconds` and is sent
    /// `ended` `idle`, and its place is gone at once; one with no place was given none in time
    /// and is closed with no frame.
    fn waited_out(self: &Arc<Self>, conn: &Arc<Conn>) {
        let mut state = self.lock();
        let mut frees = Vec::new();
        let how = if conn.seat().is_some() {
            Closing::Ended("idle")
        } else {
            Closing::Silent
        };
        close(conn, how, &mut frees);
        free_all(&mut state, frees);
    }

    /// The connection ended by itself: a Close from the client, the end of the stream or a read
    /// error. Its place is kept for the resume window, and counts toward its address meanwhile.
    fn lost(self: &Arc<Self>, conn: &Arc<Conn>) {
        let mut state = self.lock();
        if !conn.outbox.is_open() {
            return;
        }
        let mut forget: Vec<Free> = conn.outbox.kill().into_iter().map(Free::Forget).collect();
        let Some(seat) = conn.seat().take() else {
            free_all(&mut state, forget);
            return;
        };
        if seat.number == 0 {
            // The host's queue is gone: so is every gone place waiting on it.
            forget.push(Free::Sweep(seat.session.clone()));
        }
        free_all(&mut state, forget);
        let State { sessions, usage } = &mut *state;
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
        usage.away(place.addr);
        let away = place.away;
        let relay = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(relay.tuning.resume_window).await;
            relay.expire(seat, away);
        });
    }

    /// The next frame to write to `conn`. When it is the host's `left` for a gone place, or the
    /// last frame of that guest's data, the place is removed once neither waits any longer.
    fn take_next(&self, conn: &Conn) -> Next {
        let next = conn.outbox.next();
        if let Next::Send(_, Some(released)) = &next {
            let mut state = self.lock();
            let free = match released {
                Released::Left(seat) => Some(Free::Release(seat.clone(), true)),
                Released::Allowance(guest) => conn.seat().as_ref().map(|host| {
                    let seat = Seat {
                        session: host.session.clone(),
                        number: *guest,
                    };
                    Free::Release(seat, false)
                }),
            };
            free_all(&mut state, free.into_iter().collect());
        }
        next
    }

    /// The connection's task has ended: whatever is still queued is thrown away, and so are the
    /// gone places waiting on it. It no longer counts toward its address.
    fn finished(&self, conn: &Conn) {
        let mut state = self.lock();
        let forget = conn.outbox.kill().into_iter().map(Free::Forget).collect();
        free_all(&mut state, forget);
        state.usage.disconnected(conn.addr, Instant::now());
    }

    /// The resume window has passed: the place is gone unless it was resumed meanwhile.
    fn expire(&self, seat: Seat, away: u64) {
        let mut state = self.lock();
        let still_away = state
            .sessions
            .get(&seat.session)
            .and_then(|s| s.places.get(&seat.number))
            .is_some_and(|p| p.conn.is_none() && !p.gone && p.away == away);
        if still_away {
            free_all(&mut state, vec![free_of(seat)]);
        }
    }
}

/// The refusal a frame gets when nothing earlier in the order applies: `address-limit` for a
/// connection with no place that was accepted over its address's connections, then `too-fast`.
fn last_refusal(conn: &Conn, too_fast: bool) -> Option<&'static str> {
    if conn.over && conn.seat().is_none() {
        Some("address-limit")
    } else if too_fast {
        Some("too-fast")
    } else {
        None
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
    match place.conn.clone() {
        Some(guest) => close(&guest, Closing::Ended("dropped"), frees),
        None => frees.push(Free::Guest(seat.session.clone(), participant)),
    }
}

/// Frees places until nothing more follows. A guest's place is gone and the host is told: while
/// the host is connected, the place stays taken until its `left` leaves the host's queue. A
/// host's place is gone and the session ends for every guest. A place that was away, and a
/// session that ends, stop counting toward their address.
fn free_all(state: &mut State, mut frees: Vec<Free>) {
    let State { sessions, usage } = state;
    let now = Instant::now();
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
                if place.conn.is_none() {
                    usage.back(place.addr, now);
                }
                let seat = Seat {
                    session: id,
                    number,
                };
                let Some(host) = host else {
                    session.places.remove(&number);
                    continue;
                };
                // The place is held while its `left` or any of its data waits for the host.
                let left_waiting =
                    host.outbox.push_departure(wire::left(number), seat) == Admit::Queued;
                if left_waiting || host.outbox.holds(number) {
                    place.conn = None;
                    place.gone = true;
                    place.left_waiting = left_waiting;
                } else {
                    session.places.remove(&number);
                }
            }
            Free::Release(seat, left_sent) => {
                let Some(session) = sessions.get_mut(&seat.session) else {
                    continue;
                };
                let host = session.places.get(&0).and_then(|p| p.conn.clone());
                let Some(place) = session.places.get_mut(&seat.number).filter(|p| p.gone) else {
                    continue;
                };
                if left_sent {
                    place.left_waiting = false;
                }
                let data_waiting = host.is_some_and(|host| host.outbox.holds(seat.number));
                if !place.left_waiting && !data_waiting {
                    session.places.remove(&seat.number);
                }
            }
            Free::Sweep(id) => {
                if let Some(session) = sessions.get_mut(&id) {
                    session.places.retain(|_, p| !p.gone);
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
                usage.ended(session.addr, now);
                for (number, place) in session.places {
                    let Some(conn) = place.conn else {
                        if !place.gone {
                            usage.back(place.addr, now);
                        }
                        continue;
                    };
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

/// How a connection's reading ended.
enum Reading {
    /// The client closed it, the stream ended or a read failed.
    Lost,
    /// A message over the size limit was refused before it was read, so nothing more can be read.
    Refused,
}

/// Serves one connection from `peer` until it ends. Generic over the stream, so a TLS stream fits
/// as well.
pub(crate) async fn connection<S>(relay: Arc<Relay>, stream: S, peer: IpAddr)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let max = usize::try_from(relay.limits.max_message_bytes).unwrap_or(usize::MAX);
    let config = WebSocketConfig::default()
        .max_message_size(Some(max))
        .max_frame_size(Some(max))
        .write_buffer_size(WRITE_BUFFER)
        .max_write_buffer_size(max_write_buffer(max));
    let trust_forwarded = relay.limits.trust_forwarded;
    let mut forwarded = None;
    let read_headers = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        if trust_forwarded {
            let headers = request.headers().get_all("x-forwarded-for");
            forwarded = limits::forwarded_address(headers.iter().map(|v| v.as_bytes()));
        }
        Ok(response)
    };
    let handshake = accept_hdr_async_with_config(stream, read_headers, Some(config));
    let Ok(Ok(ws)) = tokio::time::timeout(HANDSHAKE_WAIT, handshake).await else {
        return;
    };
    let addr = limits::counted_as(forwarded.unwrap_or(peer));
    let over = relay.accepted(addr);
    let accepted = tokio::time::Instant::now();
    let conn = Arc::new(Conn::new(
        relay.next_conn.fetch_add(1, Ordering::Relaxed),
        addr,
        over,
    ));
    let (mut sink, mut source) = ws.split();
    let mut bucket = Bucket::full(relay.limits.bytes_per_second, accepted.into_std());
    let idle = Duration::from_secs(relay.limits.idle_seconds);

    let reading = async {
        let mut last = accepted;
        loop {
            // A connection with a place may be silent for `idle_seconds`; one with no place has
            // `first_message_wait` from its acceptance to be given one, whatever it sends meanwhile.
            let wait = if !conn.outbox.is_open() {
                None
            } else if conn.seat().is_some() {
                last.checked_add(idle)
            } else {
                accepted.checked_add(relay.tuning.first_message_wait)
            };
            let item = match wait {
                Some(deadline) => match tokio::time::timeout_at(deadline, source.next()).await {
                    Ok(item) => item,
                    Err(_) => {
                        relay.waited_out(&conn);
                        continue;
                    }
                },
                None => source.next().await,
            };
            last = tokio::time::Instant::now();
            let now = last.into_std();
            match item {
                Some(Ok(Message::Text(text))) => {
                    let too_fast = !bucket.take(frame_cost(text.len()), now);
                    relay.text(&conn, text.as_str(), too_fast);
                }
                Some(Ok(Message::Binary(bytes))) => {
                    let too_fast = !bucket.take(frame_cost(bytes.len()), now);
                    relay.binary(&conn, bytes.to_vec(), too_fast);
                }
                Some(Ok(Message::Ping(payload) | Message::Pong(payload))) => {
                    if !bucket.take(frame_cost(payload.len()), now) {
                        relay.too_fast(&conn);
                    }
                }
                Some(Err(WsError::Capacity(_))) => {
                    relay.too_large(&conn);
                    return Reading::Refused;
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => return Reading::Lost,
                Some(Ok(Message::Frame(_))) => {}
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

    let refused = {
        tokio::pin!(reading, writing, deadline);
        tokio::select! {
            read = &mut reading => match read {
                Reading::Lost => {
                    relay.lost(&conn);
                    false
                }
                Reading::Refused => {
                    // Its refusal and the close are written before anything is dropped.
                    let _ = tokio::time::timeout(CLOSE_WAIT, &mut writing).await;
                    true
                }
            },
            written = &mut writing => {
                if written.is_err() {
                    relay.lost(&conn);
                } else {
                    // The relay closed it: wait for the client's answer, reading nothing.
                    tokio::select! {
                        _ = &mut reading => {}
                        () = &mut deadline => {}
                    }
                }
                false
            }
            () = &mut deadline => false,
            () = conn.outbox.killed.notified() => false,
        }
    };
    if refused && let Ok(mut ws) = sink.reunite(source) {
        // The rest of the message over the limit is read and thrown away until the client closes,
        // so the refusal it was sent is not lost to a reset.
        let mut scrap = [0u8; 4096];
        let discard =
            async { while matches!(ws.get_mut().read(&mut scrap).await, Ok(n) if n > 0) {} };
        let _ = tokio::time::timeout(CLOSE_WAIT, discard).await;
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
        // These tests are about the queues: joins and places go far past the caps, from one address.
        let limits = Limits {
            participants_per_session: u32::MAX,
            ..Limits::default()
        };
        let tuning = Tuning {
            joins_per_address: u32::MAX,
            ..Tuning::default()
        };
        Arc::new(Relay::new(limits, tuning))
    }

    const HERE: Addr = Addr::V4(std::net::Ipv4Addr::LOCALHOST);

    fn new_conn(relay: &Relay) -> Arc<Conn> {
        Arc::new(Conn::new(
            relay.next_conn.fetch_add(1, Ordering::Relaxed),
            HERE,
            false,
        ))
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
        let sessions = &relay.lock().sessions;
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
        relay.text(&h, &place_msg("open", 0), false);
        drain(relay, &h);
        h
    }

    fn guest(relay: &Arc<Relay>, h: &Conn, n: u32) -> Arc<Conn> {
        let g = new_conn(relay);
        relay.text(&g, &place_msg("join", n), false);
        drain(relay, h);
        g
    }

    #[tokio::test]
    async fn a_guests_place_is_held_until_the_host_has_been_sent_its_left() {
        let relay = new_relay();
        let h = host(&relay);
        let g = guest(&relay, &h, 1);
        for i in 0..GUEST_FRAMES {
            relay.binary(&g, vec![1, 0, 0, 0, 0, i as u8], false);
        }
        relay.text(&g, r#"{"t":"leave"}"#, false);

        // The host has read nothing: the place is held, gone, and the allowance still counted.
        assert_eq!(places(&relay), vec![(0, false), (1, true)]);
        assert_eq!(allowance(&h, 1).map(|a| a.frames), Some(GUEST_FRAMES));
        // A gone place matches no token.
        let again = new_conn(&relay);
        relay.text(&again, &place_msg("resume", 1), false);
        assert_eq!(
            drain(&relay, &again),
            vec![Message::text(wire::refused("no-session"))]
        );

        // Writing the guest's data empties its allowance; the place goes with `left`.
        for _ in 0..GUEST_FRAMES {
            assert!(matches!(
                relay.take_next(&h),
                Next::Send(Message::Binary(_), _)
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
            relay.text(&g, r#"{"t":"leave"}"#, false);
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
            relay.binary(g, vec![1, 0, 0, 0, 0, n as u8], false);
            relay.text(g, r#"{"t":"leave"}"#, false);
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
        relay.text(&back, &place_msg("resume", 0), false);
        assert_eq!(
            drain(&relay, &back),
            vec![Message::text(wire::resumed(0, &Limits::default()))]
        );
        assert_eq!(places(&relay), vec![(0, false)]);

        // A guest leaving while the host is away is removed at once.
        let g = guest(&relay, &back, 4);
        relay.lost(&back);
        relay.text(&g, r#"{"t":"leave"}"#, false);
        assert_eq!(places(&relay), vec![(0, false)]);

        // A replaced host connection throws its queue away too.
        let h2 = new_conn(&relay);
        relay.text(&h2, &place_msg("resume", 0), false);
        drain(&relay, &h2);
        let g = guest(&relay, &h2, 5);
        relay.text(&g, r#"{"t":"leave"}"#, false);
        assert_eq!(places(&relay), vec![(0, false), (5, true)]);
        let h3 = new_conn(&relay);
        relay.text(&h3, &place_msg("resume", 0), false);
        assert_eq!(places(&relay), vec![(0, false)]);
        assert!(h2.outbox.lock().queue.is_empty());
    }

    #[test]
    fn the_write_buffer_holds_one_largest_message_over_its_threshold() {
        let largest = usize::try_from(Limits::default().max_message_bytes).unwrap();
        let bound = max_write_buffer(largest);
        assert_eq!(bound, 128 * 1024 + 65_536 + 10 + 4096);
        assert!(bound > WRITE_BUFFER + largest + FRAME_HEADER);
        // The largest message `serve_with` allows still fits.
        assert!(max_write_buffer(GUEST_BYTES) > WRITE_BUFFER + GUEST_BYTES + FRAME_HEADER);
    }

    #[tokio::test]
    async fn one_pong_waits_at_a_time() {
        let relay = new_relay();
        let h = host(&relay);
        for _ in 0..256 {
            relay.text(&h, r#"{"t":"ping"}"#, false);
        }
        assert_eq!(h.outbox.lock().queue.len(), 1);
        assert_eq!(drain(&relay, &h), vec![Message::text(wire::pong())]);
        relay.text(&h, r#"{"t":"ping"}"#, false);
        assert_eq!(drain(&relay, &h), vec![Message::text(wire::pong())]);
    }

    #[tokio::test]
    async fn a_host_that_pings_without_reading_cannot_free_places_whose_data_waits() {
        let relay = new_relay();
        let h = host(&relay);
        for _ in 0..256 {
            relay.text(&h, r#"{"t":"ping"}"#, false);
        }
        let queued_bytes =
            |h: &Conn| -> usize { h.outbox.lock().allowances.values().map(|a| a.bytes).sum() };
        let frame = vec![1u8; 65_536];
        for round in 1..=50u32 {
            let g = new_conn(&relay);
            relay.text(&g, &place_msg("join", round), false);
            for _ in 0..GUEST_BYTES / frame.len() {
                relay.binary(&g, frame.clone(), false);
            }
            relay.text(&g, r#"{"t":"leave"}"#, false);
            let held = places(&relay).iter().filter(|(n, _)| *n != 0).count();
            assert_eq!(held, round as usize, "round {round}");
            assert!(queued_bytes(&h) <= held * GUEST_BYTES, "round {round}");
        }
        assert_eq!(queued_bytes(&h), 50 * GUEST_BYTES);
        drain(&relay, &h);
        assert_eq!(places(&relay), vec![(0, false)]);
    }

    #[tokio::test]
    async fn a_place_whose_left_could_not_be_queued_is_held_until_its_data_is_written() {
        let relay = new_relay();
        let h = host(&relay);
        // 128 joins and leaves with no data fill the host's 256 control frames.
        for n in 1..=128 {
            let g = new_conn(&relay);
            relay.text(&g, &place_msg("join", n), false);
            relay.text(&g, r#"{"t":"leave"}"#, false);
        }
        assert_eq!(h.outbox.lock().budget.frames, QUEUE_FRAMES);
        // Guest 129's `arrived` and `left` are dropped, but its data is queued.
        let g = new_conn(&relay);
        relay.text(&g, &place_msg("join", 129), false);
        for i in 0..GUEST_FRAMES {
            relay.binary(&g, vec![1, 0, 0, 0, 0, i as u8], false);
        }
        relay.text(&g, r#"{"t":"leave"}"#, false);
        assert!(places(&relay).contains(&(129, true)));
        {
            let state = relay.lock();
            let session = state.sessions.values().next().unwrap();
            assert!(!session.places[&129].left_waiting);
        }
        // The host writes the 256 control frames: the 128 places whose `left` was written go.
        for _ in 0..QUEUE_FRAMES {
            assert!(matches!(
                relay.take_next(&h),
                Next::Send(Message::Text(_), _)
            ));
        }
        assert_eq!(places(&relay), vec![(0, false), (129, true)]);
        // Guest 129's place goes with its last data frame.
        for _ in 0..GUEST_FRAMES - 1 {
            relay.take_next(&h);
        }
        assert_eq!(places(&relay), vec![(0, false), (129, true)]);
        relay.take_next(&h);
        assert_eq!(places(&relay), vec![(0, false)]);
    }

    #[tokio::test]
    async fn the_address_table_forgets_every_address_that_has_gone() {
        let relay = new_relay();
        let from = |addr: Addr| {
            let over = relay.accepted(addr);
            Arc::new(Conn::new(
                relay.next_conn.fetch_add(1, Ordering::Relaxed),
                addr,
                over,
            ))
        };
        // A host that never reads, and a thousand guests from a thousand addresses that join,
        // send, leave and finish.
        let h = from(HERE);
        relay.text(&h, &place_msg("open", 0), false);
        for n in 1..=1000u32 {
            let g = from(Addr::V6(u64::from(n)));
            relay.text(&g, &place_msg("join", n), false);
            relay.binary(&g, vec![1, 0, 0, 0, 0, 7], false);
            relay.text(&g, r#"{"t":"leave"}"#, false);
            relay.finished(&g);
        }
        // Each guest's join still counts inside the window; nothing else of theirs is held.
        assert_eq!(relay.lock().usage.len(), 1001);
        assert_eq!(relay.lock().usage.connections(Addr::V6(1)), 0);
        let later = Instant::now() + Tuning::default().join_window;
        relay.lock().usage.sweep(later);
        assert_eq!(relay.lock().usage.len(), 1);
        assert_eq!(relay.lock().usage.sessions(HERE), 1);

        // The host leaves and its connection finishes: nothing is left.
        relay.text(&h, r#"{"t":"leave"}"#, false);
        relay.finished(&h);
        assert_eq!(relay.lock().usage.len(), 0);
        assert!(relay.lock().sessions.is_empty());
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
