//! One bounded list from the already connected local engine, never a runtime probe.
use super::{DockerHandle, DockerSnapshot, DockerStatus, LockExt};
use statglass_collect::docker::PublishedPort;
use std::net::IpAddr;

pub struct PortInventory {
    snapshot: DockerSnapshot,
    ports: Vec<PublishedPort>,
}

impl DockerHandle {
    pub async fn listener_ports(&self) -> Option<PortInventory> {
        let before = self.snapshot();
        let engine = before.engine.as_ref()?;
        if before.status != DockerStatus::Connected || !before.aggregate.inventory_complete {
            return None;
        }
        let adapter = self
            .inner
            .lock_ok()
            .adapter
            .clone()
            .filter(|a| a.engine.id == engine.id)?;
        let ports = match adapter.publications().await {
            Ok(rows) => rows,
            Err(error) => {
                tracing::debug!(%error,"Docker port inventory unavailable");
                return None;
            }
        };
        let snapshot = self.snapshot();
        if snapshot.status != DockerStatus::Connected
            || snapshot.generation != before.generation
            || snapshot.engine.as_ref()?.id != engine.id
            || !snapshot.aggregate.inventory_complete
            || snapshot.population_revision != before.population_revision
        {
            return None;
        }
        Some(PortInventory { snapshot, ports })
    }
}

fn unique(ports: &[PublishedPort], address: IpAddr, port: u16) -> Option<&PublishedPort> {
    let first = ports
        .iter()
        .find(|p| p.host == port && p.address == address)?;
    let mut candidates = ports.iter().filter(|p| {
        p.host == port
            && (p.address == address || p.address.is_unspecified() || address.is_unspecified())
    });
    candidates
        .all(|p| p.container == first.container && p.private == first.private)
        .then_some(first)
}

impl PortInventory {
    /// Engine, container, name and private port for an exact proxy binding.
    pub fn resolve(
        &self,
        process: &str,
        address: IpAddr,
        port: u16,
    ) -> Option<(&str, &str, &str, u16)> {
        let engine = self.snapshot.engine.as_ref()?;
        match (engine.runtime.as_str(), process) {
            ("Docker Desktop", "com.docker.backend" | "com.docker.back")
            | ("OrbStack", "OrbStack" | "OrbStack Helper" | "orb") => {}
            _ => return None,
        }
        let binding = unique(&self.ports, address, port)?;
        let c = self
            .snapshot
            .containers
            .iter()
            .find(|c| c.engine_id == engine.id && c.id == binding.container)?;
        Some((&engine.id, &c.id, &c.name, binding.private))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_unique_bind_required() {
        let ip = "127.0.0.1".parse().unwrap();
        let mut ports = vec![PublishedPort {
            container: "db".into(),
            address: ip,
            host: 15432,
            private: 5432,
        }];
        assert_eq!(unique(&ports, ip, 15432), ports.first());
        assert_eq!(unique(&ports, ip, 5432), None);
        ports.push(PublishedPort {
            container: "other".into(),
            address: "::".parse().unwrap(),
            host: 15432,
            private: 5432,
        });
        assert_eq!(unique(&ports, ip, 15432), None);
    }

    #[test]
    fn dual_stack_bind_order_does_not_matter() {
        let ip = "0.0.0.0".parse().unwrap();
        let mut ports = [ip, "::".parse().unwrap()].map(|address| PublishedPort {
            container: "one".into(),
            address,
            host: 3000,
            private: 80,
        });
        assert_eq!(unique(&ports, ip, 3000), Some(&ports[0]));
        ports.reverse();
        assert_eq!(unique(&ports, ip, 3000), Some(&ports[1]));
    }
}
