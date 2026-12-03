//! The relay's limits: its settings, the address each connection counts toward, what each address
//! holds, each connection's rate, and the access key's comparison.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::net::{IpAddr, Ipv4Addr};
use std::time::{Duration, Instant};

/// The relay's settings, from the `LOBBY_RELAY_*` variables with the defaults of decision record
/// 0027. `max_message_bytes` and `bytes_per_second` are told to each Lobby in `opened`, `joined`
/// and `resumed`. A message over `max_message_bytes` is refused by the socket. It may be no more
/// than 1,048,576, so one allowed message always fits a guest's allowance in the host's queue and a
/// guest's own queue. It has no `Debug`, so the access key is never printed.
#[derive(Clone)]
pub struct Limits {
    /// Sessions one address may hold open at once.
    pub sessions_per_address: u32,
    /// Connections one address may hold at once, counting its places that are away.
    pub connections_per_address: u32,
    /// Places one session may hold, the host's and those away or gone but held included.
    pub participants_per_session: u32,
    pub max_message_bytes: u64,
    pub bytes_per_second: u64,
    /// A connection that holds a place and sends no frame for this long is closed.
    pub idle_seconds: u64,
    /// When set, `open` must carry it. Never logged, put in an error or sent.
    pub access_key: Option<String>,
    /// Count a connection toward the last entry of its `X-Forwarded-For` header.
    pub trust_forwarded: bool,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            sessions_per_address: 5,
            connections_per_address: 20,
            participants_per_session: 16,
            max_message_bytes: 65536,
            bytes_per_second: 1048576,
            idle_seconds: 60,
            access_key: None,
            trust_forwarded: false,
        }
    }
}

/// The smallest `max_message_bytes` the settings accept.
const LEAST_MESSAGE_BYTES: u64 = 1024;
/// The largest `max_message_bytes`: a guest's allowance in the host's queue.
const MOST_MESSAGE_BYTES: u64 = 1_048_576;

impl Limits {
    /// Reads the settings through `var`, which gives a variable's value or `None` when it is
    /// unset. Unset takes the default. The error names the variable and never holds a value.
    pub fn from_vars(var: impl Fn(&str) -> Option<OsString>) -> Result<Limits, String> {
        let text = |name: &str| -> Result<Option<String>, String> {
            match var(name) {
                None => Ok(None),
                Some(value) => value
                    .into_string()
                    .map(Some)
                    .map_err(|_| format!("{name} is not valid Unicode")),
            }
        };
        let number = |name: &str, least: u64, most: u64| -> Result<Option<u64>, String> {
            let Some(value) = text(name)? else {
                return Ok(None);
            };
            let n = value
                .bytes()
                .all(|b| b.is_ascii_digit())
                .then(|| value.parse::<u64>().ok())
                .flatten()
                .filter(|n| (least..=most).contains(n));
            match n {
                Some(n) => Ok(Some(n)),
                None if most == u64::MAX => {
                    Err(format!("{name} must be a whole number of at least {least}"))
                }
                None => Err(format!(
                    "{name} must be a whole number of at least {least} and at most {most}"
                )),
            }
        };
        let count = |name: &str, default: u32| -> Result<u32, String> {
            Ok(number(name, 1, u64::from(u32::MAX))?.map_or(default, |n| n as u32))
        };
        let defaults = Limits::default();
        let access_key = match text("LOBBY_RELAY_ACCESS_KEY")? {
            None => None,
            Some(key) if key.is_empty() => {
                return Err(
                    "LOBBY_RELAY_ACCESS_KEY is set but empty: unset it for a relay with no key"
                        .to_string(),
                );
            }
            Some(key) => Some(key),
        };
        let trust_forwarded = match text("LOBBY_RELAY_TRUST_FORWARDED")?.as_deref() {
            None => false,
            Some("1") => true,
            Some(_) => return Err("LOBBY_RELAY_TRUST_FORWARDED must be 1 or unset".to_string()),
        };
        Ok(Limits {
            sessions_per_address: count(
                "LOBBY_RELAY_SESSIONS_PER_ADDRESS",
                defaults.sessions_per_address,
            )?,
            connections_per_address: count(
                "LOBBY_RELAY_CONNECTIONS_PER_ADDRESS",
                defaults.connections_per_address,
            )?,
            participants_per_session: count(
                "LOBBY_RELAY_PARTICIPANTS_PER_SESSION",
                defaults.participants_per_session,
            )?,
            max_message_bytes: number(
                "LOBBY_RELAY_MAX_MESSAGE_BYTES",
                LEAST_MESSAGE_BYTES,
                MOST_MESSAGE_BYTES,
            )?
            .unwrap_or(defaults.max_message_bytes),
            bytes_per_second: number("LOBBY_RELAY_BYTES_PER_SECOND", 1, u64::MAX)?
                .unwrap_or(defaults.bytes_per_second),
            idle_seconds: number("LOBBY_RELAY_IDLE_SECONDS", 1, u64::MAX)?
                .unwrap_or(defaults.idle_seconds),
            access_key,
            trust_forwarded,
        })
    }
}

