//! What a session does with each message, bus event and finished answer, and the state it
//! keeps between them.

use std::{sync::Arc, time::Duration};

use statglass_engine::{BusMsg, LiveHub, Recv};
use statglass_proto::{Message, RemoteInterest};
use tokio::io::AsyncWrite;

use super::{
    ServerProvider, Turn,
    history_lane::{HistoryAsk, HistoryLane},
    live::{ProcessPacing, send_frame, summary_message},
};
use crate::{RemoteError, Result, SessionScope, answering::Answering, codec};

/// A viewer's session past its handshake.
pub(super) struct Connection<W> {
    pub(super) answering: Answering,
    pub(super) history: HistoryLane,
    pub(super) provider: Arc<dyn ServerProvider>,
    pub(super) hub: LiveHub,
    pub(super) headline: &'static [&'static str],
    pub(super) writer: W,
    pub(super) session: u64,
    pub(super) scope: SessionScope,
    pub(super) interest: RemoteInterest,
    pub(super) last_layout: Option<u32>,
    pub(super) processes: ProcessPacing,
}

impl<W: AsyncWrite + Unpin> Connection<W> {
    /// Acts on one turn. An error ends the session.
    pub(super) async fn take(&mut self, turn: Turn) -> Result<()> {
        match turn {
            Turn::Incoming(incoming) => self.incoming(incoming).await,
            Turn::Event(event) => self.event(event).await,
            Turn::Answer(frame) => {
                self.answering.finished();
                codec::write_frame(&mut self.writer, &frame).await
            }
            Turn::History(reply) => codec::write_frame(&mut self.writer, &reply?).await,
            Turn::Summary => self.summary().await,
            Turn::Processes => self.processes.write_held(&mut self.writer).await,
        }
    }

    async fn incoming(&mut self, incoming: Option<Result<Message>>) -> Result<()> {
        let message = incoming.ok_or_else(|| RemoteError::Transport("peer closed".into()))??;
        match message {
            Message::Interest(next) => {
                self.set_interest(next);
                self.send_status().await?;
                if self.interest.detail
                    && let Some(frame) = self.hub.latest_frame()
                {
                    send_frame(&mut self.writer, &frame, &mut self.last_layout).await?;
                }
            }
            Message::Subscribe { tiers } => self.set_interest(RemoteInterest {
                detail: tiers.contains(&statglass_proto::LiveTier::Live1s),
                ..self.interest.clone()
            }),
            Message::Unsubscribe => self.set_interest(RemoteInterest::default()),
            Message::Ping { nonce, t0_ms } => {
                let t_remote_ms = statglass_engine::wall_ms();
                let pong = Message::Pong {
                    nonce,
                    t0_ms,
                    t_remote_ms,
                };
                codec::write(&mut self.writer, &pong).await?;
            }
            Message::SyncRequest(request) => self.history.ask(HistoryAsk::Sync(request))?,
            Message::RecentRequest { from_ms, to_ms } => {
                self.history.ask(HistoryAsk::Recent { from_ms, to_ms })?;
            }
            Message::Request { id, query } => self.request(id, query).await?,
            Message::Unknown => {}
            _ => {
                return Err(RemoteError::Protocol(
                    "unexpected controller message".into(),
                ));
            }
        }
        Ok(())
    }

    fn set_interest(&mut self, next: RemoteInterest) {
        if next.process_period_ms.is_none() {
            self.processes.discard();
        }
        self.interest = next;
        self.provider
            .set_interest(self.session, self.interest.clone());
    }

    async fn send_status(&mut self) -> Result<()> {
        let status = Message::SourceStatus(self.provider.status());
        codec::write(&mut self.writer, &status).await
    }

    /// Answers off the session loop, so a slow query never holds back live frames.
    async fn request(&mut self, id: u32, query: statglass_proto::Query) -> Result<()> {
        if !self.scope.allows(&query) {
            return codec::write(
                &mut self.writer,
                &Message::Reply {
                    id,
                    answer: statglass_proto::Answer::Error {
                        code: statglass_proto::ErrorCode::Unsupported,
                        message: "query unavailable in a restricted session".into(),
                    },
                },
            )
            .await;
        }
        match self.answering.start(id, query) {
            Some(busy) => codec::write(&mut self.writer, &busy).await,
            None => Ok(()),
        }
    }

    async fn event(&mut self, event: Recv) -> Result<()> {
        match event {
            Recv::Msg(BusMsg::Frame(frame)) if self.interest.detail => {
                send_frame(&mut self.writer, &frame, &mut self.last_layout).await
            }
            Recv::Msg(BusMsg::Caps(caps)) => {
                let changed = Message::CapabilitiesChanged((*caps).clone());
                codec::write(&mut self.writer, &changed).await
            }
            Recv::Msg(BusMsg::Status(_)) => self.send_status().await,
            Recv::Msg(BusMsg::Processes(batch)) => {
                if let Some(period_ms) = self.interest.process_period_ms {
                    let period = Duration::from_millis(u64::from(period_ms));
                    self.processes.offer(batch, period);
                }
                Ok(())
            }
            Recv::Msg(_) => Ok(()),
            Recv::Lagged(missed) => self.catch_up(missed).await,
            Recv::Closed => Err(RemoteError::Transport("engine stopped".into())),
        }
    }

    /// Resends the state whose changes may be among the `missed` messages. Frames need
    /// nothing: the bus still holds the newest in order, and sending the latest one here
    /// would put it ahead of older ones.
    async fn catch_up(&mut self, missed: u64) -> Result<()> {
        tracing::info!(
            session = self.session,
            missed,
            "remote viewer fell behind the live stream"
        );
        self.send_status().await?;
        let capabilities = self.provider.hello().capabilities;
        codec::write(
            &mut self.writer,
            &Message::CapabilitiesChanged(capabilities),
        )
        .await
    }

    async fn summary(&mut self) -> Result<()> {
        let Some(frame) = self.hub.latest_frame() else {
            return Ok(());
        };
        codec::write(&mut self.writer, &summary_message(self.headline, &frame)).await
    }
}
