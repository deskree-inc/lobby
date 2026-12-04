# The relay's image: one static program, run as a user that is not root, listening on port 8787.
# How to run it is in docs/relay/deploy.md.

# The tag must match the channel in relay/rust-toolchain.toml, which the build context leaves out.
FROM rust:1.92.0-alpine AS build
# ring, under tokio-rustls, compiles C and assembly.
RUN apk add --no-cache musl-dev gcc
WORKDIR /src
COPY . .
RUN cargo build --release --locked --bin lobby-relay

FROM scratch
COPY --from=build /src/target/release/lobby-relay /lobby-relay
USER 65532:65532
ENV LOBBY_RELAY_LISTEN=0.0.0.0:8787
EXPOSE 8787
ENTRYPOINT ["/lobby-relay"]