/// Compares a key a client sent with the relay's in constant time: the difference is folded over
/// every byte of the relay's key and over the difference in length, with no early return, so the
/// time taken does not depend on where a wrong key differs.
pub(crate) fn key_matches(key: &str, sent: &str) -> bool {
    let (key, sent) = (key.as_bytes(), sent.as_bytes());
    let mut diff = key.len() ^ sent.len();
    for (i, k) in key.iter().enumerate() {
        diff |= usize::from(k ^ sent.get(i).copied().unwrap_or(0));
    }
    diff == 0
}

/// The address a connection counts toward: an IPv4 address, or the first 64 bits of an IPv6 one.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) enum Addr {
    V4(Ipv4Addr),
    V6(u64),
}

/// What `ip` counts as. An IPv4-mapped IPv6 address counts as its IPv4 address.
pub(crate) fn counted_as(ip: IpAddr) -> Addr {
    match ip {
        IpAddr::V4(v4) => Addr::V4(v4),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => Addr::V4(v4),
            None => Addr::V6((u128::from(v6) >> 64) as u64),
        },
    }
}

/// The address in the last entry of the last `X-Forwarded-For` header, trimmed, if it is an IP
/// address.
pub(crate) fn forwarded_address<'a>(headers: impl Iterator<Item = &'a [u8]>) -> Option<IpAddr> {
    let last = std::str::from_utf8(headers.last()?).ok()?;
    last.rsplit(',').next()?.trim().parse().ok()
}

/// What one address holds.
#[derive(Default)]
struct Held {
    connections: u32,
    /// Places that are away, counted toward the address of the connection that last held them.
    away: u32,
    sessions: u32,
    /// When each of its joins inside the window was answered, oldest first.
    joins: VecDeque<Instant>,
}

impl Held {
    fn forget_joins(&mut self, now: Instant, window: Duration) {
        while self
            .joins
            .front()
            .is_some_and(|t| now.saturating_duration_since(*t) >= window)
        {
            self.joins.pop_front();
        }
    }

    fn is_empty(&self) -> bool {
        self.connections == 0 && self.away == 0 && self.sessions == 0 && self.joins.is_empty()
    }
}

/// What each address holds, for the caps. An address is in the table only while it holds a
/// connection, a session, a place that is away or a join inside the window.
pub(crate) struct Usage {
    held: HashMap<Addr, Held>,
    /// How long a join counts toward its address.
    window: Duration,
}

impl Usage {
    pub(crate) fn new(window: Duration) -> Self {
        Usage {
            held: HashMap::new(),
            window,
        }
    }

    /// The address's connections, with its places that are away.
    pub(crate) fn connections(&self, addr: Addr) -> u32 {
        self.held
            .get(&addr)
            .map_or(0, |h| h.connections.saturating_add(h.away))
    }

    pub(crate) fn sessions(&self, addr: Addr) -> u32 {
        self.held.get(&addr).map_or(0, |h| h.sessions)
    }

    pub(crate) fn connected(&mut self, addr: Addr) {
        let held = self.held.entry(addr).or_default();
        held.connections = held.connections.saturating_add(1);
    }

    pub(crate) fn disconnected(&mut self, addr: Addr, now: Instant) {
        self.change(addr, now, |h| {
            h.connections = h.connections.saturating_sub(1)
        });
    }

