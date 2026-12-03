//! The wire of `docs/relay/protocol.md`: client control messages in, relay control messages out,
//! and the five-byte header of a data frame.

use std::fmt;

use serde::Deserialize;
use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::Value;

use crate::Limits;

/// A session id: 32 characters of `0-9a-f`.
#[derive(Clone, PartialEq, Eq, Hash)]
pub(crate) struct SessionId([u8; 32]);

/// A resume token: 32 characters of `0-9a-f`. It is a secret, so it has no `Debug`, `Display` or
/// `PartialEq`: the only comparison is [`Token::matches`].
pub(crate) struct Token([u8; 32]);

impl Token {
    /// Compares in constant time: every byte is looked at, whatever the first difference.
    pub(crate) fn matches(&self, other: &Token) -> bool {
        let mut diff = 0u8;
        for (a, b) in self.0.iter().zip(other.0.iter()) {
            diff |= a ^ b;
        }
        diff == 0
    }
}

fn hex32(value: &Value) -> Option<[u8; 32]> {
    let s = value.as_str()?;
    let bytes: [u8; 32] = s.as_bytes().try_into().ok()?;
    bytes
        .iter()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
        .then_some(bytes)
}

/// A valid message from a client.
pub(crate) enum ClientMessage {
    Open { session: SessionId, token: Token },
    Join { session: SessionId, token: Token },
    Resume { session: SessionId, token: Token },
    Drop { participant: u32 },
    Leave,
    Ping,
}

/// What a text frame from a client is.
pub(crate) enum Parsed {
    Message(ClientMessage),
    /// `open`, `join` or `resume` with a `v` other than the integer 1.
    Version,
    /// Not a valid client message: closed without a word.
    Invalid,
}

/// A JSON object's members in the order written, duplicates kept, so that they can be refused.
struct Members(Vec<(String, Value)>);

impl<'de> Deserialize<'de> for Members {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct MembersVisitor;
        impl<'de> Visitor<'de> for MembersVisitor {
            type Value = Members;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Members, A::Error> {
                let mut members = Vec::new();
                while let Some(member) = map.next_entry::<String, Value>()? {
                    members.push(member);
                }
                Ok(Members(members))
            }
        }
        deserializer.deserialize_map(MembersVisitor)
    }
}

impl Members {
    /// The first member with this key.
    fn get(&self, key: &str) -> Option<&Value> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// True when the keys are exactly `required`, plus any of `optional`, each once.
    fn has_exactly(&self, required: &[&str], optional: &[&str]) -> bool {
        let mut seen: Vec<&str> = Vec::new();
        for (k, _) in &self.0 {
            let k = k.as_str();
            if seen.contains(&k) || !(required.contains(&k) || optional.contains(&k)) {
                return false;
            }
            seen.push(k);
        }
        required.iter().all(|k| seen.contains(k))
    }
}

/// Parses one text frame from a client. The `v` check comes first: for `open`, `join` or `resume`,
/// a `v` that is not the integer 1 is `Version`, whatever else the object holds. Where a key is
/// written twice, the `t` and `v` of that check are the first ones, and the message is then not valid.
pub(crate) fn parse(text: &str) -> Parsed {
    let Ok(members) = serde_json::from_str::<Members>(text) else {
        return Parsed::Invalid;
    };
    let Some(t) = members.get("t").and_then(Value::as_str) else {
        return Parsed::Invalid;
    };
    if matches!(t, "open" | "join" | "resume")
        && let Some(v) = members.get("v")
        && v.as_u64() != Some(1)
    {
        return Parsed::Version;
    }
    parse_checked(t, &members).map_or(Parsed::Invalid, Parsed::Message)
}

