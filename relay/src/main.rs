#![forbid(unsafe_code)]
//! `lobby-relay`: listens on `LOBBY_RELAY_LISTEN` (default `127.0.0.1:8787`) for plain WebSocket.

use std::net::SocketAddr;
use std::process::ExitCode;

use lobby_relay::{Limits, serve};
use tokio::net::TcpListener;

const DEFAULT_LISTEN: &str = "127.0.0.1:8787";

#[tokio::main]
async fn main() -> ExitCode {
    let listen = match std::env::var("LOBBY_RELAY_LISTEN") {
        Ok(value) => value,
        Err(std::env::VarError::NotPresent) => DEFAULT_LISTEN.to_string(),
        Err(std::env::VarError::NotUnicode(_)) => String::new(),
    };
    let Ok(address) = listen.parse::<SocketAddr>() else {
        eprintln!("lobby-relay: LOBBY_RELAY_LISTEN is not an address and port: {listen:?}");
        return ExitCode::FAILURE;
    };
    let listener = match TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("lobby-relay: cannot listen on {address}: {e}");
            return ExitCode::FAILURE;
        }
    };
    let bound = match listener.local_addr() {
        Ok(bound) => bound,
        Err(e) => {
            eprintln!("lobby-relay: cannot listen on {address}: {e}");
            return ExitCode::FAILURE;
        }
    };
    eprintln!("lobby-relay listening on {bound}");
    match serve(listener, Limits::default()).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}
