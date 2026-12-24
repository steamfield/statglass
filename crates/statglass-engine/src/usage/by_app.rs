//! Reads the ring per app over a range ([`UsageRing::by_app`]): sums the buckets, averages
//! over the time that was measured, and ranks the apps with the processes they expand to.

use std::collections::{HashMap, VecDeque};

use statglass_schema::usage::{UsageApp, UsageByApp, UsageKey, UsageProc, UsageTotal};
use statglass_schema::{ceil_to, floor_to};

use super::{App, Bucket, USAGE_BUCKET_MS, UsageRing, Use, bucket_of};

/// One app's use over a range.
#[derive(Default)]
struct AppSum {
    used: Use,
    mem_byte_s: f64,
    present_ms: f64,
    mem_peak_kib: u32,
}

impl AppSum {
    /// Average memory while the app ran.
    fn mem_avg_b(&self) -> u64 {
        if self.present_ms > 0.0 {
            (self.mem_byte_s / (self.present_ms / 1_000.0)).round() as u64
        } else {
            0
        }
    }
}

/// One process's use over a range.
#[derive(Default)]
struct ProcSum {
    used: Use,
    mem_peak_kib: u32,
}

/// Everything the buckets of a range hold, apps and processes by id.
#[derive(Default)]
struct RangeSums {
    covered_ms: f64,
    gpu_covered_ms: f64,
    total: Use,
    apps: HashMap<u32, AppSum>,
    procs: HashMap<u32, ProcSum>,
}

impl RangeSums {
    /// Sums the buckets starting in `[from, to)`.
    fn over(buckets: &VecDeque<Bucket>, from: i64, to: i64) -> Self {
        let mut sums = Self::default();
        for b in buckets.iter().filter(|b| b.start >= from && b.start < to) {
            sums.add(b);
        }
        sums
    }

    fn add(&mut self, b: &Bucket) {
        self.covered_ms += f64::from(b.covered_ms);
        self.gpu_covered_ms += f64::from(b.gpu_covered_ms);
        self.total.add(&b.total.wide());
        for (id, s) in &b.apps {
            let a = self.apps.entry(*id).or_default();
            a.used.add(&s.used.wide());
            a.mem_byte_s += f64::from(s.mem_byte_s);
            a.present_ms += f64::from(s.present_ms);
            a.mem_peak_kib = a.mem_peak_kib.max(s.mem_peak_kib);
        }
        for (id, s) in &b.procs {
            let p = self.procs.entry(*id).or_default();
            p.used.add(&s.used.wide());
            p.mem_peak_kib = p.mem_peak_kib.max(s.mem_peak_kib);
        }
    }

    fn averages(&self) -> Averages {
        Averages {
            secs: self.covered_ms / 1_000.0,
            gpu_secs: self.gpu_covered_ms / 1_000.0,
        }
    }
}

/// Turns amounts into averages over the time the samples covered.
#[derive(Clone, Copy)]
struct Averages {
    secs: f64,
    gpu_secs: f64,
}

impl Averages {
    fn per_s(self, amount: f64) -> f64 {
        if self.secs > 0.0 {
            amount / self.secs
        } else {
            0.0
        }
    }

    fn cpu_pct(self, used: &Use) -> f64 {
        self.per_s(used.cpu_s) * 100.0
    }

    /// `None` when GPU was never measured in the range: unknown, not 0%.
    fn gpu_pct(self, used: &Use) -> Option<f64> {
        (self.gpu_secs > 0.0).then(|| used.gpu_s / self.gpu_secs * 100.0)
    }

    fn watts(self, used: &Use) -> f64 {
        self.per_s(used.energy_j)
    }

    fn total(self, used: &Use) -> UsageTotal {
        UsageTotal {
            cpu_avg_pct: self.cpu_pct(used),
            gpu_avg_pct: self.gpu_pct(used),
            read_b: used.read_b,
            write_b: used.write_b,
            energy_j: used.energy_j,
            avg_w: self.watts(used),
        }
    }
}

impl UsageRing {
    /// Use per app over `[from_ms, to_ms)`, widened to whole buckets: the largest
    /// `limit` by `by`. A process with no resolved app forms its own group under its
    /// name.
    pub fn by_app(&self, from_ms: i64, to_ms: i64, by: UsageKey, limit: usize) -> UsageByApp {
        let from = bucket_of(from_ms);
        let to = ceil_to(to_ms, USAGE_BUCKET_MS);
        let sums = RangeSums::over(&self.buckets, from, to);
        let averages = sums.averages();
        let mut apps = rank(self.app_rows(&sums, averages), by);
        apps.truncate(limit);
        UsageByApp {
            from_ms: from,
            to_ms: to,
            since_ms: self.since_ms,
            complete_to_ms: self.latest_ms.map(|l| floor_to(l, USAGE_BUCKET_MS)),
            latest_ms: self.latest_ms,
            covered_ms: sums.covered_ms.round() as i64,
            gpu_covered_ms: sums.gpu_covered_ms.round() as i64,
            total: averages.total(&sums.total),
            apps,
        }
    }

