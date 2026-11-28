use anyhow::{Context, Result};
use reqwest::Client;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize)]
struct TokenRequest<'a> {
    #[serde(rename = "roomName")]
    room_name: &'a str,
    identity: &'a str,
    #[serde(rename = "clientType")]
    client_type: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    invite: Option<&'a str>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct TokenResponse {
    pub token: String,
    pub url: String,
    #[serde(default)]
    pub relay: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct HealthResponse {
    pub ok: bool,
}

#[derive(Debug, Serialize)]
struct NativeSessionRequest<'a> {
    #[serde(rename = "roomName")]
    room_name: &'a str,
    identity: &'a str,
    backend: &'a str,
    #[serde(rename = "achievedFps")]
    achieved_fps: f64,
    #[serde(rename = "producedFrames")]
    produced_frames: u64,
    #[serde(rename = "droppedFrames")]
    dropped_frames: u64,
    #[serde(rename = "avgIngestLatencyMs")]
    avg_ingest_latency_ms: f64,
    #[serde(rename = "avgPayloadBytes")]
    avg_payload_bytes: usize,
}

#[derive(Debug, Serialize)]
struct NativePublisherEventRequest<'a> {
    #[serde(rename = "roomName")]
    room_name: &'a str,
    identity: &'a str,
    state: &'a str,
    backend: &'a str,
    #[serde(rename = "captureBackend")]
    capture_backend: &'a str,
    #[serde(rename = "encoderBackend")]
    encoder_backend: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'a str>,
}

pub async fn health_check(client: &Client, api_base_url: &str) -> Result<()> {
    let endpoint = format!("{}/health", api_base_url.trim_end_matches('/'));
    let res = client
        .get(endpoint)
        .send()
        .await
        .context("health request failed")?;

    if !res.status().is_success() {
        anyhow::bail!(
            "health request returned non-success status {}",
            res.status()
        );
    }

    let payload = res
        .json::<HealthResponse>()
        .await
        .context("health response parse failed")?;
    if !payload.ok {
        anyhow::bail!("health endpoint responded with ok=false");
    }
    Ok(())
}

pub async fn fetch_token(
    client: &Client,
    api_base_url: &str,
    room_name: &str,
    identity: &str,
    client_type: &str,
    invite: Option<&str>,
    session: Option<&str>,
) -> Result<TokenResponse> {
    let endpoint = format!("{}/token", api_base_url.trim_end_matches('/'));
    let req = TokenRequest {
        room_name,
        identity,
        client_type,
        invite,
    };

    let res = authed(client.post(endpoint), session)
        .json(&req)
        .send()
        .await
        .context("token request failed")?;

    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        anyhow::bail!("token request returned {}: {}", status, body);
    }

    let payload = res
        .json::<TokenResponse>()
        .await
        .context("token response parse failed")?;

    Ok(payload)
}

pub fn fetch_token_blocking(
    api_base_url: &str,
    room_name: &str,
    identity: &str,
    client_type: &str,
    invite: Option<&str>,
    session: Option<&str>,
) -> Result<TokenResponse> {
    let endpoint = format!("{}/token", api_base_url.trim_end_matches('/'));
    let req = TokenRequest {
        room_name,
        identity,
        client_type,
        invite,
    };
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .context("token client")?;
    let res = authed_blocking(client.post(endpoint), session)
        .json(&req)
        .send()
        .context("token request failed")?;
    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().unwrap_or_default();
        anyhow::bail!("token request returned {}: {}", status, body);
    }
    res.json::<TokenResponse>()
        .context("token response parse failed")
}

pub async fn report_native_session(
    client: &Client,
    api_base_url: &str,
    room_name: &str,
    identity: &str,
    backend: &str,
    achieved_fps: f64,
    produced_frames: u64,
    dropped_frames: u64,
    avg_ingest_latency_ms: f64,
    avg_payload_bytes: usize,
) -> Result<()> {
    let endpoint = format!("{}/native/sessions", api_base_url.trim_end_matches('/'));
    let req = NativeSessionRequest {
        room_name,
        identity,
        backend,
        achieved_fps,
        produced_frames,
        dropped_frames,
        avg_ingest_latency_ms,
        avg_payload_bytes,
    };

    let res = client
        .post(endpoint)
        .json(&req)
        .send()
        .await
        .context("native session report request failed")?;

    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        anyhow::bail!("native session report returned {}: {}", status, body);
    }
    Ok(())
}

