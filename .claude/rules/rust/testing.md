---
paths:
  - "crates/**/*.rs"
  - "src-tauri/**/*.rs"
---

# Rust Testing

The root `testing.md` covers commands, the mocking boundaries (fake `Collector`, `Ticker`
and `PowerSignals`, real SQLite), timing fakes and flake triage. This file covers what's
specific to the Rust suite.

- Unit tests in `#[cfg(test)] mod tests` next to the code; integration tests in
  `crates/<crate>/tests/`.
- Codec changes need the round-trip and version-skew test (old fixture decoded by new code
  and the reverse).
- `make rust-test` uses nextest, one process per test, all at once. `cargo test` must pass too:
  machines without nextest use it, and it runs a binary's tests as threads of one process.
- An `#[ignore]` reason says what the test needs and how it runs: a make target, or "run by hand
  with --ignored --nocapture".
- A wait that is a contract is tested with `#[tokio::test(start_paused = true)]` and an exact
  elapsed time. Don't assert that real work finished within a wall-clock limit; budgets belong to
  `make rust-perf`.
- In `statglass-agent`, every test that can take the installation or history lock (an
  flock) starts with `if crate::test_support::reexec_for_lock_test() { return; }`. A
  sibling test's fork holds the locked descriptor until its exec. Never include
  production source into an integration test with `#[path]`; use the crate's lib target.
