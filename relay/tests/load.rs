//! The load program (Task 85), run small. It starts its own relay on 127.0.0.1 on a port the
//! system picks, and contacts nothing else. The flood needs `openssl` on `PATH`.

// In a module named `load`, so `cargo test load` runs both tests.
mod load {
    use std::process::Command;

    const LOAD_LABELS: [&str; 8] = [
        "connections held: ",
        "messages sent: ",
        "messages received: ",
        "messages lost: ",
        "messages a second: ",
        "delay p50: ",
        "delay p99: ",
        "relay peak memory: ",
    ];

    const FLOOD_LABELS: [&str; 8] = [
        "handshakes: ",
        "handshakes a second: ",
        "relay processor use, quiet: ",
        "relay processor use, flood: ",
        "relay peak memory, flood: ",
        "open sessions, quiet: ",
        "open sessions, flood: ",
        "open sessions held: ",
    ];

    /// The program's standard output, for a run that is to succeed.
    fn run(args: &[&str]) -> Vec<String> {
        let out = Command::new(env!("CARGO_BIN_EXE_load"))
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "load {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout)
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect()
    }

    /// That the first lines start with `labels`, in order.
    fn assert_labels(lines: &[String], labels: &[&str]) {
        assert!(lines.len() >= labels.len(), "{lines:#?}");
        for (line, label) in lines.iter().zip(labels) {
            assert!(line.starts_with(label), "{label:?} in {lines:#?}");
        }
    }

    #[test]
    fn a_small_load_run_holds_every_connection_and_loses_no_message() {
        let lines = run(&["--connections", "16", "--sessions", "2", "--seconds", "2"]);
        assert_labels(&lines, &LOAD_LABELS);
        assert_eq!(lines[0], "connections held: 16 of 16", "{lines:#?}");
        assert_eq!(lines[3], "messages lost: 0", "{lines:#?}");
    }

    #[test]
    fn a_short_handshake_flood_prints_its_numbers() {
        let lines = run(&["--handshake-flood", "--seconds", "2"]);
        assert_labels(&lines, &FLOOD_LABELS);
        assert_eq!(lines[7], "open sessions held: 16 of 16", "{lines:#?}");
    }
}
