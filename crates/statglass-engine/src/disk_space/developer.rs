//! Local-only report projections. Never persisted or included in remote reports.
use super::{SpaceError, SpaceService};
use std::path::PathBuf;

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct DeveloperFolder {
    pub handle: u32,
    pub path: String,
    pub bytes: f64,
    pub dependencies: bool,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct DeveloperLocation {
    pub path: String,
    pub checkout: bool,
    pub builds: f64,
    pub dependencies: f64,
    pub previous_bytes: Option<f64>,
    pub complete: bool,
    pub folders: Vec<DeveloperFolder>,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct DeveloperFiles {
    pub rows: Vec<DeveloperLocation>,
    pub previous_ms: Option<f64>,
    pub partial: bool,
    pub truncated: bool,
    pub shared_excluded: bool,
}

/// A location in the retained tree. None selects the volume root.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct SpaceLocation {
    pub node: Option<u32>,
    pub exact: bool,
    pub previous_bytes: Option<f64>,
    pub previous_ms: Option<f64>,
    pub current_bytes: Option<f64>,
}

impl SpaceService {
    pub fn developer_files(&self, _report: u32) -> Result<DeveloperFiles, SpaceError> {
        Err(SpaceError::NotFound)
    }

    pub fn developer_folder(&self, _report: u32, _handle: u32) -> Result<PathBuf, SpaceError> {
        Err(SpaceError::NotFound)
    }

    pub fn locate(
        &self,
        _report: u32,
        _parts: &[String],
        _largest: Option<u32>,
    ) -> Result<SpaceLocation, SpaceError> {
        Err(SpaceError::NotFound)
    }

    pub fn forget_comparison(&self) {}
}
