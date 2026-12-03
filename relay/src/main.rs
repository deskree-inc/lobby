#![forbid(unsafe_code)]
//! `lobby-relay`: listens on `LOBBY_RELAY_LISTEN` (default `127.0.0.1:8787`) for plain WebSocket,
//! or for `wss://` only when `LOBBY_RELAY_CERT` and `LOBBY_RELAY_KEY` name a certificate and its
//! key, with the limits of the other `LOBBY_RELAY_*` variables. With TLS on, `SIGHUP` reads the
//! two files again.

use std::net::SocketAddr;
use std::process::ExitCode;
use std::sync::Arc;

use lobby_relay::{Limits, Tls, serve, serve_tls};
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};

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
    let limits = match Limits::from_vars(|name| std::env::var_os(name)) {
        Ok(limits) => limits,
        Err(e) => {
            eprintln!("lobby-relay: {e}");
            return ExitCode::FAILURE;
        }
    };
    let tls = match Tls::from_vars(|name| std::env::var_os(name)) {
        Ok(tls) => tls,
        Err(e) => {
            eprintln!("lobby-relay: {e}");
            return ExitCode::FAILURE;
        }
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
    let Some(tls) = tls else {
        eprintln!("lobby-relay listening on {bound}");
        return exit(serve(listener, limits).await);
    };
    // Watched before the start line, so a SIGHUP sent once it is printed never stops the relay.
    let mut hangups = match signal(SignalKind::hangup()) {
        Ok(hangups) => hangups,
        Err(e) => {
            eprintln!("lobby-relay: cannot watch for SIGHUP: {e}");
            return ExitCode::FAILURE;
        }
    };
    let tls = Arc::new(tls);
    let reloading = tls.clone();
    tokio::spawn(async move {
        while hangups.recv().await.is_some() {
            match reloading.reload() {
                Ok(()) => eprintln!("lobby-relay: certificate reloaded"),
                Err(e) => eprintln!("lobby-relay: kept the certificate in use: {e}"),
            }
        }
    });
    eprintln!("lobby-relay listening on {bound} for wss://");
    exit(serve_tls(listener, limits, tls).await)
}

fn exit(served: std::io::Result<()>) -> ExitCode {
    match served {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}
