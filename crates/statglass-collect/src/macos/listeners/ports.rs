//! Native TCP binding identity, including fields the public projection cannot represent.
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) struct Binding {
    pub port: u16,
    pub address: Option<IpAddr>,
    family: i32,
    scope: u16,
}

impl Binding {
    /// Offsets from clang's socket_fdinfo layout in the macOS SDK. The IPv4
    /// address occupies the last four bytes of insi_laddr. Only the interface
    /// index is host order. Keep unknown families out of endpoint actions.
    pub fn decode(port: u16, info: &[u8; 792]) -> Self {
        let family = i32::from_ne_bytes(std::array::from_fn(|i| info[184 + i]));
        let mut scope = 0;
        let address = match family {
            libc::AF_INET => Some(IpAddr::V4(Ipv4Addr::from(std::array::from_fn::<_, 4, _>(
                |i| info[324 + i],
            )))),
            libc::AF_INET6 => {
                scope = u16::from_ne_bytes([info[340], info[341]]);
                Some(IpAddr::V6(Ipv6Addr::from(std::array::from_fn::<_, 16, _>(
                    |i| info[312 + i],
                ))))
            }
            _ => None,
        };
        Self {
            port,
            address,
            family,
            scope,
        }
    }
}
