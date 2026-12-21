//! CSV (RFC 4180) for exports of tasks and extension records, written on
//! the device so encrypted records export too.

/// The byte order mark Excel needs to read the file as UTF-8.
const BOM: &str = "\u{feff}";

/// The whole file: `header`, then one line per row, each ended with CRLF.
/// A field holding a comma, a double quote or a line break is quoted, with
/// its double quotes doubled.
pub fn write(header: &[String], rows: &[Vec<String>]) -> String {
    let mut out = String::from(BOM);
    for row in std::iter::once(header).chain(rows.iter().map(Vec::as_slice)) {
        for (i, field) in row.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            if field.contains([',', '"', '\r', '\n']) {
                out.push('"');
                out.push_str(&field.replace('"', "\"\""));
                out.push('"');
            } else {
                out.push_str(field);
            }
        }
        out.push_str("\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(fields: &[&str]) -> Vec<String> {
        fields.iter().map(|f| f.to_string()).collect()
    }

    #[test]
    fn fields_with_commas_quotes_or_line_breaks_are_quoted() {
        let file = write(
            &strings(&["title", "notes"]),
            &[
                strings(&["Pay rent, water", "plain"]),
                strings(&["Say \"hi\"", "line one\nline two"]),
                strings(&["cr\r", ""]),
            ],
        );
        assert_eq!(
            file,
            "\u{feff}title,notes\r\n\
             \"Pay rent, water\",plain\r\n\
             \"Say \"\"hi\"\"\",\"line one\nline two\"\r\n\
             \"cr\r\",\r\n"
        );
    }

    #[test]
    fn an_empty_export_is_the_header_alone() {
        assert_eq!(write(&strings(&["a", "b"]), &[]), "\u{feff}a,b\r\n");
    }
}
