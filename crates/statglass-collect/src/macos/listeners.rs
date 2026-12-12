//! On-demand TCP listener details for the local dashboard.
use std::net::IpAddr;

/// One socket owner, keyed by PID and process start time.
#[derive(Debug)]
pub struct Listener {
    pub pid: i32,
    pub start_time_us: i64,
    pub process: String,
    pub port: u16,
    pub address: Option<IpAddr>,
    pub directory: Option<String>,
    pub checkout: Option<String>,
    pub branch: Option<String>,
}

/// Snapshot with explicit limits on visibility.
#[derive(Debug)]
pub struct Listeners {
    pub rows: Vec<Listener>,
    pub unreadable: u32,
    pub truncated: bool,
}

/// Enumerates this user's TCP listeners, optionally restricted to one port.
pub fn read(_port: Option<u16>) -> std::io::Result<Listeners> {
    Err(std::io::ErrorKind::Unsupported.into())
}
