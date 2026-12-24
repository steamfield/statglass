//! What the menu bar shows (D-102): the combined item's bars and values, and the modules
//! with a status item of their own.

use serde::{Deserialize, Serialize};

use super::deserialize_with_defaults;
use crate::catalog::Module;

/// What the menu bar shows (D-102): bars and values in the combined item, and the modules
/// with a status item of their own. The three are independent; a module that is switched
/// off shows in none of them, and keeps its choices for when it comes back.
///
/// A group or field missing from the file takes its default, so a settings file written
/// before a readout existed still loads; a field from a newer build is ignored. The
/// fields are filled in by hand-written `Deserialize` impls rather than `#[serde(default)]`,
/// which would make every field optional in the generated TypeScript.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct MenuBarSettings {
    pub bars: BarSettings,
    pub readouts: ReadoutSettings,
    pub items: ItemSettings,
}

deserialize_with_defaults!(MenuBarSettings {
    bars: BarSettings,
    readouts: ReadoutSettings,
    items: ItemSettings,
});
deserialize_with_defaults!(BarSettings {
    cpu: bool,
    gpu: bool,
    memory: bool,
});
deserialize_with_defaults!(ReadoutSettings {
    cpu: bool,
    gpu: bool,
    memory: bool,
    temperature: bool,
    power: bool,
    network: bool,
    disk: bool,
    battery: bool,
});
deserialize_with_defaults!(ItemSettings {
    cpu: ItemMode,
    gpu: ItemMode,
    memory: ItemMode,
    power: ItemMode,
    network: ItemMode,
    disk: ItemMode,
    battery: ItemMode,
});

/// Which modules draw a bar in the combined item.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
pub struct BarSettings {
    pub cpu: bool,
    pub gpu: bool,
    pub memory: bool,
}

impl Default for BarSettings {
    fn default() -> Self {
        Self {
            cpu: true,
            gpu: true,
            memory: true,
        }
    }
}

impl BarSettings {
    /// The modules that can be a bar, in drawing order.
    pub const MODULES: [Module; 3] = [Module::Cpu, Module::Gpu, Module::Memory];

    pub fn get(&self, module: Module) -> bool {
        match module {
            Module::Cpu => self.cpu,
            Module::Gpu => self.gpu,
            Module::Memory => self.memory,
            _ => false,
        }
    }
}

/// A value the combined item prints after the bars, with its marker (D-102).
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, specta::Type,
)]
#[serde(rename_all = "snake_case")]
pub enum Readout {
    /// `cpu.total`.
    Cpu,
    /// `gpu.util`.
    Gpu,
    /// `mem.pressure`.
    Memory,
    /// `thermal.hottest`.
    Temperature,
    /// `power.system`.
    Power,
    /// `net.tx_total` over `net.rx_total`.
    Network,
    /// % used of the boot volume (`disk.used` / `disk.total`).
    Disk,
    /// `battery.charge`.
    Battery,
}

impl Readout {
    /// Every readout, in the order the menu bar draws them.
    pub const ALL: [Readout; 8] = [
        Readout::Cpu,
        Readout::Gpu,
        Readout::Memory,
        Readout::Temperature,
        Readout::Power,
        Readout::Network,
        Readout::Disk,
        Readout::Battery,
    ];

    /// The module whose series it shows. Temperature is `Sensors`, which the Power &
    /// Sensors settings entry switches.
    pub fn module(self) -> Module {
        match self {
            Readout::Cpu => Module::Cpu,
            Readout::Gpu => Module::Gpu,
            Readout::Memory => Module::Memory,
            Readout::Temperature => Module::Sensors,
            Readout::Power => Module::Power,
            Readout::Network => Module::Network,
            Readout::Disk => Module::Disk,
            Readout::Battery => Module::Battery,
        }
    }
}

/// Which readouts are on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
pub struct ReadoutSettings {
    pub cpu: bool,
    pub gpu: bool,
    pub memory: bool,
    pub temperature: bool,
    pub power: bool,
    pub network: bool,
    pub disk: bool,
    pub battery: bool,
}

