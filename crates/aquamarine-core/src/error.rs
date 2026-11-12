use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    KeyLength,
    NotBase64,
    UnknownFormat,
    Malformed,
    Encrypt,
    Decrypt,
    NotPublicKey,
    NotPrivateKey,
    RecoveryCodeLength,
    Untrusted,
}

pub type Result<T> = std::result::Result<T, Error>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Error::KeyLength => "a key must be 32 bytes",
            Error::NotBase64 => "not base64url",
            Error::UnknownFormat => "unknown encryption format",
            Error::Malformed => "malformed ciphertext",
            Error::Encrypt => "could not encrypt",
            Error::Decrypt => "could not decrypt",
            Error::NotPublicKey => "not a P-256 public key",
            Error::NotPrivateKey => "not a P-256 private key",
            Error::RecoveryCodeLength => "a recovery code has 32 letters and digits",
            Error::Untrusted => "a key the server sent does not match its public key",
        })
    }
}

impl std::error::Error for Error {}