pub async fn report_native_publisher_event(
    client: &Client,
    api_base_url: &str,
    room_name: &str,
    identity: &str,
    state: &str,
    backend: &str,
    capture_backend: &str,
    encoder_backend: &str,
    message: Option<&str>,
) -> Result<()> {
    let endpoint = format!(
        "{}/native/publisher/events",
        api_base_url.trim_end_matches('/')
    );
    let req = NativePublisherEventRequest {
        room_name,
        identity,
        state,
        backend,
        capture_backend,
        encoder_backend,
        message,
    };

    let res = client
        .post(endpoint)
        .json(&req)
        .send()
        .await
        .context("native publisher event request failed")?;

    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        anyhow::bail!("native publisher event returned {}: {}", status, body);
    }
    Ok(())
}

fn authed(builder: reqwest::RequestBuilder, session: Option<&str>) -> reqwest::RequestBuilder {
    match session.map(str::trim).filter(|value| !value.is_empty()) {
        Some(session) => builder.header("authorization", format!("Bearer {session}")),
        None => builder,
    }
}

fn authed_blocking(
    builder: reqwest::blocking::RequestBuilder,
    session: Option<&str>,
) -> reqwest::blocking::RequestBuilder {
    match session.map(str::trim).filter(|value| !value.is_empty()) {
        Some(session) => builder.header("authorization", format!("Bearer {session}")),
        None => builder,
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountSession {
    pub username: String,
    pub email: String,
    pub session: String,
    #[serde(default)]
    pub display: String,
    #[serde(default)]
    pub photo: String,
}

const PASSWORD_ITERATIONS: u32 = 100_000;

/// Register, sign in, resume, or end an account. The password is turned into
/// a proof on this machine. The account service only compares that proof.
pub fn account_blocking(body: &serde_json::Value) -> Result<AccountSession> {
    let payload = seal_password(body)?;
    let endpoint = match payload.get("action").and_then(|value| value.as_str()) {
        Some("register") => "register",
        Some("login") => "login",
        Some("session") => "session",
        Some("logout") => "logout",
        Some("here") => "here",
        Some("profile") => "profile",
        _ => anyhow::bail!("unknown account action"),
    };
    let session = payload.get("session").and_then(|value| value.as_str());
    let value = account_exchange(endpoint, &payload, session)?;
    serde_json::from_value(value).context("account response parse failed")
}

fn seal_password(body: &serde_json::Value) -> Result<serde_json::Value> {
    let action = body.get("action").and_then(|value| value.as_str()).unwrap_or("");
    let mut payload = body.clone();
    let password = payload
        .get("password")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    if let Some(map) = payload.as_object_mut() {
        map.remove("password");
    }
    if action == "login" {
        if password.is_empty() || password.len() > 200 {
            anyhow::bail!("Enter your email or username, and your password.");
        }
        let login = payload.get("login").and_then(|value| value.as_str()).unwrap_or("");
        let prepared = account_exchange(
            "login",
            &serde_json::json!({ "login": login, "prepare": true }),
            None,
        )?;
        let salt = prepared.get("salt").and_then(|value| value.as_str()).unwrap_or("");
        let iterations = prepared
            .get("iterations")
            .and_then(|value| value.as_u64())
            .unwrap_or(u64::from(PASSWORD_ITERATIONS)) as u32;
        let proof = password_proof(&password, salt, iterations)?;
        if let Some(map) = payload.as_object_mut() {
            map.insert("proof".to_string(), serde_json::Value::String(proof));
        }
    } else if (action == "register" || action == "profile") && !password.is_empty() {
        if password.len() < 8 || password.len() > 200 {
            anyhow::bail!("Password needs at least 8 characters.");
        }
        let salt = random_salt()?;
        let proof = password_proof(&password, &hex_encode(&salt), PASSWORD_ITERATIONS)?;
        if let Some(map) = payload.as_object_mut() {
            map.insert("passwordHash".to_string(), serde_json::Value::String(proof));
            map.insert("passwordSalt".to_string(), serde_json::Value::String(hex_encode(&salt)));
            map.insert("passwordIterations".to_string(), serde_json::json!(PASSWORD_ITERATIONS));
        }
    }
    Ok(payload)
}

fn account_exchange(
    endpoint: &str,
    payload: &serde_json::Value,
    session: Option<&str>,
) -> Result<serde_json::Value> {
    let api_base_url = std::env::var("API_BASE_URL")
        .unwrap_or_else(|_| "https://dcmax-token.soniavyukt.workers.dev".to_string());
    let url = format!("{}/{}", api_base_url.trim_end_matches('/'), endpoint);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .context("account client")?;
    let response = authed_blocking(client.post(url), session)
        .json(payload)
        .send()
        .context("Could not reach the account service.")?;
    let status = response.status();
    let text = response.text().context("account response")?;
    if !status.is_success() {
        let message = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|value| value.get("error").and_then(|item| item.as_str()).map(str::to_string))
            .filter(|item| !item.trim().is_empty())
            .unwrap_or_else(|| {
                if text.contains("1102") || text.to_lowercase().contains("resource limits") {
                    "The account service ran out of time. Try again.".to_string()
                } else {
                    "The account service did not accept that.".to_string()
                }
            });
        anyhow::bail!(message);
    }
    serde_json::from_str(&text).context("account response parse failed")
}

fn password_proof(password: &str, salt_hex: &str, iterations: u32) -> Result<String> {
    let salt = decode_hex(salt_hex).context("The account service did not accept that.")?;
    let count = std::num::NonZeroU32::new(iterations.max(1)).context("password iterations")?;
    let mut out = [0u8; 32];
    ring::pbkdf2::derive(
        ring::pbkdf2::PBKDF2_HMAC_SHA256,
        count,
        &salt,
        password.as_bytes(),
        &mut out,
    );
    Ok(hex_encode(&out))
}

fn random_salt() -> Result<[u8; 16]> {
    use ring::rand::SecureRandom;
    let mut salt = [0u8; 16];
    ring::rand::SystemRandom::new()
        .fill(&mut salt)
        .map_err(|_| anyhow::anyhow!("The password could not be saved."))?;
    Ok(salt)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        text.push(HEX[(byte >> 4) as usize] as char);
        text.push(HEX[(byte & 0x0f) as usize] as char);
    }
    text
}

