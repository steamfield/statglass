//! Reads the counts and description dictionaries NetworkStatistics hands to the
//! callbacks: the key constants and the values taken from them.

use std::ffi::{CStr, c_char};

use core_foundation_sys::base::{CFGetTypeID, CFTypeRef};
use core_foundation_sys::dictionary::{CFDictionaryGetValue, CFDictionaryRef};
use core_foundation_sys::number::{
    CFBooleanGetTypeID, CFBooleanGetValue, CFBooleanRef, CFNumberGetTypeID, CFNumberGetValue,
    CFNumberRef, kCFNumberSInt64Type,
};
use core_foundation_sys::string::{
    CFStringGetCString, CFStringGetTypeID, CFStringRef, kCFStringEncodingUTF8,
};

use super::ledger::{Counts, Owner};
use super::libproc;

/// A dictionary key: one of the framework's exported `CFStringRef` constants.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Key(pub(super) CFStringRef);

// SAFETY: the keys are immutable CFString constants owned by a framework that is never
// unloaded; CFString reads are thread-safe.
unsafe impl Send for Key {}
// SAFETY: as above.
unsafe impl Sync for Key {}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Keys {
    pub pid: Key,
    pub rx: Key,
    pub tx: Key,
    pub loopback: Key,
    /// `kNStatSrcKeyInterface` ("interface"): the flow's interface index.
    pub interface: Key,
    /// `kNStatSrcKeyUPID` ("uniqueProcessID") and `kNStatSrcKeyProcessName`
    /// ("processName"), in counts and description dictionaries alike on macOS 27. Only
    /// identity needs them, so a release without them keeps the rates: identities are
    /// then cached by pid and have no fallback name.
    pub upid: Option<Key>,
    pub name: Option<Key>,
}

/// The value for `key` in `dict`, unretained.
///
/// # Safety
///
/// `dict` is a valid CFDictionary for the duration of the call.
unsafe fn value(dict: CFDictionaryRef, key: Key) -> Option<CFTypeRef> {
    // SAFETY: valid dictionary per the caller; the key is a valid CFString.
    let v = unsafe { CFDictionaryGetValue(dict, key.0.cast()) };
    (!v.is_null()).then_some(v)
}

/// # Safety
///
/// As [`value`].
unsafe fn int(dict: CFDictionaryRef, key: Key) -> Option<i64> {
    // SAFETY: per the caller.
    let v = unsafe { value(dict, key)? };
    // SAFETY: `v` is a valid CF object borrowed from the dictionary.
    if unsafe { CFGetTypeID(v) } != unsafe { CFNumberGetTypeID() } {
        return None;
    }
    let mut out: i64 = 0;
    // SAFETY: `v` is a CFNumber; `out` is an i64 for the SInt64 conversion. A lossy
    // conversion still writes the value, which is fine for byte counters.
    unsafe { CFNumberGetValue(v as CFNumberRef, kCFNumberSInt64Type, (&raw mut out).cast()) };
    Some(out)
}

/// # Safety
///
/// As [`value`].
unsafe fn boolean(dict: CFDictionaryRef, key: Key) -> Option<bool> {
    // SAFETY: per the caller.
    let v = unsafe { value(dict, key)? };
    // SAFETY: `v` is a valid CF object borrowed from the dictionary.
    if unsafe { CFGetTypeID(v) } != unsafe { CFBooleanGetTypeID() } {
        return None;
    }
    // SAFETY: `v` is a CFBoolean.
    Some(unsafe { CFBooleanGetValue(v as CFBooleanRef) })
}

/// A string value, copied; `None` when missing, not a string or not UTF-8 in 256
/// bytes (process names are at most 32).
///
/// # Safety
///
/// As [`value`].
unsafe fn string(dict: CFDictionaryRef, key: Key) -> Option<String> {
    // SAFETY: per the caller.
    let v = unsafe { value(dict, key)? };
    // SAFETY: `v` is a valid CF object borrowed from the dictionary.
    if unsafe { CFGetTypeID(v) } != unsafe { CFStringGetTypeID() } {
        return None;
    }
    let mut buf = [0 as c_char; 256];
    // SAFETY: `v` is a CFString; `buf` has `buf.len()` writable bytes.
    let ok = unsafe {
        CFStringGetCString(
            v as CFStringRef,
            buf.as_mut_ptr(),
            buf.len() as _,
            kCFStringEncodingUTF8,
        )
    };
    if ok == 0 {
        return None;
    }
    // SAFETY: on success the buffer holds a NUL-terminated string.
    let s = unsafe { CStr::from_ptr(buf.as_ptr()) };
    s.to_str().ok().map(str::to_owned)
}

/// The owner's unique id, `0` when the dictionary has none.
///
/// # Safety
///
/// As [`value`].
unsafe fn upid(dict: CFDictionaryRef, keys: &Keys) -> u64 {
    // SAFETY: per the caller.
    keys.upid
        .and_then(|k| unsafe { int(dict, k) })
        .and_then(|v| u64::try_from(v).ok())
        .unwrap_or(0)
}

/// The app identity NetworkStatistics recorded for the flow (`processName`, through the
/// same aliases as [`libproc::identity_rule`]): the fallback when the process is gone
/// before its identity was resolved.
///
/// # Safety
///
/// `dict` is null or a valid CFDictionary for the duration of the call.
pub(crate) unsafe fn recorded_identity(dict: CFDictionaryRef, keys: &Keys) -> Option<String> {
    if dict.is_null() {
        return None;
    }
    // SAFETY: non-null and valid per the caller.
    let name = keys.name.and_then(|k| unsafe { string(dict, k) })?;
    libproc::identity_rule("", "", &name, None)
}

/// Reads a counts dictionary. `None` when the pid or a byte counter is missing or not a
/// number. The flow is counted when it is not flagged loopback (the framework includes
/// the interface-type flags that are true) and `reported` accepts its interface index; a
/// missing or zero index is not counted.
///
/// # Safety
///
/// `dict` is null or a valid CFDictionary for the duration of the call.
pub(crate) unsafe fn parse_counts(
    dict: CFDictionaryRef,
    keys: &Keys,
    reported: impl FnOnce(u32) -> bool,
) -> Option<Counts> {
    if dict.is_null() {
        return None;
    }
    // SAFETY: non-null and valid per the caller.
    unsafe {
        let pid = i32::try_from(int(dict, keys.pid)?).ok()?;
        let rx = u64::try_from(int(dict, keys.rx)?).ok()?;
        let tx = u64::try_from(int(dict, keys.tx)?).ok()?;
        let loopback = boolean(dict, keys.loopback).unwrap_or(false);
        let iface = int(dict, keys.interface)
            .and_then(|i| u32::try_from(i).ok())
            .filter(|&i| i > 0);
        Some(Counts {
            pid,
            upid: upid(dict, keys),
            rx,
            tx,
            counted: !loopback && iface.is_some_and(reported),
        })
    }
}

/// The owning pid and unique id from a description dictionary, when it names a pid.
///
/// # Safety
///
/// As [`parse_counts`].
pub(crate) unsafe fn parse_owner(dict: CFDictionaryRef, keys: &Keys) -> Option<Owner> {
    if dict.is_null() {
        return None;
    }
    // SAFETY: non-null and valid per the caller.
    let pid = i32::try_from(unsafe { int(dict, keys.pid)? }).ok()?;
    // SAFETY: as above.
    (pid > 0).then(|| Owner {
        pid,
        upid: unsafe { upid(dict, keys) },
    })
}
