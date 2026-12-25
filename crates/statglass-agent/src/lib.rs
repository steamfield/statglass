#![cfg_attr(test, allow(clippy::too_many_lines))]
//! `statglass-agent`: the headless collector for hosts without the app (D-116). `run` owns
//! the engine and this host's history and serves them on a private socket; `serve
//! --stdio` bridges an SSH session to it. The other commands are the one-shot steps
//! the controller runs while installing, checking, updating and removing it.
use std::process::ExitCode;

use anyhow::Context;
use statglass_remote::AgentEnv;

mod alert_rules;
mod authorize;
mod cli;
mod commands;
mod container_names;
mod daemon;
mod devices;
mod host;
mod maintenance;
mod pair;
mod restricted;
mod settings;
mod space;
#[cfg(test)]
#[path = "../tests/support/lock_test.rs"]
mod test_support;
mod update;

use cli::{Command, DeviceCommand, SpaceCommand};

/// The update-transaction steps the reconnect integration test drives directly.
pub mod transaction {
    pub use crate::update::transaction::{begin, directory, prepare, recover};
}

/// Entry point shared with the agent binary; implementation modules stay private.
pub fn main() -> ExitCode {
    init_logging();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = match cli::parse(&args) {
        Err(error)
            if args.first().is_some_and(|arg| {
                matches!(arg.as_str(), "pair" | "authorize-key" | "revoke-key")
            }) =>
        {
            eprintln!("statglass-agent: {error:#}\n\n{}", cli::USAGE);
            return ExitCode::from(2);
        }
        command => command,
    };
    match command.and_then(run) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("statglass-agent: {e:#}");
            ExitCode::FAILURE
        }
    }
}

/// Logs go to stderr, which journald captures under the unit. `RUST_LOG` filters them.
fn init_logging() {
    use std::io::IsTerminal;
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .with_ansi(std::io::stderr().is_terminal())
        .try_init();
}

fn run(command: Command) -> anyhow::Result<ExitCode> {
    if let Command::Device(device) = &command {
        return run_device_command(device);
    }
    // It replaces this process, so nothing else may be running in it.
    if command == Command::Space(SpaceCommand::Sudo) {
        return Ok(space::through_sudo());
    }
    // Two workers: `set_interest` can block one for up to 200 ms while the engine
    // switches to its visible tick, which must not stall every other session.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .context("starting the async runtime")?;
    let result = runtime.block_on(dispatch(command));
    // Without waiting on blocking tasks: `serve`'s stdin reader stays blocked in read(2)
    // after the daemon closes the session, and waiting for it would keep the bridge
    // alive. Everything that must finish (the engine stop) was awaited above.
    runtime.shutdown_background();
    result
}

