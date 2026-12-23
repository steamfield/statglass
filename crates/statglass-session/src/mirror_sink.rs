//! What a remote session needs from the controller's storage for one host: where sync
//! resumes, where pages and recent snapshots go, and the history its live ring refills
//! from. [`crate::Mirror`] is the SQLite implementation.
use crate::MirrorError;
use statglass_proto::{SyncPage, WireBucket, WireLayout};
use statglass_schema::{Cursor, SyncKinds, Tier};

/// Each sink owns its isolated mirror and reset generation. Methods must reject
/// writes after that mirror was detached/reset. Failed sync never stops live metrics.
pub trait MirrorSink: Send + Sync + 'static {
    fn cursor(
        &self,
        tier: Tier,
        epoch: uuid::Uuid,
        kinds: SyncKinds,
    ) -> std::result::Result<Option<Cursor>, MirrorError>;
    /// Durable S10 end, on the remote clock; recent replies never advance it.
    fn recent_watermark(&self) -> std::result::Result<Option<i64>, MirrorError> {
        Ok(None)
    }
    fn ingest(&self, page: SyncPage, kinds: SyncKinds) -> std::result::Result<(), MirrorError>;
    /// Accepts a transient snapshot after [`Self::cursor`] establishes its remote epoch.
    fn recent(
        &self,
        _epoch: uuid::Uuid,
        _tier: Tier,
        _complete_to_ms: i64,
        _layouts: Vec<WireLayout>,
        _rows: Vec<WireBucket>,
    ) -> std::result::Result<(), MirrorError> {
        Ok(())
    }
    /// Takes a page of the newest hour's 10 s rows, ahead of the durable cursor. Held in
    /// memory only and never advances a cursor. Pages of one head arrive in order; `first`
    /// starts a new head and drops the old one.
    fn head(&self, _page: SyncPage, _first: bool) -> std::result::Result<(), MirrorError> {
        Ok(())
    }
    fn truncated(
        &self,
        _tier: Tier,
        _epoch: uuid::Uuid,
        _earliest_ms: i64,
    ) -> std::result::Result<(), MirrorError> {
        Ok(())
    }
    fn enforce_budget(&self, _now_ms: i64) -> std::result::Result<(), MirrorError> {
        Ok(())
    }
    fn prune(&self, _now_ms: i64) -> std::result::Result<(), MirrorError> {
        Ok(())
    }
    /// The live ring's hour of history ending at `now_ms`, durable rows merged with the
    /// recent snapshot ([`statglass_engine::ring_history_query`]); `None` when unreadable.
    fn ring_history(&self, _now_ms: i64) -> Option<statglass_store::HistoryResult> {
        None
    }
    /// The tiers a session syncs into this sink, finest first.
    fn sync_tiers(&self) -> &[Tier] {
        &[Tier::S10, Tier::M1, Tier::M15]
    }
    fn history_floor(&self, tier: Tier, now_ms: i64) -> i64 {
        now_ms.saturating_sub(match tier {
            Tier::S10 => 86_400_000,
            Tier::M1 => 604_800_000,
            _ => 2_592_000_000,
        })
    }
}
