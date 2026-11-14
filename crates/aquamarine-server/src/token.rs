use axum::http::StatusCode;

use crate::ApiError;

/// `has_secure_token length:`: base58 characters from system randomness.
pub fn secure_token(length: usize) -> Result<String, ApiError> {
    const ALPHABET: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut token = String::with_capacity(length);
    let mut buf = [0u8; 64];
    while token.len() < length {
        getrandom::getrandom(&mut buf).map_err(|_| {
            tracing::error!("no system randomness for a secure token");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })?;
        // 58 * 4 = 232: bytes past it would favour the first characters.
        for b in buf.iter().filter(|&&b| b < 232) {
            if token.len() == length {
                break;
            }
            token.push(char::from(ALPHABET[usize::from(b % 58)]));
        }
    }
    Ok(token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_base58_of_the_asked_length() {
        let token = secure_token(24).unwrap();
        assert_eq!(token.len(), 24);
        assert!(
            token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() && !b"0OIl".contains(&b))
        );
        assert_ne!(token, secure_token(24).unwrap());
    }
}
