//! Disk space queries on a remote source (D-117), each sent to the host's agent or to the
//! sudo scan the source can run beside it (D-170). `sudo_slot` keeps that scan's state;
//! its lock is never held while anything here waits.
use super::RemoteSource;
use super::sudo_slot::{ConnectingGuard, SudoStart, already_running, cancelled};
use crate::{RemoteError, Result, SudoSpace};
use statglass_proto::{Answer, Query};
use statglass_schema::disk_space::{
    SUDO_REPORT_IDS, SpaceFile, SpacePhase, SpaceReport, SpaceScanStatus, SpaceSubtree,
    SpaceTarget, SpaceVolume,
};
use statglass_schema::lock::LockExt;
use std::sync::Arc;

impl RemoteSource {
    /// The volumes the host's agent can scan.
    ///
    /// # Errors
    ///
    /// The host's refusal, or why it couldn't be asked.
    pub async fn space_volumes(&self) -> Result<Vec<SpaceVolume>> {
        self.ask(Query::SpaceVolumes, |a| match a {
            Answer::SpaceVolumes(v) => Some(v),
            _ => None,
        })
        .await
    }

    /// Scans `volume` with the host's agent. Ends the sudo scan and drops its report, even
    /// when the agent can't be reached.
    ///
    /// # Errors
    ///
    /// The agent's refusal, or why it couldn't be asked.
    pub async fn space_start(&self, volume: String) -> Result<SpaceScanStatus> {
        self.sudo.lock_ok().end();
        self.ask(start_query(volume), status).await
    }

    /// Scans `volume` as root in a session of its own, started through sudo (D-170). A
    /// session that is still open is used again.
    ///
    /// # Errors
    ///
    /// `Refused` when a scan is already running, when sudo says no, or when the scan was
    /// cancelled before the host answered; what asking the agent for its status returns;
    /// otherwise what [`SudoSpace::open`] or the root scan itself returns.
    pub async fn space_start_sudo(&self, volume: String) -> Result<SpaceScanStatus> {
        let SudoStart {
            session,
            generation,
            mut passed,
        } = self.sudo.lock_ok().begin_start()?;
        let scan = async {
            match session {
                Some(session) => self.scan_in_open_session(&session, volume).await,
                None => self.scan_in_new_session(generation, volume).await,
            }
        };
        tokio::select! {
            // An unwanted start must not take one more step, whatever has just arrived.
            biased;
            _ = passed.changed() => Err(cancelled()),
            started = scan => started,
        }
    }

    /// The sudo scan's status, or how it ended, until the next start or clear; otherwise
    /// the agent's.
    ///
    /// # Errors
    ///
    /// The host's refusal, or why it couldn't be asked. A lost session is a
    /// `Failed` status, not an error.
    pub async fn space_status(&self) -> Result<SpaceScanStatus> {
        if let Some(session) = self.sudo_session()
            && let Some(status) = self.sudo_status(&session).await?
        {
            return Ok(status);
        }
        let ended = self.sudo.lock_ok().ended_status(&self.record.display_name);
        match ended {
            Some(status) => Ok(status),
            None => self.ask(Query::SpaceStatus, status).await,
        }
    }

    /// Stops the scan that is running, or a sudo start that is still connecting. A
    /// finished report stays.
    ///
    /// # Errors
    ///
    /// Why the host couldn't be asked.
    pub async fn space_cancel(&self) -> Result<()> {
        if self.sudo.lock_ok().abandon_connecting() {
            return Ok(());
        }
        let Some(session) = self.sudo_session() else {
            return self.ask(Query::SpaceCancel, done).await;
        };
        // A session that has ended took its scan with it, and the status says so.
        self.ask_sudo(&session, Query::SpaceCancel, done).await?;
        self.sudo_status(&session).await?;
        Ok(())
    }

    /// Drops the scans this source started there (the dashboard closed). The sudo scan ends
    /// even when the agent can't be reached.
    ///
    /// # Errors
    ///
    /// Why the agent couldn't be asked.
    pub async fn space_clear(&self) -> Result<()> {
        self.sudo.lock_ok().end();
        self.ask(Query::SpaceClear, done).await
    }

    /// The sudo scan's report if it has one, otherwise the agent's.
    ///
    /// # Errors
    ///
    /// The host's refusal, or why it couldn't be asked.
    pub async fn space_report(&self) -> Result<Option<SpaceReport>> {
        if let Some(session) = self.sudo_session()
            && let Some(Some(report)) = self.ask_sudo(&session, Query::SpaceReport, report).await?
        {
            return Ok(Some(report));
        }
        self.ask(Query::SpaceReport, report).await
    }

    /// A folder of `report`, or its top level without a `node`.
    ///
    /// # Errors
    ///
    /// `Refused` when a sudo report is gone with its session; otherwise the host's refusal, or
    /// why it couldn't be asked.
    pub async fn space_subtree(&self, report: u32, node: Option<u32>) -> Result<SpaceSubtree> {
        self.read_report(report, Query::SpaceSubtree { report, node }, |a| match a {
            Answer::SpaceSubtree(s) => Some(s),
            _ => None,
        })
        .await
    }

