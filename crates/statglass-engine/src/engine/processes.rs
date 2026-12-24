//! The existing live process publication and diagnostic top-process snapshots.
use super::Engine;
use crate::bus::{BusMsg, ProcessBatch};
use statglass_collect::ProcessSample;
use statglass_schema::Tier;
use statglass_store::ProcRow;
use std::sync::Arc;
const PROC_SNAPSHOT_TOP: usize = 30;

/// A process's CPU use and its place in the batch.
pub(super) type RankedProcess = (f32, usize);

/// The batch's largest CPU users, ties in batch order. `by_cpu` is scratch space.
fn top_processes(procs: &[ProcessSample], by_cpu: &mut Vec<RankedProcess>) -> Vec<ProcRow> {
    by_cpu.clear();
    by_cpu.extend(procs.iter().enumerate().map(|(i, p)| (p.cpu_pct, i)));
    // The place in the batch breaks ties, so the order is that of a stable sort, without
    // the buffer one allocates.
    by_cpu.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    by_cpu
        .iter()
        .take(PROC_SNAPSHOT_TOP)
        .filter_map(|&(_, i)| procs.get(i))
        .map(|p| ProcRow {
            name: Arc::clone(&p.name),
            pid: p.pid,
            cpu_pct: p.cpu_pct,
            mem_bytes: p.mem_bytes,
            threads: p.threads,
            idle_wakeups_per_s: p.idle_wakeups_per_s,
            energy: p.energy,
        })
        .collect()
}

impl Engine {
    pub(super) fn on_processes(&mut self, ts: i64, procs: Vec<ProcessSample>) {
        let bucket = Tier::S10.bucket_start(ts);
        if bucket.is_some() && bucket != self.last_proc_bucket {
            self.last_proc_bucket = bucket;
            if let Some(store) = &self.sink.store {
                let rows = top_processes(&procs, &mut self.by_cpu);
                let r = store.write_proc_snapshot(self.host, ts, rows);
                self.store_result("process snapshot", r, ts);
            }
        }
        self.publish_processes(ts, procs);
    }

    pub(super) fn publish_processes(&self, ts: i64, procs: Vec<ProcessSample>) {
        self.sink
            .live
            .publish(BusMsg::Processes(Arc::new(ProcessBatch {
                ts_ms: ts,
                rows: procs,
                gpu_span_ms: self.proc_gpu_span_ms,
            })));
    }
}