fn decode_hex(text: &str) -> Result<Vec<u8>> {
    if text.len() % 2 != 0 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        anyhow::bail!("invalid salt");
    }
    Ok(text
        .as_bytes()
        .chunks(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap_or(""), 16).unwrap_or(0))
        .collect())
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PersonCard {
    pub username: String,
    #[serde(default)]
    pub display: String,
    #[serde(default)]
    pub photo: String,
}

fn person_cards<'de, D>(deserializer: D) -> Result<Vec<PersonCard>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    let Some(items) = value.as_array() else {
        return Ok(Vec::new());
    };
    Ok(items
        .iter()
        .filter_map(|item| {
            if let Some(name) = item.as_str() {
                let username = name.trim().to_string();
                if username.is_empty() {
                    return None;
                }
                return Some(PersonCard {
                    username,
                    display: String::new(),
                    photo: String::new(),
                });
            }
            serde_json::from_value(item.clone()).ok()
        })
        .collect())
}

/// People who are signed in right now and match a username or display name.
pub fn people_blocking(session: &str, query: &str) -> Result<Vec<PersonCard>> {
    let api_base_url = std::env::var("API_BASE_URL")
        .unwrap_or_else(|_| "https://dcmax-token.soniavyukt.workers.dev".to_string());
    let url = format!("{}/people", api_base_url.trim_end_matches('/'));
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .context("account client")?;
    let response = authed_blocking(client.post(url), Some(session))
        .json(&serde_json::json!({ "query": query, "session": session }))
        .send()
        .context("Could not reach the account service.")?;
    let status = response.status();
    let text = response.text().context("account response")?;
    if !status.is_success() {
        let message = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|value| value.get("error").and_then(|item| item.as_str()).map(str::to_string))
            .filter(|item| !item.trim().is_empty())
            .unwrap_or_else(|| "The account service did not accept that.".to_string());
        anyhow::bail!(message);
    }
    let value: serde_json::Value = serde_json::from_str(&text).context("account response parse failed")?;
    Ok(value
        .get("people")
        .and_then(|item| item.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    if let Some(name) = item.as_str() {
                        let username = name.trim().to_string();
                        if username.is_empty() {
                            return None;
                        }
                        return Some(PersonCard {
                            username,
                            display: String::new(),
                            photo: String::new(),
                        });
                    }
                    serde_json::from_value(item.clone()).ok()
                })
                .collect()
        })
        .unwrap_or_default())
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Circle {
    #[serde(deserialize_with = "person_cards")]
    pub friends: Vec<PersonCard>,
    #[serde(deserialize_with = "person_cards")]
    pub incoming: Vec<PersonCard>,
    #[serde(deserialize_with = "person_cards")]
    pub outgoing: Vec<PersonCard>,
}