fn parse_checked(t: &str, m: &Members) -> Option<ClientMessage> {
    let place = |optional: &[&str]| -> Option<(SessionId, Token)> {
        if !m.has_exactly(&["t", "v", "session", "token"], optional) {
            return None;
        }
        let session = SessionId(hex32(m.get("session")?)?);
        let token = Token(hex32(m.get("token")?)?);
        Some((session, token))
    };
    match t {
        "open" => {
            if let Some(key) = m.get("accessKey") {
                // Accepted and ignored until the relay has an access key (Task 83).
                if key.as_str().is_none_or(str::is_empty) {
                    return None;
                }
            }
            let (session, token) = place(&["accessKey"])?;
            Some(ClientMessage::Open { session, token })
        }
        "join" => {
            let (session, token) = place(&[])?;
            Some(ClientMessage::Join { session, token })
        }
        "resume" => {
            let (session, token) = place(&[])?;
            Some(ClientMessage::Resume { session, token })
        }
        "drop" => {
            if !m.has_exactly(&["t", "participant"], &[]) {
                return None;
            }
            let participant = u32::try_from(m.get("participant")?.as_u64()?).ok()?;
            Some(ClientMessage::Drop { participant })
        }
        "leave" => m.has_exactly(&["t"], &[]).then_some(ClientMessage::Leave),
        "ping" => m.has_exactly(&["t"], &[]).then_some(ClientMessage::Ping),
        _ => None,
    }
}

// Messages the relay sends, in canonical form.

fn limits_json(limits: &Limits) -> String {
    format!(
        r#"{{"maxMessageBytes":{},"bytesPerSecond":{}}}"#,
        limits.max_message_bytes, limits.bytes_per_second
    )
}

pub(crate) fn opened(limits: &Limits) -> String {
    format!(
        r#"{{"t":"opened","you":0,"limits":{}}}"#,
        limits_json(limits)
    )
}

pub(crate) fn joined(you: u32, limits: &Limits) -> String {
    format!(
        r#"{{"t":"joined","you":{you},"limits":{}}}"#,
        limits_json(limits)
    )
}

pub(crate) fn resumed(you: u32, limits: &Limits) -> String {
    format!(
        r#"{{"t":"resumed","you":{you},"limits":{}}}"#,
        limits_json(limits)
    )
}