    /// A row for every app in `sums`, with its kept processes, in no particular order.
    fn app_rows(&self, sums: &RangeSums, averages: Averages) -> Vec<UsageApp> {
        let mut apps: HashMap<u32, UsageApp> = HashMap::new();
        let no_gpu = averages.gpu_pct(&Use::default());
        for (id, s) in &sums.apps {
            let Some(a) = app_entry(&mut apps, &self.apps, *id, no_gpu) else {
                continue;
            };
            a.cpu_avg_pct = averages.cpu_pct(&s.used);
            a.gpu_avg_pct = averages.gpu_pct(&s.used);
            a.mem_peak_b = u64::from(s.mem_peak_kib) * 1_024;
            a.mem_avg_b = s.mem_avg_b();
            a.read_b = s.used.read_b;
            a.write_b = s.used.write_b;
            a.energy_j = s.used.energy_j;
            a.avg_w = averages.watts(&s.used);
        }
        for (id, s) in &sums.procs {
            let Some(p) = self.procs.get(id) else {
                continue;
            };
            let Some(a) = app_entry(&mut apps, &self.apps, p.app, no_gpu) else {
                continue;
            };
            a.processes.push(UsageProc {
                pid: p.pid,
                start_time_us: p.start_time_us,
                name: p.name.to_string(),
                cpu_avg_pct: averages.cpu_pct(&s.used),
                gpu_avg_pct: averages.gpu_pct(&s.used),
                mem_peak_b: u64::from(s.mem_peak_kib) * 1_024,
                read_b: s.used.read_b,
                write_b: s.used.write_b,
                energy_j: s.used.energy_j,
                avg_w: averages.watts(&s.used),
                running: Some(p.seen_ms) == self.latest_ms,
                app_main: p.app_main,
            });
        }
        apps.into_values().collect()
    }
}

/// App `id`'s row in `apps`, started empty from its name in `names`.
fn app_entry<'a>(
    apps: &'a mut HashMap<u32, UsageApp>,
    names: &HashMap<u32, App>,
    id: u32,
    gpu_avg_pct: Option<f64>,
) -> Option<&'a mut UsageApp> {
    let name = names.get(&id)?.name.to_string();
    Some(apps.entry(id).or_insert_with(|| UsageApp {
        name,
        cpu_avg_pct: 0.0,
        gpu_avg_pct,
        mem_peak_b: 0,
        mem_avg_b: 0,
        read_b: 0.0,
        write_b: 0.0,
        energy_j: 0.0,
        avg_w: 0.0,
        processes: Vec::new(),
    }))
}

/// Orders the apps, and each app's processes, largest first by `by`. A row that used none
/// of it (an app kept for its memory in a disk table) says nothing about it and is left
/// out; the totals still count everyone.
fn rank(apps: Vec<UsageApp>, by: UsageKey) -> Vec<UsageApp> {
    let mut apps: Vec<UsageApp> = apps
        .into_iter()
        .filter(|a| app_key(a, by) > 0.0)
        .map(|mut a| {
            a.processes.retain(|p| proc_key(p, by) > 0.0);
            a.processes.sort_by(|x, y| {
                proc_key(y, by)
                    .total_cmp(&proc_key(x, by))
                    .then(x.pid.cmp(&y.pid))
            });
            a
        })
        .collect();
    apps.sort_by(|x, y| {
        app_key(y, by)
            .total_cmp(&app_key(x, by))
            .then(x.name.cmp(&y.name))
    });
    apps
}

fn app_key(a: &UsageApp, by: UsageKey) -> f64 {
    match by {
        UsageKey::Cpu => a.cpu_avg_pct,
        UsageKey::Gpu => a.gpu_avg_pct.unwrap_or(0.0),
        UsageKey::Memory => a.mem_peak_b as f64,
        UsageKey::Disk => a.read_b + a.write_b,
        UsageKey::Energy => a.energy_j,
    }
}

fn proc_key(p: &UsageProc, by: UsageKey) -> f64 {
    match by {
        UsageKey::Cpu => p.cpu_avg_pct,
        UsageKey::Gpu => p.gpu_avg_pct.unwrap_or(0.0),
        UsageKey::Memory => p.mem_peak_b as f64,
        UsageKey::Disk => p.read_b + p.write_b,
        UsageKey::Energy => p.energy_j,
    }
}