    /// A place held from `addr` went away.
    pub(crate) fn away(&mut self, addr: Addr) {
        let held = self.held.entry(addr).or_default();
        held.away = held.away.saturating_add(1);
    }

    /// A place that was away is back, or gone.
    pub(crate) fn back(&mut self, addr: Addr, now: Instant) {
        self.change(addr, now, |h| h.away = h.away.saturating_sub(1));
    }

    pub(crate) fn opened(&mut self, addr: Addr) {
        let held = self.held.entry(addr).or_default();
        held.sessions = held.sessions.saturating_add(1);
    }

    pub(crate) fn ended(&mut self, addr: Addr, now: Instant) {
        self.change(addr, now, |h| h.sessions = h.sessions.saturating_sub(1));
    }

    /// Whether `addr` has had fewer than `most` joins answered inside the window.
    pub(crate) fn may_join(&mut self, addr: Addr, now: Instant, most: u32) -> bool {
        let Some(held) = self.held.get_mut(&addr) else {
            return most > 0;
        };
        held.forget_joins(now, self.window);
        held.joins.len() < usize::try_from(most).unwrap_or(usize::MAX)
    }

    /// A join from `addr` was answered `joined`.
    pub(crate) fn joined(&mut self, addr: Addr, now: Instant) {
        self.held.entry(addr).or_default().joins.push_back(now);
    }

    /// Removes every address that holds nothing once the joins outside the window are forgotten.
    pub(crate) fn sweep(&mut self, now: Instant) {
        let window = self.window;
        self.held.retain(|_, h| {
            h.forget_joins(now, window);
            !h.is_empty()
        });
    }

    fn change(&mut self, addr: Addr, now: Instant, f: impl FnOnce(&mut Held)) {
        let Some(held) = self.held.get_mut(&addr) else {
            return;
        };
        f(held);
        held.forget_joins(now, self.window);
        if held.is_empty() {
            self.held.remove(&addr);
        }
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.held.len()
    }
}

/// What a frame from a client takes from its bucket: its payload and the header it came with, 2
/// bytes, the extended length (2 bytes past 125, 8 past 65,535) and the 4-byte mask. So every
/// frame costs something, an empty Ping included.
pub(crate) fn frame_cost(payload: usize) -> usize {
    let length = match payload {
        0..=125 => 0,
        126..=65535 => 2,
        _ => 8,
    };
    payload.saturating_add(2 + length + 4)
}

/// Billionths of a byte, so a bucket refills by whole units every nanosecond.
const PER_BYTE: u128 = 1_000_000_000;

/// One connection's rate: a bucket that starts full, holds one second's allowance and refills
/// continuously at `bytes_per_second`.
pub(crate) struct Bucket {
    rate: u128,
    level: u128,
    at: Instant,
}

impl Bucket {
    pub(crate) fn full(bytes_per_second: u64, now: Instant) -> Self {
        let rate = u128::from(bytes_per_second);
        Bucket {
            rate,
            level: rate * PER_BYTE,
            at: now,
        }
    }