pub(crate) fn arrived(participant: u32) -> String {
    format!(r#"{{"t":"arrived","participant":{participant}}}"#)
}

pub(crate) fn left(participant: u32) -> String {
    format!(r#"{{"t":"left","participant":{participant}}}"#)
}

pub(crate) fn ended(reason: &str) -> String {
    format!(r#"{{"t":"ended","reason":"{reason}"}}"#)
}

pub(crate) fn refused(code: &str) -> String {
    format!(r#"{{"t":"refused","code":"{code}"}}"#)
}

pub(crate) fn pong() -> String {
    r#"{"t":"pong"}"#.to_string()
}

// Data frames.

/// The kind of a data frame, from byte 0.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum DataKind {
    Reliable,
    Fast,
}

/// Reads bytes 0 to 4 of a data frame: its kind and participant. `None` when the frame is not in
/// the specification: shorter than 5 bytes, or a kind other than 1 or 2.
pub(crate) fn data_header(frame: &[u8]) -> Option<(DataKind, u32)> {
    let kind = match frame.first()? {
        1 => DataKind::Reliable,
        2 => DataKind::Fast,
        _ => return None,
    };
    let participant: [u8; 4] = frame.get(1..5)?.try_into().ok()?;
    Some((kind, u32::from_be_bytes(participant)))
}

/// Writes `participant` into bytes 1 to 4 and leaves every other byte as it is.
pub(crate) fn set_participant(frame: &mut [u8], participant: u32) {
    frame[1..5].copy_from_slice(&participant.to_be_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: &str = "5e55101d000000000000000000000a01";
    const K: &str = "70ce0000000000000000000000000001";

    fn kind(text: &str) -> &'static str {
        match parse(text) {
            Parsed::Version => "version",
            Parsed::Invalid => "invalid",
            Parsed::Message(ClientMessage::Open { .. }) => "open",
            Parsed::Message(ClientMessage::Join { .. }) => "join",
            Parsed::Message(ClientMessage::Resume { .. }) => "resume",
            Parsed::Message(ClientMessage::Drop { .. }) => "drop",
            Parsed::Message(ClientMessage::Leave) => "leave",
            Parsed::Message(ClientMessage::Ping) => "ping",
        }
    }

    fn token(s: &str) -> Token {
        Token(s.as_bytes().try_into().unwrap())
    }

    #[test]
    fn tokens_compare_in_constant_time() {
        assert!(token(K).matches(&token(K)));
        assert!(!token(K).matches(&token("80ce0000000000000000000000000001")));
        assert!(!token(K).matches(&token("70ce0000000000000000000000000002")));
    }

    #[test]
    fn each_client_message_is_accepted_with_exactly_its_keys() {
        assert_eq!(
            kind(&format!(
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}"}}"#
            )),
            "open"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}","accessKey":"k"}}"#
            )),
            "open"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"join","v":1,"session":"{S}","token":"{K}"}}"#
            )),
            "join"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"resume","v":1,"session":"{S}","token":"{K}"}}"#
            )),
            "resume"
        );
        assert_eq!(kind(r#"{"t":"drop","participant":3}"#), "drop");
        assert_eq!(kind(r#"{"t":"leave"}"#), "leave");
        assert_eq!(kind(r#"{"t":"ping"}"#), "ping");
    }

    #[test]
    fn key_order_and_whitespace_are_not_checked() {
        assert_eq!(
            kind(&format!(
                r#" {{ "token" : "{K}", "session":"{S}", "v":1, "t":"join" }} "#
            )),
            "join"
        );
        assert_eq!(kind(r#"{"participant":0,"t":"drop"}"#), "drop");
    }

    #[test]
    fn anything_else_is_not_a_valid_message() {
        for text in [
            "not json",
            "[]",
            r#""ping""#,
            "{}",
            r#"{"t":"hello"}"#,
            r#"{"t":1}"#,
            r#"{"t":null}"#,
            r#"{"t":"ping","x":1}"#,
            r#"{"t":"ping","t":"ping"}"#,
            r#"{"t":"leave","x":null}"#,
            r#"{"t":"opened","you":0}"#,
            r#"{"t":"pong"}"#,
        ] {
            assert_eq!(kind(text), "invalid", "{text}");
        }
    }

    #[test]
    fn session_and_token_are_32_lower_case_hex_characters() {
        let short = &K[..31];
        let upper = "70CE0000000000000000000000000001";
        let long = format!("{K}0");
        for (session, token) in [
            (S, short),
            (S, upper),
            (S, long.as_str()),
            ("5e55101d00000000000000000000000g", K),
        ] {
            assert_eq!(
                kind(&format!(
                    r#"{{"t":"join","v":1,"session":"{session}","token":"{token}"}}"#
                )),
                "invalid"
            );
        }
        assert_eq!(
            kind(&format!(
                r#"{{"t":"join","v":1,"session":"{S}","token":1}}"#
            )),
            "invalid"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"join","v":1,"session":"{S}","token":null}}"#
            )),
            "invalid"
        );
    }

    #[test]
    fn keys_are_exact_and_each_written_once() {
        assert_eq!(
            kind(&format!(r#"{{"t":"join","v":1,"session":"{S}"}}"#)),
            "invalid"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"join","v":1,"session":"{S}","token":"{K}","accessKey":"k"}}"#
            )),
            "invalid"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"join","v":1,"session":"{S}","session":"{S}","token":"{K}"}}"#
            )),
            "invalid"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"join","v":1,"v":1,"session":"{S}","token":"{K}"}}"#
            )),
            "invalid"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}","accessKey":""}}"#
            )),
            "invalid"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}","accessKey":null}}"#
            )),
            "invalid"
        );
    }

    #[test]
    fn drop_names_an_integer_from_0_to_4294967295() {
        assert_eq!(kind(r#"{"t":"drop","participant":0}"#), "drop");
        assert_eq!(kind(r#"{"t":"drop","participant":4294967295}"#), "drop");
        for p in ["-1", "4294967296", r#""1""#, "1.0", "1e3", "null"] {
            assert_eq!(
                kind(&format!(r#"{{"t":"drop","participant":{p}}}"#)),
                "invalid",
                "{p}"
            );
        }
        assert!(matches!(
            parse(r#"{"t":"drop","participant":4294967295}"#),
            Parsed::Message(ClientMessage::Drop {
                participant: u32::MAX
            })
        ));
    }

    #[test]
    fn the_v_check_comes_first() {
        for t in ["open", "join", "resume"] {
            for v in ["2", "0", r#""1""#, "1.0", "null", "-1", "{}"] {
                assert_eq!(
                    kind(&format!(
                        r#"{{"t":"{t}","v":{v},"session":"{S}","token":"{K}"}}"#
                    )),
                    "version",
                    "{t} {v}"
                );
            }
            assert_eq!(kind(&format!(r#"{{"t":"{t}","v":2}}"#)), "version");
            assert_eq!(
                kind(&format!(r#"{{"x":true,"v":2,"t":"{t}","session":"no"}}"#)),
                "version"
            );
            // No v at all makes no version claim: not well formed.
            assert_eq!(
                kind(&format!(r#"{{"t":"{t}","session":"{S}","token":"{K}"}}"#)),
                "invalid"
            );
        }
        // The first v decides the check; the repeat then makes the message invalid.
        assert_eq!(
            kind(&format!(
                r#"{{"t":"join","v":2,"v":1,"session":"{S}","token":"{K}"}}"#
            )),
            "version"
        );
        // Only open, join and resume carry a version.
        assert_eq!(kind(r#"{"t":"ping","v":2}"#), "invalid");
    }

    #[test]
    fn relay_messages_are_canonical() {
        let limits = Limits::default();
        assert_eq!(
            opened(&limits),
            r#"{"t":"opened","you":0,"limits":{"maxMessageBytes":65536,"bytesPerSecond":1048576}}"#
        );
        assert_eq!(
            joined(4294967295, &limits),
            r#"{"t":"joined","you":4294967295,"limits":{"maxMessageBytes":65536,"bytesPerSecond":1048576}}"#
        );
        assert_eq!(
            resumed(1, &limits),
            r#"{"t":"resumed","you":1,"limits":{"maxMessageBytes":65536,"bytesPerSecond":1048576}}"#
        );
        assert_eq!(arrived(2), r#"{"t":"arrived","participant":2}"#);
        assert_eq!(left(2), r#"{"t":"left","participant":2}"#);
        assert_eq!(ended("host-left"), r#"{"t":"ended","reason":"host-left"}"#);
        assert_eq!(
            refused("no-session"),
            r#"{"t":"refused","code":"no-session"}"#
        );
        assert_eq!(pong(), r#"{"t":"pong"}"#);
    }

    #[test]
    fn a_data_header_is_bytes_0_to_4() {
        assert!(matches!(
            data_header(&[1, 0, 0, 0, 7]),
            Some((DataKind::Reliable, 7))
        ));
        assert!(matches!(
            data_header(&[2, 255, 255, 255, 255, 9]),
            Some((DataKind::Fast, u32::MAX))
        ));
        assert!(data_header(&[1, 0, 0, 0]).is_none());
        assert!(data_header(&[]).is_none());
        assert!(data_header(&[3, 0, 0, 0, 1]).is_none());
        assert!(data_header(&[0, 0, 0, 0, 1]).is_none());
        let mut frame = vec![2, 0, 0, 0, 7, 0xaa, 0xbb];
        set_participant(&mut frame, 0x01020304);
        assert_eq!(frame, vec![2, 1, 2, 3, 4, 0xaa, 0xbb]);
    }
}
