//! On-demand publication evidence. Exposed ports without a host bind are not listeners.
use super::{DockerAdapter, DockerError, ListContainersOptions, finite, valid_id};
use bollard::models::{Port, PortTypeEnum};
use std::net::IpAddr;

#[derive(Debug, PartialEq)]
pub struct PublishedPort {
    pub container: String,
    pub address: IpAddr,
    pub host: u16,
    pub private: u16,
}

fn publication(id: &str, port: Port) -> Result<Option<PublishedPort>, DockerError> {
    let Some(host) = port.public_port else {
        return Ok(None);
    };
    match port.typ {
        Some(PortTypeEnum::TCP) => {}
        Some(PortTypeEnum::UDP | PortTypeEnum::SCTP) => return Ok(None),
        _ => return Err(DockerError::Invalid),
    }
    let address = port
        .ip
        .and_then(|ip| ip.parse().ok())
        .ok_or(DockerError::Invalid)?;
    Ok(Some(PublishedPort {
        container: id.into(),
        address,
        host,
        private: port.private_port,
    }))
}

impl DockerAdapter {
    pub async fn publications(&self) -> Result<Vec<PublishedPort>, DockerError> {
        let _permit = self
            .detail_permits
            .try_acquire()
            .map_err(|_| DockerError::Busy)?;
        let list = finite(self.client.list_containers(Some(ListContainersOptions {
            all: false,
            limit: Some(10001),
            ..Default::default()
        })))
        .await?;
        if list.len() > 10_000 {
            return Err(DockerError::Invalid);
        }
        let mut rows = Vec::new();
        for c in list {
            let id = c.id.filter(|id| valid_id(id)).ok_or(DockerError::Invalid)?;
            for p in c.ports.unwrap_or_default() {
                if let Some(binding) = publication(&id, p)? {
                    if rows.len() >= 16384 {
                        return Err(DockerError::Invalid);
                    }
                    rows.push(binding);
                }
            }
        }
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_published_tcp_is_evidence() {
        let port = Port {
            ip: Some("127.0.0.1".into()),
            private_port: 5432,
            public_port: Some(15432),
            typ: Some(PortTypeEnum::TCP),
        };
        assert_eq!(
            publication("a", port.clone()).unwrap(),
            Some(PublishedPort {
                container: "a".into(),
                address: "127.0.0.1".parse().unwrap(),
                host: 15432,
                private: 5432
            })
        );
        assert_eq!(
            publication(
                "a",
                Port {
                    public_port: None,
                    ..port.clone()
                }
            )
            .unwrap(),
            None
        );
        assert_eq!(
            publication(
                "a",
                Port {
                    typ: Some(PortTypeEnum::UDP),
                    ..port
                }
            )
            .unwrap(),
            None
        );
    }
}
