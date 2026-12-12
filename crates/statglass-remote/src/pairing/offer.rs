//! A pairing offer's state transitions, and the checks on what a phone sends.
use super::{Offer, PairOutcome, Phase};
use crate::device_keys::{DeviceKeys, DeviceKeysError, EcdsaP256Public};
use p256::elliptic_curve::Generate;
use statglass_proto::pairing::{CODE_ALPHABET, PairError, PairReply, PairStart};

impl Offer {
    pub(super) fn start(&mut self, req: &PairStart, attempt: [u8; 16]) -> PairReply {
        if let Some(accepted) = self.attempt {
            return if attempt == accepted {
                self.outcome(false).0
            } else if matches!(self.phase, Phase::Pending { .. }) {
                reject(PairError::Busy)
            } else {
                reject(PairError::Used)
            };
        }
        let Phase::Offered { pairing_key } = &self.phase else {
            return self.outcome(false).0;
        };
        let Ok(key) = validate_start(req) else {
            return reject(PairError::Invalid);
        };
        if key == *pairing_key {
            return reject(PairError::Invalid);
        }
        self.attempt = Some(attempt);
        self.phase = Phase::Pending {
            device_name: req.device_name.clone(),
            model: req.model.clone(),
            key,
        };
        PairReply::Waiting
    }

    pub(super) fn deny_if_open(&mut self) -> bool {
        if matches!(self.phase, Phase::Offered { .. } | Phase::Pending { .. }) {
            self.phase = Phase::RemovingPairingLine((PairReply::Denied, None));
            true
        } else {
            false
        }
    }

    pub(super) fn mark_expired(&mut self, now_ms: i64) {
        if now_ms >= self.expires_ms
            && matches!(self.phase, Phase::Offered { .. } | Phase::Pending { .. })
        {
            self.phase = Phase::RemovingPairingLine((PairReply::Expired, None));
        }
    }

    pub(super) fn finish(
        &mut self,
        keys: &dyn DeviceKeys,
        nonce: &str,
    ) -> Result<(), DeviceKeysError> {
        if let Phase::RemovingPairingLine(outcome) = &self.phase {
            keys.remove_pairing(nonce)?;
            self.phase = Phase::Finished(outcome.clone());
        }
        Ok(())
    }

    pub(super) fn refresh(&mut self, keys: &dyn DeviceKeys, nonce: &str, now_ms: i64) {
        self.mark_expired(now_ms);
        if let Err(error) = self.finish(keys, nonce) {
            tracing::warn!(
                error = &error as &dyn std::error::Error,
                "removing the pairing line will be retried"
            );
        }
    }

    pub(super) fn outcome(&self, approver: bool) -> PairOutcome {
        match &self.phase {
            Phase::Pending {
                device_name, model, ..
            } if approver => (
                PairReply::Pending {
                    device_name: device_name.clone(),
                    model: model.clone(),
                    code: self.code.clone(),
                },
                None,
            ),
            Phase::Finished(outcome) => outcome.clone(),
            Phase::RemovingPairingLine((reply @ (PairReply::Denied | PairReply::Expired), _)) => {
                (reply.clone(), None)
            }
            _ => (PairReply::Waiting, None),
        }
    }
}

pub(super) fn entropy_error(error: p256::elliptic_curve::common::getrandom::Error) -> PairError {
    tracing::error!(%error, "generating pairing credentials");
    PairError::Unavailable
}

pub(super) fn make_code() -> Result<String, PairError> {
    let alphabet = CODE_ALPHABET.as_bytes();
    let bound = 256 / alphabet.len() * alphabet.len();
    let mut code = String::new();
    while code.len() < 6 {
        for byte in <[u8; 6]>::try_generate().map_err(entropy_error)? {
            let n = usize::from(byte);
            if n < bound {
                code.push(char::from(alphabet[n % alphabet.len()]));
                if code.len() == 6 {
                    break;
                }
            }
        }
    }
    Ok(code)
}

pub(super) fn validate_start(start: &PairStart) -> Result<EcdsaP256Public, PairError> {
    for label in [&start.device_name, &start.model] {
        if label.is_empty() || label.len() > 256 || label.chars().any(char::is_control) {
            return Err(PairError::Invalid);
        }
    }
    let bytes: [u8; 65] = start
        .device_key
        .as_slice()
        .try_into()
        .map_err(|_| PairError::Invalid)?;
    p256::PublicKey::from_sec1_bytes(&bytes).map_err(|_| PairError::Invalid)?;
    Ok(EcdsaP256Public(bytes))
}

pub(super) fn reject(error: PairError) -> PairReply {
    PairReply::Error { error }
}
