/// The static build's own `malloc` never returns freed memory to the system, so each
/// burst of history reads would raise the agent's resident size for good. The crate's
/// `override` feature gives SQLite's C code this allocator as well (D-166).
#[cfg(target_os = "linux")]
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() -> std::process::ExitCode {
    statglass_agent::main()
}
