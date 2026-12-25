//! Disk space queries on a remote source (D-117), and the sudo scan it can run beside its
//! agent (D-170).
use super::RemoteSource;
use crate::{RemoteError, Result};
use statglass_proto::{Answer, Query};
use statglass_schema::disk_space::{
    SpaceFile, SpaceReport, SpaceScanStatus, SpaceSubtree, SpaceTarget, SpaceVolume,
};

impl RemoteSource {
    pub async fn space_volumes(&self) -> Result<Vec<SpaceVolume>> {
        self.ask(Query::SpaceVolumes, |a| match a {
            Answer::SpaceVolumes(v) => Some(v),
            _ => None,
        })
        .await
    }

    pub async fn space_start(&self, volume: String) -> Result<SpaceScanStatus> {
        // A remote scan never enters protected locations (D-117), so none are asked for.
        let query = Query::SpaceStart {
            volume,
            include: Vec::new(),
        };
        self.ask(query, status).await
    }

    /// Scans `volume` as root in a session of its own, started through sudo (D-170).
    ///
    /// # Errors
    ///
    /// `Refused` when a scan is already running, when sudo says no, or when the scan was
    /// cancelled before the host answered; otherwise what [`SudoSpace::open`] returns.
    ///
    /// [`SudoSpace::open`]: crate::SudoSpace::open
    pub async fn space_start_sudo(&self, _volume: String) -> Result<SpaceScanStatus> {
        Err(RemoteError::Unsupported("not built yet".into()))
    }

    pub async fn space_status(&self) -> Result<SpaceScanStatus> {
        self.ask(Query::SpaceStatus, status).await
    }

    pub async fn space_cancel(&self) -> Result<()> {
        self.ask(Query::SpaceCancel, done).await
    }

    /// Drops the scan this session started there (the dashboard closed).
    pub async fn space_clear(&self) -> Result<()> {
        self.ask(Query::SpaceClear, done).await
    }

    pub async fn space_report(&self) -> Result<Option<SpaceReport>> {
        self.ask(Query::SpaceReport, |a| match a {
            Answer::SpaceReport(r) => Some(r.map(|r| *r)),
            _ => None,
        })
        .await
    }

    pub async fn space_subtree(&self, report: u32, node: Option<u32>) -> Result<SpaceSubtree> {
        self.ask(Query::SpaceSubtree { report, node }, |a| match a {
            Answer::SpaceSubtree(s) => Some(s),
            _ => None,
        })
        .await
    }

    pub async fn space_largest_files(&self, report: u32) -> Result<Vec<SpaceFile>> {
        self.ask(Query::SpaceLargestFiles { report }, |a| match a {
            Answer::SpaceFiles(f) => Some(f),
            _ => None,
        })
        .await
    }

    pub async fn space_path(&self, report: u32, target: SpaceTarget) -> Result<String> {
        self.ask(Query::SpacePath { report, target }, |a| match a {
            Answer::SpacePath(p) => Some(p),
            _ => None,
        })
        .await
    }
}

fn status(answer: Answer) -> Option<SpaceScanStatus> {
    match answer {
        Answer::SpaceStatus(s) => Some(s),
        _ => None,
    }
}

fn done(answer: Answer) -> Option<()> {
    matches!(answer, Answer::Done).then_some(())
}
