//! Sync pages: rows, gaps and events after a cursor, bounded by count and by estimated
//! wire size, so a small page costs a small read.

use statglass_schema::{Cursor, HostId, SyncKinds, Tier};

use super::Reader;
use crate::error::Result;
use crate::types::{CursorRead, PageLimit};

impl Reader {
    /// As [`Reader::read_after_since`], stopping before the page's estimated encoded size
    /// passes `limit.max_bytes`. A page holds at least one item when one exists.
    pub fn read_page(
        &mut self,
        _host: HostId,
        _tier: Tier,
        _after: Option<Cursor>,
        _limit: PageLimit,
        _kinds: SyncKinds,
        _from_ms: Option<i64>,
    ) -> Result<CursorRead> {
        unimplemented!("phase 1 lane a")
    }
}