    /// Takes `len` bytes if the bucket holds them. A frame it does not hold takes nothing.
    pub(crate) fn take(&mut self, len: usize, now: Instant) -> bool {
        let elapsed = now.saturating_duration_since(self.at).as_nanos();
        self.at = self.at.max(now);
        self.level = self
            .level
            .saturating_add(elapsed.saturating_mul(self.rate))
            .min(self.rate * PER_BYTE);
        let need = (len as u128).saturating_mul(PER_BYTE);
        if need > self.level {
            return false;
        }
        self.level -= need;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv6Addr;

    const NAMES: [&str; 8] = [
        "LOBBY_RELAY_SESSIONS_PER_ADDRESS",
        "LOBBY_RELAY_CONNECTIONS_PER_ADDRESS",
        "LOBBY_RELAY_PARTICIPANTS_PER_SESSION",
        "LOBBY_RELAY_MAX_MESSAGE_BYTES",
        "LOBBY_RELAY_BYTES_PER_SECOND",
        "LOBBY_RELAY_IDLE_SECONDS",
        "LOBBY_RELAY_ACCESS_KEY",
        "LOBBY_RELAY_TRUST_FORWARDED",
    ];

    fn read(vars: &[(&str, &str)]) -> Result<Limits, String> {
        Limits::from_vars(|name| {
            vars.iter()
                .find(|(n, _)| *n == name)
                .map(|(_, v)| OsString::from(*v))
        })
    }

    fn error(vars: &[(&str, &str)]) -> String {
        match read(vars) {
            Ok(_) => panic!("{vars:?} was accepted"),
            Err(e) => e,
        }
    }

    #[test]
    fn unset_takes_decision_2s_defaults() {
        let Ok(l) = read(&[]) else { panic!() };
        assert_eq!(
            (
                l.sessions_per_address,
                l.connections_per_address,
                l.participants_per_session
            ),
            (5, 20, 16)
        );
        assert_eq!(
            (l.max_message_bytes, l.bytes_per_second, l.idle_seconds),
            (65536, 1048576, 60)
        );
        assert!(l.access_key.is_none());
        assert!(!l.trust_forwarded);
        let d = Limits::default();
        assert_eq!(
            (
                d.sessions_per_address,
                d.connections_per_address,
                d.participants_per_session,
                d.max_message_bytes,
                d.bytes_per_second,
                d.idle_seconds,
                d.access_key.is_none(),
                d.trust_forwarded
            ),
            (5, 20, 16, 65536, 1048576, 60, true, false)
        );
    }

    #[test]
    fn each_variable_sets_its_limit() {
        let Ok(l) = read(&[
            ("LOBBY_RELAY_SESSIONS_PER_ADDRESS", "1"),
            ("LOBBY_RELAY_CONNECTIONS_PER_ADDRESS", "2"),
            ("LOBBY_RELAY_PARTICIPANTS_PER_SESSION", "4294967295"),
            ("LOBBY_RELAY_MAX_MESSAGE_BYTES", "1024"),
            ("LOBBY_RELAY_BYTES_PER_SECOND", "18446744073709551615"),
            ("LOBBY_RELAY_IDLE_SECONDS", "5"),
            ("LOBBY_RELAY_ACCESS_KEY", "s3cret-test"),
            ("LOBBY_RELAY_TRUST_FORWARDED", "1"),
        ]) else {
            panic!()
        };
        assert_eq!(
            (
                l.sessions_per_address,
                l.connections_per_address,
                l.participants_per_session
            ),
            (1, 2, u32::MAX)
        );
        assert_eq!(
            (l.max_message_bytes, l.bytes_per_second, l.idle_seconds),
            (1024, u64::MAX, 5)
        );
        assert_eq!(l.access_key.as_deref(), Some("s3cret-test"));
        assert!(l.trust_forwarded);
        let Ok(l) = read(&[("LOBBY_RELAY_MAX_MESSAGE_BYTES", "1048576")]) else {
            panic!()
        };
        assert_eq!(l.max_message_bytes, 1048576);
    }

    #[test]
    fn a_message_size_outside_1024_to_1048576_stops_the_start() {
        for value in ["1023", "1", "1048577"] {
            let e = error(&[("LOBBY_RELAY_MAX_MESSAGE_BYTES", value)]);
            assert_eq!(
                e,
                "LOBBY_RELAY_MAX_MESSAGE_BYTES must be a whole number of at least 1024 and at most 1048576"
            );
        }
    }

    #[test]
    fn a_number_that_is_not_a_whole_number_of_at_least_1_stops_the_start() {
        for name in &NAMES[..6] {
            for value in [
                "0",
                "",
                "-1",
                "+5",
                "1.5",
                "five",
                " 5",
                "99999999999999999999",
            ] {
                let e = error(&[(name, value)]);
                assert!(e.starts_with(&format!("{name} must be a whole number of at least ")));
            }
        }
        for name in &NAMES[..3] {
            assert_eq!(
                error(&[(name, "4294967296")]),
                format!("{name} must be a whole number of at least 1 and at most 4294967295")
            );
        }
    }

    #[test]
    fn an_empty_access_key_and_a_trust_forwarded_other_than_1_stop_the_start() {
        assert!(error(&[("LOBBY_RELAY_ACCESS_KEY", "")]).starts_with("LOBBY_RELAY_ACCESS_KEY "));
        for value in ["yes", "0", "true", "", "1 "] {
            assert_eq!(
                error(&[("LOBBY_RELAY_TRUST_FORWARDED", value)]),
                "LOBBY_RELAY_TRUST_FORWARDED must be 1 or unset"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_variable_that_is_not_unicode_stops_the_start() {
        use std::os::unix::ffi::OsStringExt;
        for name in NAMES {
            let e = match Limits::from_vars(|n| (n == name).then(|| OsString::from_vec(vec![0xff])))
            {
                Ok(_) => panic!("{name} was accepted"),
                Err(e) => e,
            };
            assert_eq!(e, format!("{name} is not valid Unicode"));
        }
    }

    #[test]
    fn no_start_error_holds_the_access_key() {
        let key = ("LOBBY_RELAY_ACCESS_KEY", "s3cret-test");
        for name in NAMES {
            if name == key.0 {
                continue;
            }
            for value in ["0", "s3cret-test", "yes"] {
                if let Err(e) = read(&[key, (name, value)]) {
                    assert!(e.starts_with(name), "{e}");
                    assert!(!e.contains("s3cret"), "{e}");
                }
            }
        }
        assert!(read(&[key, ("LOBBY_RELAY_SESSIONS_PER_ADDRESS", "0")]).is_err());
    }

    #[test]
    fn the_key_is_compared_whole() {
        let key = "s3cret-test";
        assert!(key_matches(key, "s3cret-test"));
        assert!(!key_matches(key, "s3cret-tesu"));
        assert!(!key_matches(key, "t3cret-test"));
        assert!(!key_matches(key, "s3cret"));
        assert!(!key_matches(key, "s3cret-test2"));
        assert!(!key_matches(key, ""));
        // A sent key whose bytes past the relay's key's length are zero is still longer.
        assert!(!key_matches(key, "s3cret-test\0"));
    }

    #[test]
    fn an_address_counts_as_itself_its_64_bits_or_its_ipv4() {
        let v4: IpAddr = "203.0.113.7".parse().unwrap();
        assert_eq!(counted_as(v4), Addr::V4(Ipv4Addr::new(203, 0, 113, 7)));
        assert_ne!(counted_as(v4), counted_as("203.0.113.8".parse().unwrap()));
        let a: IpAddr = "2001:db8:1:2::1".parse().unwrap();
        let b: IpAddr = "2001:db8:1:2:ffff:ffff:ffff:ffff".parse().unwrap();
        let c: IpAddr = "2001:db8:1:3::1".parse().unwrap();
        assert_eq!(counted_as(a), counted_as(b));
        assert_eq!(counted_as(a), Addr::V6(0x2001_0db8_0001_0002));
        assert_ne!(counted_as(a), counted_as(c));
        let mapped = IpAddr::V6(Ipv4Addr::new(203, 0, 113, 7).to_ipv6_mapped());
        assert_eq!(counted_as(mapped), counted_as(v4));
        // Every other IPv4-mapped address is a different IPv4 address, not one shared /64.
        let other = IpAddr::V6(Ipv4Addr::new(198, 51, 100, 1).to_ipv6_mapped());
        assert_ne!(counted_as(mapped), counted_as(other));
        assert_eq!(
            counted_as(IpAddr::V6(Ipv6Addr::LOCALHOST)),
            Addr::V6(0),
            "::1 is not IPv4-mapped"
        );
    }

    #[test]
    fn the_forwarded_address_is_the_last_entry_of_the_last_header() {
        let read = |headers: &[&str]| forwarded_address(headers.iter().map(|h| h.as_bytes()));
        assert_eq!(read(&["203.0.113.7"]), Some("203.0.113.7".parse().unwrap()));
        assert_eq!(
            read(&["203.0.113.7, 198.51.100.1"]),
            Some("198.51.100.1".parse().unwrap())
        );
        assert_eq!(
            read(&["198.51.100.1", "10.0.0.1 ,  2001:db8::5 "]),
            Some("2001:db8::5".parse().unwrap())
        );
        assert_eq!(read(&[]), None);
        assert_eq!(read(&["203.0.113.7, unknown"]), None);
        assert_eq!(read(&["203.0.113.7:443"]), None);
        assert_eq!(read(&["203.0.113.7", ""]), None);
    }

    #[test]
    fn an_address_is_forgotten_once_it_holds_nothing() {
        let window = Duration::from_secs(10);
        let t0 = Instant::now();
        let a = Addr::V4(Ipv4Addr::new(203, 0, 113, 7));
        let b = Addr::V6(0x2001_0db8_0001_0002);
        let mut u = Usage::new(window);

        // Connections, sessions and away places: the entry goes with the last of them.
        u.connected(a);
        u.connected(a);
        u.opened(a);
        u.away(a);
        assert_eq!((u.connections(a), u.sessions(a), u.len()), (3, 1, 1));
        u.disconnected(a, t0);
        u.ended(a, t0);
        u.back(a, t0);
        assert_eq!(u.len(), 1);
        u.disconnected(a, t0);
        assert_eq!((u.connections(a), u.sessions(a), u.len()), (0, 0, 0));

        // A join inside the window keeps it until a sweep after the window.
        u.connected(b);
        assert!(u.may_join(b, t0, 10));
        u.joined(b, t0);
        u.disconnected(b, t0 + Duration::from_secs(1));
        assert_eq!(u.len(), 1);
        u.sweep(t0 + Duration::from_secs(9));
        assert_eq!(u.len(), 1);
        u.sweep(t0 + window);
        assert_eq!(u.len(), 0);

        // A join that has left the window by the time its connection ends is forgotten at once.
        u.connected(b);
        u.joined(b, t0);
        u.disconnected(b, t0 + window);
        assert_eq!(u.len(), 0);

        // Releasing what an address never held changes nothing and adds nothing.
        u.disconnected(a, t0);
        u.back(a, t0);
        u.ended(a, t0);
        assert_eq!(u.len(), 0);
    }

    #[test]
    fn joins_are_capped_over_a_sliding_window() {
        let window = Duration::from_secs(10);
        let t0 = Instant::now();
        let a = Addr::V4(Ipv4Addr::LOCALHOST);
        let mut u = Usage::new(window);
        for i in 0..10 {
            let t = t0 + Duration::from_millis(100 * i);
            assert!(u.may_join(a, t, 10));
            u.joined(a, t);
        }
        assert!(!u.may_join(a, t0 + Duration::from_millis(9_999), 10));
        // The first join leaves the window at 10 seconds; the second at 10.1.
        assert!(u.may_join(a, t0 + window, 10));
        u.joined(a, t0 + window);
        assert!(!u.may_join(a, t0 + window, 10));
        assert!(u.may_join(a, t0 + window + Duration::from_millis(100), 10));
    }

    #[test]
    fn every_frame_costs_its_payload_and_its_header() {
        assert_eq!(frame_cost(0), 6);
        assert_eq!(frame_cost(125), 131);
        assert_eq!(frame_cost(126), 134);
        assert_eq!(frame_cost(65535), 65543);
        assert_eq!(frame_cost(65536), 65550);
        // Empty frames still empty the bucket.
        let t0 = Instant::now();
        let mut b = Bucket::full(60, t0);
        for _ in 0..10 {
            assert!(b.take(frame_cost(0), t0));
        }
        assert!(!b.take(frame_cost(0), t0));
    }

    #[test]
    fn the_bucket_holds_one_seconds_allowance_and_refills_continuously() {
        let t0 = Instant::now();
        let mut b = Bucket::full(1000, t0);
        assert!(b.take(1000, t0));
        assert!(!b.take(1, t0));
        // A quarter of a second refills a quarter of the allowance, to the byte.
        let t1 = t0 + Duration::from_millis(250);
        assert!(!b.take(251, t1));
        assert!(b.take(250, t1));
        assert!(!b.take(1, t1));
        // A long wait fills it to one second's allowance and no more.
        let t2 = t1 + Duration::from_secs(60);
        assert!(!b.take(1001, t2));
        assert!(b.take(1000, t2));
        // A frame the bucket does not hold takes nothing.
        let t3 = t2 + Duration::from_millis(500);
        assert!(!b.take(501, t3));
        assert!(b.take(500, t3));
        // One byte a second still refills.
        let mut slow = Bucket::full(1, t0);
        assert!(slow.take(1, t0));
        assert!(!slow.take(1, t0 + Duration::from_millis(999)));
        assert!(slow.take(1, t0 + Duration::from_secs(1)));
    }
}
