//! Small running-container queries that need no inspection.
use super::{DockerAdapter, DockerError, ListContainersOptions, bounded, finite, valid_id};
use std::{collections::HashMap, sync::Arc};
impl DockerAdapter {
    /// Idle probe: one bounded list request, no inspection or stats.
    pub async fn has_running_containers(&self) -> Result<bool, DockerError> {
        let list = finite(self.client.list_containers(Some(ListContainersOptions {
            all: false,
            limit: Some(1),
            filters: Some(std::collections::HashMap::from([(
                "status".into(),
                vec!["running".into()],
            )])),
            ..Default::default()
        })))
        .await?;
        Ok(!list.is_empty())
    }
    /// Running containers' names by full id (cgroup labels, D-116), one list request.
    pub async fn running_names(&self) -> Result<HashMap<String, Arc<str>>, DockerError> {
        let _permit = self.permits.try_acquire().map_err(|_| DockerError::Busy)?;
        let list = finite(self.client.list_containers(Some(ListContainersOptions {
            all: false,
            limit: Some(4096),
            ..Default::default()
        })))
        .await?;
        Ok(list
            .into_iter()
            .filter_map(|c| {
                let id = c.id.filter(|id| valid_id(id))?;
                let name = bounded(c.names?.into_iter().next()?.trim_start_matches('/'), 512);
                (!name.is_empty()).then(|| (id, Arc::from(name)))
            })
            .collect())
    }
}
