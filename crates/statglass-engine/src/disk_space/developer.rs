//! Local-only report projections. Never persisted or included in remote reports.
use super::{Entry, Inner, SpaceError, SpaceService};
use statglass_collect::disk_space::{Output, Scan, Snapshot};
use statglass_schema::lock::LockExt;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct DeveloperFolder {
    pub handle: u32,
    pub path: String,
    pub bytes: f64,
    pub dependencies: bool,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct DeveloperLocation {
    pub path: String,
    pub checkout: bool,
    pub builds: f64,
    pub dependencies: f64,
    pub previous_bytes: Option<f64>,
    pub complete: bool,
    pub folders: Vec<DeveloperFolder>,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct DeveloperFiles {
    pub rows: Vec<DeveloperLocation>,
    pub previous_ms: Option<f64>,
    pub partial: bool,
    pub truncated: bool,
    pub shared_excluded: bool,
}

/// A location in the retained tree. None selects the volume root.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct SpaceLocation {
    pub node: Option<u32>,
    pub exact: bool,
    pub previous_bytes: Option<f64>,
    pub previous_ms: Option<f64>,
    pub current_bytes: Option<f64>,
}

#[derive(Clone)]
pub(super) struct Baseline {
    pub snapshot: Arc<Snapshot>,
    pub finished_ms: f64,
}

pub(super) struct Comparison {
    baseline: Baseline,
    totals: Vec<Option<f64>>,
}

impl Baseline {
    pub(super) fn compare(self, current: &Snapshot) -> Comparison {
        let totals = current
            .outputs
            .chunk_by(|a, b| a.location() == b.location())
            .map(|members| {
                let first = members.first()?;
                prior_total(members, self.snapshot.members(first.location()))
            })
            .collect();
        Comparison {
            baseline: self,
            totals,
        }
    }
}

impl Inner {
    pub(super) fn forget(&mut self) {
        self.baseline = None;
        if let Some(entry) = &mut self.report {
            entry.previous = None;
        }
        if let Some(entry) = &mut self.running {
            entry.eligible = false;
        }
    }
}

impl SpaceService {
    fn finished(&self, report: u32) -> Result<Entry, SpaceError> {
        let mut inner = self.inner.lock_ok();
        self.settle(&mut inner);
        inner
            .report
            .as_ref()
            .filter(|entry| entry.id == report && entry.scan.snapshot().is_some())
            .cloned()
            .ok_or(SpaceError::NotFound)
    }

    /// Returns local output measurements, or NotFound for a stale or running report.
    pub fn developer_files(&self, report: u32) -> Result<DeveloperFiles, SpaceError> {
        let entry = self.finished(report)?;
        let snapshot = entry.scan.snapshot().ok_or(SpaceError::NotFound)?;
        let mut rows = Vec::new();
        let mut offset = 0;
        for members in snapshot
            .outputs
            .chunk_by(|a, b| a.location() == b.location())
        {
            let previous = entry
                .previous
                .as_ref()
                .and_then(|old| old.totals.get(rows.len()).copied().flatten());
            let row = location(&entry.scan, offset, members, previous);
            rows.push(row);
            offset += members.len();
        }
        rows.sort_unstable_by(|a, b| {
            (b.builds + b.dependencies)
                .total_cmp(&(a.builds + a.dependencies))
                .then_with(|| a.path.cmp(&b.path))
        });
        Ok(DeveloperFiles {
            rows,
            previous_ms: entry.previous.map(|old| old.baseline.finished_ms),
            partial: snapshot.partial,
            truncated: snapshot.truncated,
            shared_excluded: snapshot.shared,
        })
    }

    /// Revalidate the measured folder. Changed objects and expired handles return NotFound.
    pub fn developer_folder(&self, report: u32, handle: u32) -> Result<PathBuf, SpaceError> {
        let entry = self.finished(report)?;
        let path = entry.scan.output_path(handle).ok_or(SpaceError::NotFound)?;
        self.finished(report)?;
        Ok(path)
    }

    /// Resolve a local breadcrumb or largest file. Unknown reports and indices return NotFound.
    pub fn locate(
        &self,
        report: u32,
        parts: &[String],
        largest: Option<u32>,
    ) -> Result<SpaceLocation, SpaceError> {
        let entry = self.finished(report)?;
        let old = entry.previous.as_ref().map(|c| &c.baseline);
        let found = entry
            .scan
            .resolve(parts, largest, old.map(|b| b.snapshot.as_ref()))
            .ok_or(SpaceError::NotFound)?;
        Ok(SpaceLocation {
            node: found.node,
            exact: found.exact,
            previous_bytes: found.previous.map(|n| n as f64),
            previous_ms: old
                .filter(|_| found.previous.is_some())
                .map(|b| b.finished_ms),
            current_bytes: found.exact.then_some(found.bytes as f64),
        })
    }

    /// Invalidate both visible comparisons and the right of an outstanding scan to seed one.
    pub fn forget_comparison(&self) {
        self.inner.lock_ok().forget();
    }
}

fn location(
    scan: &Scan,
    offset: usize,
    members: &[Output],
    previous_bytes: Option<f64>,
) -> DeveloperLocation {
    let first = members.first().expect("chunk_by yields nonempty locations");
    let mut row = DeveloperLocation {
        path: scan.absolute(first.location().into()).display().to_string(),
        checkout: first.checkout(),
        builds: 0.,
        dependencies: 0.,
        previous_bytes,
        complete: members.iter().all(Output::complete),
        folders: Vec::with_capacity(members.len()),
    };
    for (i, output) in members.iter().enumerate() {
        let bytes = output.bytes as f64;
        if output.dependencies {
            row.dependencies += bytes;
        } else {
            row.builds += bytes;
        }
        row.folders.push(DeveloperFolder {
            handle: (offset + i) as u32,
            path: scan.absolute(output.path.clone()).display().to_string(),
            bytes,
            dependencies: output.dependencies,
        });
    }
    row
}

fn prior_total(current: &[Output], old: &[Output]) -> Option<f64> {
    if current.len() != old.len() || !current.iter().zip(old).all(|(a, b)| a.comparable(b)) {
        return None;
    }
    old.iter()
        .try_fold(0u64, |sum, o| sum.checked_add(o.bytes))
        .map(|n| n as f64)
}
