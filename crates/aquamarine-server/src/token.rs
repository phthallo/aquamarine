use axum::http::StatusCode;

use crate::ApiError;

const BASE58: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ALPHANUMERIC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const SIGN_IN_CODE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/// `has_secure_token length:` (`SecureRandom.base58`).
pub fn secure_token(length: usize) -> Result<String, ApiError> {
    random_from(BASE58, length)
}

/// `SecureRandom.alphanumeric`.
pub fn alphanumeric(length: usize) -> Result<String, ApiError> {
    random_from(ALPHANUMERIC, length)
}

/// An emailed sign-in code, which is compared without case, so it is drawn
/// from capitals and digits alone.
pub fn sign_in_code(length: usize) -> Result<String, ApiError> {
    random_from(SIGN_IN_CODE, length)
}

/// Uniform picks from `alphabet` by system randomness.
fn random_from(alphabet: &[u8], length: usize) -> Result<String, ApiError> {
    // Bytes past the last whole multiple of the alphabet's length would
    // favour its first characters.
    let limit = 256 - 256 % alphabet.len();
    let mut out = String::with_capacity(length);
    let mut buf = [0u8; 64];
    while out.len() < length {
        getrandom::getrandom(&mut buf).map_err(|_| {
            tracing::error!("no system randomness for a secure token");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })?;
        for b in buf.iter().filter(|&&b| usize::from(b) < limit) {
            if out.len() == length {
                break;
            }
            out.push(char::from(alphabet[usize::from(*b) % alphabet.len()]));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_base58_of_the_asked_length() {
        let token = secure_token(24).unwrap();
        assert_eq!(token.len(), 24);
        assert!(token.bytes().all(|b| BASE58.contains(&b)));
        assert_ne!(token, secure_token(24).unwrap());
    }

    #[test]
    fn alphanumeric_is_of_the_asked_length() {
        let token = alphanumeric(32).unwrap();
        assert_eq!(token.len(), 32);
        assert!(token.bytes().all(|b| ALPHANUMERIC.contains(&b)));
    }

    #[test]
    fn sign_in_codes_draw_digits_and_capitals_alike() {
        let codes: String = (0..2000).map(|_| sign_in_code(8).unwrap()).collect();
        assert_eq!(codes.len(), 16_000);
        assert!(
            codes
                .bytes()
                .all(|b| b.is_ascii_digit() || b.is_ascii_uppercase())
        );
        // 10 of 36 characters are digits; letters drawn twice as often
        // would leave digits 10 of 62.
        let digits = codes.bytes().filter(u8::is_ascii_digit).count() as f64 / 16_000.0;
        assert!((0.25..0.31).contains(&digits), "digit share {digits}");
    }
}