/// The pairing and paired-device commands. They run before the async runtime starts, so
/// each may block or start its own.
fn run_device_command(command: &DeviceCommand) -> anyhow::Result<ExitCode> {
    let code = |code: i32| ExitCode::from(u8::try_from(code).unwrap_or(1));
    match command {
        DeviceCommand::Restricted {
            device,
            system,
            socket,
        } => restricted_paths(*system, socket.as_deref())
            .and_then(|paths| restricted::run(device, &paths))
            .map(code),
        DeviceCommand::Pair {
            ttl_s,
            targets,
            port,
        } => pair::interactive(std::time::Duration::from_secs(*ttl_s), targets, *port)
            .map(|()| ExitCode::SUCCESS),
        DeviceCommand::PairForced { nonce } => pair::forced(nonce).map(code),
        DeviceCommand::Devices => devices::list().map(|()| ExitCode::SUCCESS),
        DeviceCommand::RevokeDevice { tag } => devices::revoke(tag).map(|found| {
            if found {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }),
        DeviceCommand::AuthorizeKey {
            key,
            name,
            system,
            socket,
        } => Ok(code(authorize::authorize_key(
            key,
            name,
            *system,
            socket.as_deref(),
        ))),
        DeviceCommand::RevokeKey { tag } => Ok(code(authorize::revoke_key(tag))),
    }
}

/// The agent socket a restricted session bridges to: the layout's, or `socket` when the
/// `authorized_keys` line names one. The agent binds no control socket.
fn restricted_paths(
    system: bool,
    socket: Option<&std::path::Path>,
) -> anyhow::Result<statglass_remote::SocketPaths> {
    if let Some(socket) = socket {
        return Ok(statglass_remote::SocketPaths {
            control: socket.with_file_name("control.sock"),
            metrics: socket.to_path_buf(),
        });
    }
    let layout = if system {
        statglass_remote::AgentLayout::System
    } else {
        statglass_remote::AgentLayout::User
    };
    statglass_remote::SocketPaths::agent(layout).context("resolving the agent's socket")
}

async fn dispatch(command: Command) -> anyhow::Result<ExitCode> {
    let env = AgentEnv::from_process();
    match command {
        Command::Help => println!("{}", cli::USAGE),
        Command::Version => println!("{}", commands::version()),
        Command::Run(at) => {
            let paths = at.resolve(&env)?;
            update::transaction::public_starting(&paths)?;
            daemon::run(&paths, at.system).await?;
        }
        Command::RunTrial(at) => {
            let paths = at.resolve(&env)?;
            anyhow::ensure!(
                paths.socket == update::transaction::directory(&paths).join("trial.sock"),
                "trial requires its private socket"
            );
            anyhow::ensure!(
                update::transaction::read(&paths)?
                    .is_some_and(|j| j.phase == update::transaction::Phase::Prepared),
                "trial requires a prepared transaction"
            );
            daemon::run(&paths, at.system).await?;
        }
        Command::UpdateStatus(at) => println!(
            "{}",
            serde_json::to_string(&update::status(&at.resolve(&env)?)?)?
        ),
        Command::Update { at, scheduled } => {
            let paths = at.resolve(&env)?;
            if scheduled {
                update::scheduled(at.layout(), &paths).await?;
            } else {
                update::request(at.layout(), &paths).await?;
            }
        }
        Command::Recover { at, restart } => {
            update::recover(at.layout(), &at.resolve(&env)?, restart).await?
        }
        Command::Serve(at) => return daemon::serve(&at.resolve(&env)?.socket).await,
        Command::Status(at) => {
            println!(
                "{}",
                commands::status(at.layout(), &at.resolve(&env)?).await
            );
        }
        Command::Configure { at, json } => {
            let paths = at.resolve(&env)?;
            let _lock = maintenance::lock(&paths)?;
            let applied = settings::configure(&paths.data_dir, &json)?;
            println!(
                "{}",
                serde_json::json!({
                    "written": paths.data_dir.join(settings::SETTINGS_FILE),
                    "applies": "on restart",
                    "history": applied.history,
                })
            );
        }
        Command::UnitTemplates(at) => {
            let paths = at.resolve(&env)?;
            let templates: Vec<_> =
                std::iter::once((paths.unit.clone(), at.layout().unit_text(&paths)))
                    .chain(at.layout().update_units(&paths))
                    .collect();
            println!("{}", serde_json::to_string(&templates)?);
        }
        Command::InstallUnit(at) => {
            let paths = at.resolve(&env)?;
            let _lock = maintenance::lock(&paths)?;
            println!("{}", commands::install_unit(at.layout(), &paths)?);
        }
        Command::Uninstall { at, purge } => {
            let paths = at.resolve(&env)?;
            update::disable(at.layout()).await?;
            let _lock = maintenance::lock(&paths)?;
            maintenance::systemctl(
                at.layout(),
                &["disable", "--now", "statglass-agent.service"],
            )
            .await?;
            println!(
                "{}",
                serde_json::to_string(&commands::uninstall(&paths, purge))?
            );
        }
        Command::ResetIdentity(at) => {
            let paths = at.resolve(&env)?;
            let lock = maintenance::lock(&paths)?;
            maintenance::systemctl(at.layout(), &["stop", "statglass-agent.service"]).await?;
            let reset = commands::reset_identity(&paths, at.system);
            drop(lock);
            maintenance::systemctl(at.layout(), &["start", "statglass-agent.service"]).await?;
            println!("{}", reset?);
        }
        Command::Sample { seconds } => println!("{}", commands::sample(seconds).await?),
        Command::Space(SpaceCommand::Serve { host }) => return space::serve(host).await,
        Command::Device(_) | Command::Space(_) => anyhow::bail!("runs before the async runtime"),
    }
    Ok(ExitCode::SUCCESS)
}
