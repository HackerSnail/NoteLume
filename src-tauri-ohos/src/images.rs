//! Image bytes stay distinct from filesystem paths and network destinations.
//! A reviewed URL is used once, with no automatic redirects or cookies.
use super::{files::MAX_IMAGE, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use url::{Host, Url};

const MAX_DOWNLOAD: usize = 8 * 1024 * 1024;

pub fn endpoint(raw: &str) -> Result<()> {
    if raw.len() > 4096
        || !raw.is_ascii()
        || raw
            .bytes()
            .any(|b| b.is_ascii_control() || b == b' ' || b == b'\\')
    {
        return Err("image_url");
    }
    let url = Url::parse(raw).map_err(|_| "image_url")?;
    let Some(Host::Domain(host)) = url.host() else {
        return Err("image_url");
    };
    if url.scheme() != "https"
        || url.as_str() != raw
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
        || !host.contains('.')
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.len() > 253
        || host.split('.').any(|part| {
            part.is_empty()
                || part.len() > 63
                || part.starts_with('-')
                || part.ends_with('-')
                || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err("image_url");
    }
    Ok(())
}

// Only raster types decoded by ImageKit can come from the network. Local
// images can also be exported in the other formats supported by the vault.
pub fn checked(uri: &str, remote: bool) -> Result<&str> {
    let limit = if remote { MAX_DOWNLOAD } else { MAX_IMAGE };
    let (mime, encoded) = uri
        .strip_prefix("data:image/")
        .and_then(|rest| rest.split_once(";base64,"))
        .ok_or("image_format")?;
    if encoded.len() > limit.div_ceil(3) * 4 {
        return Err("image_large");
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| "image_format")?;
    if bytes.len() > limit {
        return Err("image_large");
    }
    validate(mime, &bytes, remote)?;
    Ok(encoded)
}

pub(super) fn validate(mime: &str, bytes: &[u8], remote: bool) -> Result<()> {
    let valid = match mime {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") && bytes.len() >= 33,
        "jpeg" | "jpg" => bytes.starts_with(b"\xff\xd8\xff") && bytes.len() >= 12,
        "gif" => {
            bytes.len() >= 13 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"))
        }
        "webp" => bytes.starts_with(b"RIFF") && bytes.get(8..15) == Some(b"WEBPVP8"),
        "bmp" if !remote => bytes.starts_with(b"BM"),
        "x-icon" if !remote => bytes.starts_with(b"\0\0\x01\0"),
        "avif" if !remote => matches!(bytes.get(4..12), Some(b"ftypavif" | b"ftypavis")),
        "svg+xml" if !remote => std::str::from_utf8(bytes).is_ok_and(|s| {
            roxmltree::Document::parse_with_options(
                s,
                roxmltree::ParsingOptions {
                    nodes_limit: 500_000,
                    ..Default::default()
                },
            )
            .is_ok_and(|doc| doc.root_element().tag_name().name() == "svg")
        }),
        _ => false,
    };
    if !valid {
        return Err("image_format");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_reviewed_https_address_is_requested() {
        endpoint("https://cdn.example.org/a%20b.jpg?width=60&stamp=1").unwrap();
        for bad in [
            "http://cdn.example.org/a",
            "https://user:pass@cdn.example.org/a",
            "https://cdn.example.org\\@example.org/a",
            "https://cdn.example.org/a#other",
            "https://127.0.0.1/a",
            "https://[::1]/a",
            "https://localhost/x",
            "https://test.localhost/x",
            "https://test.local/x",
            "file:///a",
            "https://cdn.example.org/%2e%2e/a",
            "https://cdn.example.org/a\r\nX: y",
            "https://cdn.example.org./a",
            "https://cdn.example.org:0/a",
        ] {
            assert_eq!(endpoint(bad), Err("image_url"), "{bad}");
        }
    }

    #[test]
    fn validates_mime_and_size_before_returning_or_exporting() {
        let gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
        assert_eq!(checked(gif, true).unwrap(), gif.split_once(',').unwrap().1);
        assert_eq!(
            checked(&gif.replace("gif", "png"), true),
            Err("image_format")
        );
        let svg = "data:image/svg+xml;base64,PHN2Zy8+";
        assert!(checked(svg, false).is_ok());
        for bad in [
            svg,
            "data:image/png;base64,PGh0bWw+",
            "data:image/png;base64,^^^",
            "data:text/html;base64,PGh0bWw+",
            "https://cdn.example.org/a",
        ] {
            assert_eq!(checked(bad, true), Err("image_format"));
        }
        let large = format!(
            "data:image/png;base64,{}",
            "AAAA".repeat(MAX_DOWNLOAD / 3 + 1)
        );
        assert_eq!(checked(&large, true), Err("image_large"));
    }
}
