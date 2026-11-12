//! Web access for the agent's `web_search` / `web_fetch` tools: one guarded HTTP GET. The page is returned as raw
//! HTML/text; the app turns it into readable text (it has a real HTML parser). Search goes to DuckDuckGo's HTML
//! endpoint (free, no key). Guards: http(s) only, never this Mac or the local network (the model must not reach
//! Ollama's API, a router admin page…), a timeout, and a size cap.

use serde::Serialize;
use std::net::IpAddr;
use std::time::Duration;
use tauri_plugin_http::reqwest;

pub const TIMEOUT: Duration = Duration::from_secs(12);
pub const MAX_BYTES: usize = 3 * 1024 * 1024;
const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    /// Final URL after redirects.
    pub url: String,
    pub status: u16,
    pub content_type: String,
    pub body: String,
    pub truncated: bool,
}

fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified() || v4.is_broadcast() || v4.octets()[0] == 100 && (v4.octets()[1] & 0xc0) == 64, // 100.64/10 (CGNAT)
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80,
    }
}

/// Only public http(s) URLs.
pub fn check_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| "not a valid URL".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("only http and https pages can be fetched".into());
    }
    let host = url.host_str().ok_or("URL has no host")?.trim_end_matches('.').to_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") || host.ends_with(".internal") {
        return Err("Glint doesn't fetch pages on this Mac or the local network".into());
    }
    if let Ok(ip) = host.trim_start_matches('[').trim_end_matches(']').parse::<IpAddr>()
        && is_private(ip)
    {
        return Err("Glint doesn't fetch pages on this Mac or the local network".into());
    }
    Ok(url)
}

pub async fn get(raw: &str) -> Result<Page, String> {
    let url = check_url(raw)?;
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(USER_AGENT)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            // Redirects must stay on the public web too.
            if attempt.previous().len() >= 8 || check_url(attempt.url().as_str()).is_err() {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| e.to_string())?;
    let mut res = client
        .get(url)
        .header("Accept", "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5")
        .header("Accept-Language", "en-US,en;q=0.9")
        .send()
        .await
        .map_err(|e| if e.is_timeout() { "the site took too long to answer".into() } else { format!("couldn't reach the site: {e}") })?;
    let status = res.status().as_u16();
    let final_url = res.url().to_string();
    let content_type = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if !(content_type.is_empty() || content_type.contains("html") || content_type.contains("text") || content_type.contains("json") || content_type.contains("xml")) {
        return Err(format!("not a web page ({content_type})"));
    }
    let mut bytes = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        let room = MAX_BYTES.saturating_sub(bytes.len());
        bytes.extend_from_slice(&chunk[..chunk.len().min(room)]);
        if chunk.len() > room {
            truncated = true;
            break;
        }
    }
    Ok(Page { url: final_url, status, content_type, body: String::from_utf8_lossy(&bytes).into_owned(), truncated })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_http_urls() {
        assert!(check_url("https://duckduckgo.com/html/?q=x").is_ok());
        assert!(check_url("http://example.com").is_ok());
        for bad in [
            "file:///etc/passwd",
            "ftp://example.com",
            "http://localhost:11434/api/tags",
            "http://127.0.0.1:8787",
            "http://192.168.1.1/admin",
            "http://10.0.0.5",
            "http://[::1]:3000",
            "http://printer.local",
            "http://100.64.1.1",
            "not a url",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
    }
}