impl Default for ReadoutSettings {
    fn default() -> Self {
        Self {
            cpu: false,
            gpu: false,
            memory: false,
            temperature: true,
            power: false,
            network: false,
            disk: false,
            battery: false,
        }
    }
}

impl ReadoutSettings {
    pub fn get(&self, r: Readout) -> bool {
        match r {
            Readout::Cpu => self.cpu,
            Readout::Gpu => self.gpu,
            Readout::Memory => self.memory,
            Readout::Temperature => self.temperature,
            Readout::Power => self.power,
            Readout::Network => self.network,
            Readout::Disk => self.disk,
            Readout::Battery => self.battery,
        }
    }
}

/// A module's status item of its own (D-080). Not every mode is offered for every
/// module; see [`ItemMode::allowed_for`].
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type,
)]
#[serde(rename_all = "snake_case")]
pub enum ItemMode {
    #[default]
    Off,
    /// The labelled value: percent, watts, or the read + write or total network rate.
    Value,
    /// The module's graph: CPU sparkline, GPU history bars, memory fill gauge, network
    /// up and down rates.
    Graph,
    /// CPU per-core load, P cores then E cores (CPU only).
    Cores,
}

impl ItemMode {
    /// The options the Settings select offers for `module`.
    pub fn allowed_for(module: Module) -> &'static [ItemMode] {
        use ItemMode::*;
        match module {
            Module::Cpu => &[Off, Value, Graph, Cores],
            Module::Gpu | Module::Memory | Module::Network => &[Off, Value, Graph],
            Module::Power | Module::Sensors | Module::Disk | Module::Battery => &[Off, Value],
            // No menu-bar item (D-116).
            Module::Containers | Module::Unknown => &[],
        }
    }
}

/// Each settings module's own item; `Off` by default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct ItemSettings {
    pub cpu: ItemMode,
    pub gpu: ItemMode,
    pub memory: ItemMode,
    pub power: ItemMode,
    pub network: ItemMode,
    pub disk: ItemMode,
    pub battery: ItemMode,
}

impl ItemSettings {
    /// `module`'s item; `Sensors` reads the Power & Sensors entry.
    pub fn get(&self, module: Module) -> ItemMode {
        match module {
            Module::Cpu => self.cpu,
            Module::Gpu => self.gpu,
            Module::Memory => self.memory,
            Module::Power | Module::Sensors => self.power,
            Module::Network => self.network,
            Module::Disk => self.disk,
            Module::Battery => self.battery,
            Module::Containers | Module::Unknown => ItemMode::Off,
        }
    }

    pub fn get_mut(&mut self, module: Module) -> Option<&mut ItemMode> {
        match module {
            Module::Cpu => Some(&mut self.cpu),
            Module::Gpu => Some(&mut self.gpu),
            Module::Memory => Some(&mut self.memory),
            Module::Power => Some(&mut self.power),
            Module::Network => Some(&mut self.network),
            Module::Disk => Some(&mut self.disk),
            Module::Battery => Some(&mut self.battery),
            Module::Sensors | Module::Containers | Module::Unknown => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn item_modes_are_offered_per_module() {
        use ItemMode::*;
        assert_eq!(
            ItemMode::allowed_for(Module::Cpu),
            [Off, Value, Graph, Cores]
        );
        for m in [Module::Gpu, Module::Memory, Module::Network] {
            assert_eq!(ItemMode::allowed_for(m), [Off, Value, Graph]);
        }
        for m in [Module::Power, Module::Disk, Module::Battery] {
            assert_eq!(ItemMode::allowed_for(m), [Off, Value]);
        }
        assert_eq!(serde_json::to_string(&Cores).unwrap(), r#""cores""#);
    }

    #[test]
    fn readouts_map_to_their_modules_in_drawing_order() {
        let modules: Vec<Module> = Readout::ALL.into_iter().map(Readout::module).collect();
        assert_eq!(
            modules,
            [
                Module::Cpu,
                Module::Gpu,
                Module::Memory,
                Module::Sensors,
                Module::Power,
                Module::Network,
                Module::Disk,
                Module::Battery,
            ]
        );
        assert_eq!(
            serde_json::to_string(&Readout::Temperature).unwrap(),
            r#""temperature""#
        );
    }
}
