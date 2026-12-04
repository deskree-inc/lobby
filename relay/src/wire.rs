//! The wire of `docs/relay/protocol.md`: client control messages in, relay control messages out,
//! and the five-byte header of a data frame.

use std::fmt;

use serde::Deserialize;
use serde::de::{Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};

use crate::Limits;

/// The longest text frame a client may send, in bytes. A longer one is not parsed at all.
pub(crate) const MAX_CONTROL_TEXT: usize = 4096;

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

/// A valid message from a client.
pub(crate) enum ClientMessage {
    /// `access_key` is the `accessKey` it carried, possibly empty.
    Open {
        session: SessionId,
        token: Token,
        access_key: Option<String>,
    },
    Join {
        session: SessionId,
        token: Token,
    },
    Resume {
        session: SessionId,
        token: Token,
    },
    Drop {
        participant: u32,
    },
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

/// One member's value, kept only as far as the specification needs it. An object or array is
/// skipped without being kept.
enum Scalar {
    Str(String),
    Int(u64),
    Other,
}

impl<'de> Deserialize<'de> for Scalar {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ScalarVisitor;
        impl<'de> Visitor<'de> for ScalarVisitor {
            type Value = Scalar;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a JSON value")
            }
            fn visit_str<E>(self, v: &str) -> Result<Scalar, E> {
                Ok(Scalar::Str(v.to_string()))
            }
            fn visit_u64<E>(self, v: u64) -> Result<Scalar, E> {
                Ok(Scalar::Int(v))
            }
            fn visit_i64<E>(self, v: i64) -> Result<Scalar, E> {
                Ok(u64::try_from(v).map_or(Scalar::Other, Scalar::Int))
            }
            fn visit_f64<E>(self, _: f64) -> Result<Scalar, E> {
                Ok(Scalar::Other)
            }
            fn visit_bool<E>(self, _: bool) -> Result<Scalar, E> {
                Ok(Scalar::Other)
            }
            fn visit_unit<E>(self) -> Result<Scalar, E> {
                Ok(Scalar::Other)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Scalar, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Scalar::Other)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Scalar, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Scalar::Other)
            }
        }
        deserializer.deserialize_any(ScalarVisitor)
    }
}

/// The members of a client message: the specification's keys, each kept the first time it is
/// written, and whether any key was unknown or written twice.
#[derive(Default)]
struct Fields {
    t: Option<Scalar>,
    v: Option<Scalar>,
    session: Option<Scalar>,
    token: Option<Scalar>,
    access_key: Option<Scalar>,
    participant: Option<Scalar>,
    unknown: bool,
    repeated: bool,
}

impl<'de> Deserialize<'de> for Fields {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct FieldsVisitor;
        impl<'de> Visitor<'de> for FieldsVisitor {
            type Value = Fields;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Fields, A::Error> {
                let mut f = Fields::default();
                while let Some(key) = map.next_key::<String>()? {
                    let slot = match key.as_str() {
                        "t" => &mut f.t,
                        "v" => &mut f.v,
                        "session" => &mut f.session,
                        "token" => &mut f.token,
                        "accessKey" => &mut f.access_key,
                        "participant" => &mut f.participant,
                        _ => {
                            map.next_value::<IgnoredAny>()?;
                            f.unknown = true;
                            continue;
                        }
                    };
                    let value = map.next_value::<Scalar>()?;
                    if slot.is_some() {
                        f.repeated = true;
                    } else {
                        *slot = Some(value);
                    }
                }
                Ok(f)
            }
        }
        deserializer.deserialize_map(FieldsVisitor)
    }
}

impl Fields {
    /// True when the keys are exactly `required`, plus any of `optional`, each once.
    fn has_exactly(&self, required: &[&str], optional: &[&str]) -> bool {
        let keys = [
            ("t", self.t.is_some()),
            ("v", self.v.is_some()),
            ("session", self.session.is_some()),
            ("token", self.token.is_some()),
            ("accessKey", self.access_key.is_some()),
            ("participant", self.participant.is_some()),
        ];
        !self.unknown
            && !self.repeated
            && keys.iter().all(|(k, present)| {
                if required.contains(k) {
                    *present
                } else {
                    !*present || optional.contains(k)
                }
            })
    }
}

