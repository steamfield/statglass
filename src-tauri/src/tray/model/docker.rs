//! The Containers status item: how many containers run, of how many.

use statglass_schema::docker::{DockerAggregate, DockerStatus};

use super::{DASH, ItemKey, Labeled, TrayContent, TrayFrame, TrayItem};

/// The optional count consumes the worker's inventory/coverage, never a tray collector.
pub fn docker_item(status: &DockerStatus, aggregate: &DockerAggregate, scale: u32) -> TrayItem {
    let (text, accessibility) = if *status == DockerStatus::Connected {
        (
            format!(
                "{}/{}{}",
                aggregate.running,
                aggregate.total,
                if aggregate.partial { "*" } else { "" }
            ),
            format!(
                "Containers, {} running of {} total{}",
                aggregate.running,
                aggregate.total,
                if aggregate.partial {
                    ", partial monitored population"
                } else {
                    ""
                }
            ),
        )
    } else {
        let state = match status {
            DockerStatus::Disabled => "monitoring off",
            DockerStatus::Connecting => "connecting",
            DockerStatus::IdleSuspended => "paused · no running containers",
            DockerStatus::Paused => "paused",
            DockerStatus::Unavailable => "engine unavailable",
            DockerStatus::PermissionDenied => "socket permission denied",
            DockerStatus::Incompatible => "incompatible API",
            DockerStatus::Connected => "connected",
        };
        (DASH.to_owned(), format!("Containers, {state}"))
    };
    let mut frame = TrayFrame::empty(scale);
    frame.values.push(Labeled { label: "CTR", text });
    TrayItem {
        key: ItemKey::Docker,
        content: TrayContent {
            frame,
            accessibility,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use statglass_schema::docker::{DockerAggregate, DockerStatus};
    #[test]
    fn count_distinguishes_partial_inventory_and_unavailable_data() {
        let aggregate = DockerAggregate {
            running: 150,
            total: 200,
            partial: true,
            ..Default::default()
        };
        let item = docker_item(&DockerStatus::Connected, &aggregate, 2);
        assert_eq!(item.content.frame.values[0].text, "150/200*");
        assert!(
            item.content
                .accessibility
                .contains("partial monitored population")
        );
        let unavailable = docker_item(&DockerStatus::Unavailable, &aggregate, 2);
        assert_eq!(unavailable.content.frame.values[0].text, DASH);
        assert!(
            unavailable
                .content
                .accessibility
                .contains("engine unavailable")
        );
    }
}