    /// The largest files `report` lists.
    ///
    /// # Errors
    ///
    /// `Refused` when a sudo report is gone with its session; otherwise the host's refusal, or
    /// why it couldn't be asked.
    pub async fn space_largest_files(&self, report: u32) -> Result<Vec<SpaceFile>> {
        self.read_report(report, Query::SpaceLargestFiles { report }, |a| match a {
            Answer::SpaceFiles(f) => Some(f),
            _ => None,
        })
        .await
    }

    /// The path of an entry of `report`, as the host shows it.
    ///
    /// # Errors
    ///
    /// `Refused` when a sudo report is gone with its session; otherwise the host's refusal, or
    /// why it couldn't be asked.
    pub async fn space_path(&self, report: u32, target: SpaceTarget) -> Result<String> {
        self.read_report(report, Query::SpacePath { report, target }, |a| match a {
            Answer::SpacePath(p) => Some(p),
            _ => None,
        })
        .await
    }

    /// Opens a session, scans `volume` in it and keeps it. Any failure drops the session.
    async fn scan_in_new_session(
        &self,
        generation: u64,
        volume: String,
    ) -> Result<SpaceScanStatus> {
        let _connecting = ConnectingGuard {
            slot: &self.sudo,
            generation,
        };
        self.refuse_while_agent_scans().await?;
        let session =
            SudoSpace::open(&*self.dialer, &self.endpoint, self.local, self.record.id).await?;
        let started = session.ask(start_query(volume.clone()), status).await?;
        self.sudo.lock_ok().opened(generation, session, volume)?;
        Ok(started)
    }

    /// Scans `volume` in the session an earlier sudo scan opened.
    async fn scan_in_open_session(
        &self,
        session: &Arc<SudoSpace>,
        volume: String,
    ) -> Result<SpaceScanStatus> {
        self.refuse_while_agent_scans().await?;
        let started = self
            .ask_sudo(session, start_query(volume.clone()), status)
            .await?;
        let mut slot = self.sudo.lock_ok();
        let started = started.ok_or_else(|| slot.missing_report(&self.record.display_name))?;
        slot.scans(session, volume);
        Ok(started)
    }

    /// Asks `session` for its status, and ends it once its scan has stopped with nothing to
    /// read: no root process stays for a scan that was cancelled or failed. `None` means the
    /// session was lost.
    async fn sudo_status(&self, session: &Arc<SudoSpace>) -> Result<Option<SpaceScanStatus>> {
        let Some(status) = self.ask_sudo(session, Query::SpaceStatus, status).await? else {
            return Ok(None);
        };
        if matches!(status.phase, SpacePhase::Cancelled | SpacePhase::Failed)
            && let Some(None) = self.ask_sudo(session, Query::SpaceReport, report).await?
        {
            self.sudo
                .lock_ok()
                .finish_without_report(session, status.clone());
        }
        Ok(Some(status))
    }

    async fn refuse_while_agent_scans(&self) -> Result<()> {
        let agent = self.ask(Query::SpaceStatus, status).await?;
        if agent.phase == SpacePhase::Scanning {
            return Err(already_running());
        }
        Ok(())
    }

    /// Asks whichever scan made `report` something about it.
    async fn read_report<T>(
        &self,
        report: u32,
        query: Query,
        pick: impl FnOnce(Answer) -> Option<T>,
    ) -> Result<T> {
        if report < SUDO_REPORT_IDS {
            return self.ask(query, pick).await;
        }
        if let Some(session) = self.sudo_session()
            && let Some(answer) = self.ask_sudo(&session, query, pick).await?
        {
            return Ok(answer);
        }
        Err(self
            .sudo
            .lock_ok()
            .missing_report(&self.record.display_name))
    }

    fn sudo_session(&self) -> Option<Arc<SudoSpace>> {
        self.sudo.lock_ok().session()
    }

    /// Asks the sudo `session`. `None` means it has ended, which the slot then remembers.
    async fn ask_sudo<T>(
        &self,
        session: &Arc<SudoSpace>,
        query: Query,
        pick: impl FnOnce(Answer) -> Option<T>,
    ) -> Result<Option<T>> {
        match session.ask(query, pick).await {
            Err(RemoteError::Transport(_)) => {
                self.sudo.lock_ok().lose(session);
                Ok(None)
            }
            answered => answered.map(Some),
        }
    }
}

fn start_query(volume: String) -> Query {
    // A remote scan never enters protected locations (D-117), so none are asked for.
    Query::SpaceStart {
        volume,
        include: Vec::new(),
    }
}

fn status(answer: Answer) -> Option<SpaceScanStatus> {
    match answer {
        Answer::SpaceStatus(s) => Some(s),
        _ => None,
    }
}

fn report(answer: Answer) -> Option<Option<SpaceReport>> {
    match answer {
        Answer::SpaceReport(r) => Some(r.map(|r| *r)),
        _ => None,
    }
}

fn done(answer: Answer) -> Option<()> {
    matches!(answer, Answer::Done).then_some(())
}