/// Friend list plus the requests waiting in either direction.
pub fn circle_blocking(session: &str, action: &str, username: &str) -> Result<Circle> {
    let api_base_url = std::env::var("API_BASE_URL")
        .unwrap_or_else(|_| "https://dcmax-token.soniavyukt.workers.dev".to_string());
    let url = format!("{}/circle", api_base_url.trim_end_matches('/'));
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .context("account client")?;
    let response = authed_blocking(client.post(url), Some(session))
        .json(&serde_json::json!({ "action": action, "username": username, "session": session }))
        .send()
        .context("Could not reach the account service.")?;
    let status = response.status();
    let text = response.text().context("account response")?;
    if !status.is_success() {
        let message = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|value| value.get("error").and_then(|item| item.as_str()).map(str::to_string))
            .filter(|item| !item.trim().is_empty())
            .unwrap_or_else(|| "The account service did not accept that.".to_string());
        anyhow::bail!(message);
    }
    serde_json::from_str(&text).context("account response parse failed")
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChatNote {
    pub id: String,
    pub author: String,
    pub to: String,
    pub text: String,
    pub at: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChatRow {
    pub name: String,
    pub text: String,
    pub at: i64,
    pub unread: i64,
    pub from: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChatSync {
    pub messages: Vec<ChatNote>,
    pub inbox: Vec<ChatRow>,
    pub full: bool,
    /// Usernames currently typing in the open thread. Empty until the chat service sends it.
    #[serde(default)]
    pub typing: Vec<String>,
}

/// Send one message, or wait briefly for new ones in a thread.
pub fn chat_blocking(
    session: &str,
    action: &str,
    username: &str,
    text: &str,
    id: &str,
    after: i64,
    read: bool,
    wait: bool,
    typing: bool,
) -> Result<ChatSync> {
    let api_base_url = std::env::var("API_BASE_URL")
        .unwrap_or_else(|_| "https://dcmax-token.soniavyukt.workers.dev".to_string());
    let url = format!("{}/chat", api_base_url.trim_end_matches('/'));
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .context("account client")?;
    let response = authed_blocking(client.post(url), Some(session))
        .json(&serde_json::json!({
            "action": action,
            "username": username,
            "text": text,
            "id": id,
            "after": after,
            "read": read,
            "wait": wait,
            "typing": typing,
            "session": session,
        }))
        .send()
        .context("Could not reach the account service.")?;
    let status = response.status();
    let body = response.text().context("account response")?;
    if !status.is_success() {
        let message = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|value| value.get("error").and_then(|item| item.as_str()).map(str::to_string))
            .filter(|item| !item.trim().is_empty())
            .unwrap_or_else(|| "The account service did not accept that.".to_string());
        anyhow::bail!(message);
    }
    serde_json::from_str(&body).context("account response parse failed")
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Line {
    pub name: String,
    pub room: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LineBook {
    pub lines: Vec<Line>,
}

/// Who is already in a call with this account, so the other person can join.
pub fn line_blocking(session: &str, action: &str, username: &str, at: i64) -> Result<LineBook> {
    let api_base_url = std::env::var("API_BASE_URL")
        .unwrap_or_else(|_| "https://dcmax-token.soniavyukt.workers.dev".to_string());
    let url = format!("{}/call", api_base_url.trim_end_matches('/'));
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .context("account client")?;
    let response = authed_blocking(client.post(url), Some(session))
        .json(&serde_json::json!({ "action": action, "username": username, "session": session, "at": at }))
        .send()
        .context("Could not reach the account service.")?;
    let status = response.status();
    let body = response.text().context("account response")?;
    if !status.is_success() {
        let message = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|value| value.get("error").and_then(|item| item.as_str()).map(str::to_string))
            .filter(|item| !item.trim().is_empty())
            .unwrap_or_else(|| "The account service did not accept that.".to_string());
        anyhow::bail!(message);
    }
    serde_json::from_str(&body).context("account response parse failed")
}
