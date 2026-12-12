//! On-demand TCP listener details for the local dashboard.
mod location;
mod owners;
mod ports;
#[cfg(test)]
mod ports_tests;

use super::libproc;
use ports::Binding;
use std::collections::{BTreeMap, BTreeSet};
use std::io;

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
/// Returns an I/O error for an invalid port or an incomplete PID list.
/// Call on a blocking worker. Directory evidence is optional per process.
pub fn read(port: Option<u16>) -> io::Result<Listeners> {
    if port == Some(0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // SAFETY: geteuid has no preconditions.
    let uid = unsafe { libc::geteuid() };
    let mut snapshot = Snapshot::default();
    let mut fds = Vec::new();
    let volumes = location::local_volumes();
    for pid in owners::pids(uid)? {
        let Some(before) = snapshot.visible(owners::inspect(pid, uid)) else {
            continue;
        };
        let mut bindings = Matches::default();
        let complete = libproc::visit_ports(pid, &mut fds, |number, info| {
            bindings.insert(port, Binding::decode(number, info));
        });
        if bindings.entries.is_empty() && complete {
            continue;
        }
        let location = if bindings.entries.is_empty() {
            None
        } else {
            location::read(pid, &volumes)
        };
        let Some(after) = snapshot.visible(owners::inspect(pid, uid)) else {
            continue;
        };
        snapshot.add(&before, &after, bindings, complete, location);
    }
    Ok(snapshot.finish())
}

const LIMIT: usize = 1024;

#[derive(Default)]
struct Matches {
    entries: BTreeSet<Binding>,
    truncated: bool,
}

impl Matches {
    fn insert(&mut self, exact: Option<u16>, binding: Binding) {
        if exact.is_some_and(|port| port != binding.port) {
            return;
        }
        self.entries.insert(binding);
        if self.entries.len() > LIMIT {
            self.entries.pop_last();
            self.truncated = true;
        }
    }
}

#[derive(Default)]
struct Snapshot {
    rows: BTreeMap<(Binding, i32), Listener>,
    unreadable: u32,
    truncated: bool,
}

impl Snapshot {
    fn visible(
        &mut self,
        inspection: io::Result<Option<libc::proc_bsdinfo>>,
    ) -> Option<libc::proc_bsdinfo> {
        match inspection {
            Ok(info) => info,
            Err(_) => {
                self.unreadable += 1;
                None
            }
        }
    }

    fn add(
        &mut self,
        before: &libc::proc_bsdinfo,
        after: &libc::proc_bsdinfo,
        bindings: Matches,
        complete: bool,
        location: Option<location::Location>,
    ) {
        let pid = before.pbi_pid as i32;
        let start_time_us = libproc::start_time_us(before);
        if before.pbi_pid != after.pbi_pid
            || before.pbi_uid != after.pbi_uid
            || start_time_us != libproc::start_time_us(after)
        {
            self.unreadable += 1;
            return;
        }
        self.unreadable += u32::from(!complete);
        self.truncated |= bindings.truncated;
        for binding in bindings.entries {
            self.rows.insert(
                (binding, pid),
                Listener {
                    pid,
                    start_time_us,
                    process: libproc::name_of(after)
                        .chars()
                        .map(|c| {
                            if c.is_control() {
                                char::REPLACEMENT_CHARACTER
                            } else {
                                c
                            }
                        })
                        .collect(),
                    port: binding.port,
                    address: binding.address,
                    directory: location.as_ref().map(|l| l.directory.clone()),
                    checkout: location.as_ref().and_then(|l| l.checkout.clone()),
                    branch: location.as_ref().and_then(|l| l.branch.clone()),
                },
            );
            if self.rows.len() > LIMIT {
                self.rows.pop_last();
                self.truncated = true;
            }
        }
    }

    fn finish(self) -> Listeners {
        Listeners {
            rows: self.rows.into_values().collect(),
            unreadable: self.unreadable,
            truncated: self.truncated,
        }
    }
}
