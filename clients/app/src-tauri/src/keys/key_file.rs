// The file the Android app keeps each secret in: a magic, a version byte,
// the 12-byte IV and the AES-GCM ciphertext with its 16-byte tag. The AES
// key stays in the Android Keystore (android_keystore.rs).
pub(crate) const IV_LEN: usize = 12;
const TAG_LEN: usize = 16;
const MAGIC: &[u8] = b"AQKF";
const VERSION: u8 = 1;

pub(crate) fn encode(iv: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
    if iv.len() != IV_LEN || sealed.len() < TAG_LEN {
        return Err(format!("the Android Keystore answered a {}-byte IV and {} bytes of ciphertext", iv.len(), sealed.len()));
    }
    Ok([MAGIC, &[VERSION], iv, sealed].concat())
}

// The IV and the ciphertext.
type Parts<'a> = (&'a [u8], &'a [u8]);

// None for a file without the magic, which an earlier build wrote in plain:
// it reads as no secret, and the next write replaces it.
pub(crate) fn decode(file: &[u8]) -> Result<Option<Parts<'_>>, String> {
    let Some(rest) = file.strip_prefix(MAGIC) else { return Ok(None) };
    match rest.split_first() {
        Some((&VERSION, rest)) if rest.len() >= IV_LEN + TAG_LEN => Ok(Some(rest.split_at(IV_LEN))),
        Some((&VERSION, _)) => Err("the key file is cut short".into()),
        Some((version, _)) => Err(format!("the key file has format version {version}, which this version of the app can't read")),
        None => Err("the key file is cut short".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::{decode, encode};

    #[test]
    fn a_sealed_secret_is_framed_as_magic_version_iv_and_ciphertext() {
        let (iv, sealed) = ([7u8; 12], [9u8; 20]);
        let file = encode(&iv, &sealed).unwrap();
        let mut expected = b"AQKF\x01".to_vec();
        expected.extend_from_slice(&[7; 12]);
        expected.extend_from_slice(&[9; 20]);
        assert_eq!(file, expected);
        assert_eq!(decode(&file).unwrap(), Some((&iv[..], &sealed[..])));
    }

    #[test]
    fn the_keystore_answer_is_refused_unless_it_has_a_gcm_iv_and_tag() {
        assert!(encode(&[0; 16], &[0; 20]).is_err());
        assert!(encode(&[0; 12], &[0; 15]).is_err());
    }

    #[test]
    fn a_plain_file_from_an_earlier_build_reads_as_no_secret() {
        for plain in [&b"0\x81\x87\x02\x01\x00"[..], b"session-token-text", b"{\"pins\":[]}", b"", b"AQK"] {
            assert_eq!(decode(plain).unwrap(), None, "{plain:?}");
        }
    }

    #[test]
    fn a_damaged_or_newer_key_file_is_an_error() {
        let short = [&b"AQKF\x01"[..], &[0; 27]].concat();
        assert!(decode(&short).unwrap_err().contains("cut short"));
        assert!(decode(b"AQKF").unwrap_err().contains("cut short"));
        let newer = [&b"AQKF\x02"[..], &[0; 28]].concat();
        assert!(decode(&newer).unwrap_err().contains("version 2"));
    }
}