fn hex32(value: Option<&Scalar>) -> Option<[u8; 32]> {
    let Some(Scalar::Str(s)) = value else {
        return None;
    };
    let bytes: [u8; 32] = s.as_bytes().try_into().ok()?;
    bytes
        .iter()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
        .then_some(bytes)
}

/// Parses one text frame from a client. A frame longer than [`MAX_CONTROL_TEXT`] bytes is not
/// parsed. The `v` check comes first: for `open`, `join` or `resume`, a `v` that is not the
/// integer 1 is `Version`, whatever else the object holds. Where a key is written twice, the `t`
/// and `v` of that check are the first ones, and the message is then not valid.
pub(crate) fn parse(text: &str) -> Parsed {
    if text.len() > MAX_CONTROL_TEXT {
        return Parsed::Invalid;
    }
    let Ok(fields) = serde_json::from_str::<Fields>(text) else {
        return Parsed::Invalid;
    };
    let Some(Scalar::Str(t)) = &fields.t else {
        return Parsed::Invalid;
    };
    if matches!(t.as_str(), "open" | "join" | "resume")
        && let Some(v) = &fields.v
        && !matches!(v, Scalar::Int(1))
    {
        return Parsed::Version;
    }
    parse_checked(t, &fields).map_or(Parsed::Invalid, Parsed::Message)
}

fn parse_checked(t: &str, m: &Fields) -> Option<ClientMessage> {
    let place = |optional: &[&str]| -> Option<(SessionId, Token)> {
        if !m.has_exactly(&["t", "v", "session", "token"], optional) {
            return None;
        }
        let session = SessionId(hex32(m.session.as_ref())?);
        let token = Token(hex32(m.token.as_ref())?);
        Some((session, token))
    };
    match t {
        "open" => {
            let access_key = match &m.access_key {
                None => None,
                Some(Scalar::Str(key)) => Some(key.clone()),
                Some(_) => return None,
            };
            let (session, token) = place(&["accessKey"])?;
            Some(ClientMessage::Open {
                session,
                token,
                access_key,
            })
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
            let Some(Scalar::Int(p)) = m.participant else {
                return None;
            };
            let participant = u32::try_from(p).ok()?;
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
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}","accessKey":null}}"#
            )),
            "invalid"
        );
        assert_eq!(
            kind(&format!(
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}","accessKey":1}}"#
            )),
            "invalid"
        );
    }

    #[test]
    fn open_carries_its_access_key_and_an_empty_one_is_valid() {
        let key = |text: String| match parse(&text) {
            Parsed::Message(ClientMessage::Open { access_key, .. }) => access_key,
            _ => panic!("{text} is not an open"),
        };
        assert_eq!(
            key(format!(
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}","accessKey":"k"}}"#
            )),
            Some("k".to_string())
        );
        assert_eq!(
            key(format!(
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}","accessKey":""}}"#
            )),
            Some(String::new())
        );
        assert_eq!(
            key(format!(
                r#"{{"t":"open","v":1,"session":"{S}","token":"{K}"}}"#
            )),
            None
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
    fn text_over_4096_bytes_is_not_parsed() {
        let ping = r#"{"t":"ping"}"#;
        let pad = |len: usize| format!("{ping}{}", " ".repeat(len - ping.len()));
        assert_eq!(kind(&pad(MAX_CONTROL_TEXT)), "ping");
        assert_eq!(kind(&pad(MAX_CONTROL_TEXT + 1)), "invalid");
    }

    #[test]
    fn deep_nesting_is_skipped_or_refused_without_a_crash() {
        for depth in [10, 100, 2000] {
            let nested = format!("{}{}", "[".repeat(depth), "]".repeat(depth));
            let text = format!(r#"{{"t":"ping","x":{nested}}}"#);
            assert_eq!(kind(&text), "invalid", "{depth}");
        }
        assert_eq!(kind(r#"{"t":"ping","x":{"a":[1,{"b":null}]}}"#), "invalid");
        assert_eq!(
            kind(&format!(
                r#"{{"t":"join","v":{{"a":[1]}},"session":"{S}","token":"{K}"}}"#
            )),
            "version"
        );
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
