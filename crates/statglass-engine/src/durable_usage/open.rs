//! A bucket still being recorded: its facts, and what is needed to add to them.
use std::collections::HashMap;
use std::sync::Arc;

use statglass_collect::ProcessSample;
use statglass_schema::durable_usage::PerMetric;
use statglass_store::usage::{
    USAGE_BUCKET_MS, UsageAppFacts, UsageBucket, UsageFacts, UsageProcessFacts,
};

use super::coverage::Coverage;

/// Entry counts to preallocate an open bucket with.
#[derive(Clone, Copy, Default)]
pub(super) struct Sizes {
    apps: usize,
    processes: usize,
}
impl Sizes {
    /// The size of a bucket like `bucket`.
    pub(super) fn of(bucket: &UsageBucket) -> Self {
        Self {
            apps: bucket.apps.len(),
            processes: bucket.processes.len(),
        }
    }
}

/// What an open bucket knows about one of its apps beyond the facts.
pub(super) struct OpenApp {
    /// The app's row in [`UsageBucket::apps`].
    row: usize,
    pub(super) coverage: Coverage,
    batch_memory: BatchMemory,
}

/// An app's memory summed over its processes in one batch, so its peak is a sum of what
/// was held at the same time, never of each process's own peak.
#[derive(Default)]
struct BatchMemory {
    batch: u64,
    bytes: u64,
}

impl OpenApp {
    /// Adds a process's memory to the app's sum for `batch` and returns the sum so far.
    pub(super) fn add_memory(&mut self, batch: u64, bytes: u64) -> u64 {
        if self.batch_memory.batch != batch {
            self.batch_memory = BatchMemory { batch, bytes: 0 };
        }
        self.batch_memory.bytes += bytes;
        self.batch_memory.bytes
    }
}

/// A process instance under one app name: a pid can be reused, and an app resolved late
/// leaves the instance under both names.
type ProcessKey = (i32, i64, Arc<str>);

pub(super) struct OpenBucket {
    pub(super) bucket: UsageBucket,
    pub(super) source: Coverage,
    apps: HashMap<Arc<str>, OpenApp>,
    /// Each process's row in [`UsageBucket::processes`] and its coverage.
    processes: HashMap<ProcessKey, (usize, Coverage)>,
}
impl OpenBucket {
    pub(super) fn new(from_ms: i64, size: Sizes) -> Self {
        Self {
            bucket: empty_bucket(from_ms, size),
            source: Coverage::default(),
            apps: HashMap::with_capacity(size.apps),
            processes: HashMap::with_capacity(size.processes),
        }
    }

    /// Starts over as the bucket at `from_ms`, keeping the maps' storage.
    pub(super) fn reopen(&mut self, from_ms: i64, size: Sizes) {
        self.bucket = empty_bucket(from_ms, size);
        self.source = Coverage::default();
        self.apps.clear();
        self.processes.clear();
    }

    /// Takes the recorded facts; [`OpenBucket::reopen`] makes the rest usable again.
    pub(super) fn close(&mut self) -> UsageBucket {
        std::mem::replace(&mut self.bucket, empty_bucket(0, Sizes::default()))
    }

    /// The facts recorded for app `name`, started empty when it is new here.
    pub(super) fn app(&mut self, name: &Arc<str>) -> (&mut UsageFacts, &mut OpenApp) {
        let rows = &mut self.bucket.apps;
        let app = self.apps.entry(name.clone()).or_insert_with(|| {
            rows.push(UsageAppFacts {
                name: name.clone(),
                facts: UsageFacts::default(),
            });
            OpenApp {
                row: rows.len() - 1,
                coverage: Coverage::default(),
                batch_memory: BatchMemory::default(),
            }
        });
        // The index is inserted together with this row and rows are never removed.
        let row = rows.get_mut(app.row).expect("app index inserted with row");
        (&mut row.facts, app)
    }

    /// The facts recorded for the process `sample` is of, as a member of `app`.
    pub(super) fn process(
        &mut self,
        sample: &ProcessSample,
        app: &Arc<str>,
    ) -> (&mut UsageFacts, &mut Coverage) {
        let rows = &mut self.bucket.processes;
        let (index, coverage) = self
            .processes
            .entry((sample.pid, sample.start_time_us, app.clone()))
            .or_insert_with(|| {
                rows.push(UsageProcessFacts {
                    app_name: app.clone(),
                    pid: sample.pid,
                    start_time_us: sample.start_time_us,
                    name: sample.name.clone(),
                    facts: UsageFacts::default(),
                });
                (rows.len() - 1, Coverage::default())
            });
        let row = rows
            .get_mut(*index)
            .expect("process index inserted with row");
        (&mut row.facts, coverage)
    }
}

fn empty_bucket(from_ms: i64, size: Sizes) -> UsageBucket {
    UsageBucket {
        from_ms,
        to_ms: from_ms + USAGE_BUCKET_MS,
        source: PerMetric::default(),
        apps: Vec::with_capacity(size.apps),
        processes: Vec::with_capacity(size.processes),
        uncertain_network: Vec::new(),
    }
}
