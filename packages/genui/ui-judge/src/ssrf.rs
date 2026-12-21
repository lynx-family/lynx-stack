// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use reqwest::header::CONTENT_LENGTH;
use thiserror::Error;

#[derive(Debug)]
pub(crate) struct HttpResource {
  pub bytes: Vec<u8>,
}

#[derive(Debug, Error)]
pub(crate) enum HttpFetchError {
  #[error("URL must be an absolute HTTP(S) URL.")]
  InvalidUrl,
  #[error("URL credentials are not allowed.")]
  Credentials,
  #[error("Remote URL destination is not allowed.")]
  ForbiddenDestination,
  #[error("The remote request timed out.")]
  TimedOut,
  #[error("The remote request failed.")]
  Request,
  #[error("The remote response exceeds the {0}-byte limit.")]
  TooLarge(usize),
}

#[derive(Clone, Default)]
pub(crate) struct AllowedOrigins(Arc<[String]>);

impl AllowedOrigins {
  pub(crate) fn from_env() -> io::Result<Self> {
    match std::env::var("UI_JUDGE_ALLOWED_ORIGINS") {
      Ok(value) => Self::parse(&value),
      Err(std::env::VarError::NotPresent) => Ok(Self::default()),
      Err(_) => Err(invalid_origins()),
    }
  }

  fn parse(value: &str) -> io::Result<Self> {
    if value.trim().is_empty() {
      return Ok(Self::default());
    }
    let origins = value
      .split(',')
      .map(|item| {
        let url = parse_http_url(item).map_err(|_| invalid_origins())?;
        if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
          return Err(invalid_origins());
        }
        Ok(url.origin().ascii_serialization())
      })
      .collect::<io::Result<Vec<_>>>()?;
    Ok(Self(origins.into()))
  }

  fn check(&self, url: &reqwest::Url) -> Result<(), HttpFetchError> {
    if !self.0.contains(&url.origin().ascii_serialization()) {
      return Err(HttpFetchError::ForbiddenDestination);
    }
    Ok(())
  }
}

fn invalid_origins() -> io::Error {
  io::Error::new(
    io::ErrorKind::InvalidInput,
    "UI_JUDGE_ALLOWED_ORIGINS must contain comma-separated HTTP(S) origins with DNS names",
  )
}

pub(crate) async fn fetch_http_resource(
  allowed_origins: &AllowedOrigins,
  input: &str,
  max_bytes: usize,
  timeout: Duration,
) -> Result<HttpResource, HttpFetchError> {
  let url = parse_http_url(input)?;
  allowed_origins.check(&url)?;
  match tokio::time::timeout(timeout, fetch_http_resource_inner(url, max_bytes, timeout)).await {
    Ok(result) => result,
    Err(_) => Err(HttpFetchError::TimedOut),
  }
}

pub(crate) fn parse_http_url(input: &str) -> Result<reqwest::Url, HttpFetchError> {
  let url = reqwest::Url::parse(input.trim()).map_err(|_| HttpFetchError::InvalidUrl)?;
  if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
    return Err(HttpFetchError::InvalidUrl);
  }
  if !url.username().is_empty() || url.password().is_some() {
    return Err(HttpFetchError::Credentials);
  }
  let domain = url.domain().ok_or(HttpFetchError::ForbiddenDestination)?;
  let name = domain.trim_end_matches('.');
  if name == "localhost" || name.ends_with(".localhost") || name.contains('*') {
    return Err(HttpFetchError::ForbiddenDestination);
  }
  Ok(url)
}

fn check_addresses(addresses: &[SocketAddr]) -> Result<(), HttpFetchError> {
  if addresses.is_empty() {
    return Err(HttpFetchError::Request);
  }
  // Reject the entire answer set before the HTTP client can try any fallback.
  for address in addresses {
    let public = match address.ip() {
      IpAddr::V4(ip) => {
        !ip.is_private()
          && !ip.is_loopback()
          && !ip.is_link_local()
          && !ip.is_documentation()
          && !matches!(
            ip.octets(),
            [0 | 224..=255, ..]
              | [100, 64..=127, ..]
              | [192, 0, 0, _]
              | [192, 88, 99, _]
              | [198, 18..=19, ..]
          )
      }
      // Permit native global unicast only, excluding special assignments,
      // documentation networks and transition mechanisms such as 6to4.
      IpAddr::V6(ip) => {
        matches!(ip.segments()[0], 0x2000..=0x3fff)
          && !matches!(
            ip.segments(),
            [0x2001, 0..=0x1ff | 0xdb8, ..] | [0x2002, ..] | [0x3fff, 0..=0xfff, ..]
          )
      }
    };
    if !public {
      return Err(HttpFetchError::ForbiddenDestination);
    }
  }
  Ok(())
}

async fn fetch_http_resource_inner(
  url: reqwest::Url,
  max_bytes: usize,
  timeout: Duration,
) -> Result<HttpResource, HttpFetchError> {
  let host = url.domain().ok_or(HttpFetchError::ForbiddenDestination)?;
  let port = url
    .port_or_known_default()
    .ok_or(HttpFetchError::InvalidUrl)?;
  let addresses: Vec<_> = tokio::net::lookup_host((host, port))
    .await
    .map_err(|_| HttpFetchError::Request)?
    .collect();
  check_addresses(&addresses)?;
  // Pin the exact addresses we checked, preserving the original Host and TLS name.
  let client = reqwest::Client::builder()
    .no_proxy()
    .redirect(reqwest::redirect::Policy::none())
    .timeout(timeout)
    .resolve_to_addrs(host, &addresses)
    .build()
    .map_err(|_| HttpFetchError::Request)?;
  let response = client.get(url).send().await.map_err(|error| {
    if error.is_timeout() {
      HttpFetchError::TimedOut
    } else {
      HttpFetchError::Request
    }
  })?;
  read_http_response(response, max_bytes).await
}

async fn read_http_response(
  mut response: reqwest::Response,
  max_bytes: usize,
) -> Result<HttpResource, HttpFetchError> {
  if !response.status().is_success() {
    return Err(HttpFetchError::Request);
  }
  if response
    .headers()
    .get(CONTENT_LENGTH)
    .and_then(|value| value.to_str().ok())
    .and_then(|value| value.parse::<usize>().ok())
    .is_some_and(|length| length > max_bytes)
  {
    return Err(HttpFetchError::TooLarge(max_bytes));
  }
  let mut bytes = Vec::new();
  while let Some(chunk) = response.chunk().await.map_err(|error| {
    if error.is_timeout() {
      HttpFetchError::TimedOut
    } else {
      HttpFetchError::Request
    }
  })? {
    if bytes.len().saturating_add(chunk.len()) > max_bytes {
      return Err(HttpFetchError::TooLarge(max_bytes));
    }
    bytes.extend_from_slice(&chunk);
  }
  Ok(HttpResource { bytes })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn accepts_only_absolute_http_urls_without_credentials() {
    assert!(parse_http_url("https://example.com/archive.zip").is_ok());
    assert!(parse_http_url("http://example.com/archive.zip").is_ok());
    assert!(matches!(
      parse_http_url("file:///tmp/archive.zip"),
      Err(HttpFetchError::InvalidUrl)
    ));
    assert!(matches!(
      parse_http_url("https://user:secret@example.com/archive.zip"),
      Err(HttpFetchError::Credentials)
    ));
  }

  #[test]
  fn origin_allowlist_is_exact_and_defaults_to_deny() {
    let allowed =
      AllowedOrigins::parse("https://CDN.example:443/, http://assets.example:8080").unwrap();
    let template = parse_http_url("https://cdn.example/path/template.js?v=1").unwrap();
    assert!(AllowedOrigins::parse(" ")
      .unwrap()
      .check(&template)
      .is_err());
    assert!(allowed.check(&template).is_ok());
    assert!(allowed
      .check(&parse_http_url("http://assets.example:8080/page.zip").unwrap())
      .is_ok());
    for input in [
      "http://cdn.example/",
      "https://cdn.example:8443/",
      "https://sub.cdn.example/",
      "https://cdn.example.other.example/",
    ] {
      assert!(
        matches!(
          allowed.check(&parse_http_url(input).unwrap()),
          Err(HttpFetchError::ForbiddenDestination)
        ),
        "{input}"
      );
    }
  }

  #[test]
  fn invalid_origins_cannot_enable_downloads() {
    for input in [
      "https://*.example",
      "https://cdn.example/path",
      "https://cdn.example?x",
      "https://cdn.example/#fragment",
      "https://user@cdn.example",
      "file:///tmp",
      "https://cdn.example,",
      "http://127.0.0.1",
      "http://[::1]",
      "http://localhost.",
    ] {
      assert!(AllowedOrigins::parse(input).is_err(), "{input}");
    }
  }

  #[test]
  fn rejects_ip_hosts_and_localhost_before_resolution() {
    for input in [
      "http://127.0.0.1/",
      "http://127.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "https://192.168.1.2/",
      "http://169.254.1.2/",
      "http://LOCALHOST/",
      "https://a.localhost./",
    ] {
      assert!(
        matches!(
          parse_http_url(input),
          Err(HttpFetchError::ForbiddenDestination)
        ),
        "{input}"
      );
    }
  }

  #[tokio::test]
  async fn upstream_errors_and_redirects_have_one_generic_failure() {
    for status in [301, 403, 404, 503] {
      let response = axum::http::Response::builder()
        .status(status)
        .body("private response")
        .unwrap();
      let error = read_http_response(response.into(), 1).await.unwrap_err();
      assert!(matches!(error, HttpFetchError::Request));
      assert_eq!(error.to_string(), "The remote request failed.");
    }
  }

  #[test]
  fn every_pinned_address_must_be_public() {
    let public = [
      "8.8.8.8:443".parse().unwrap(),
      "[2606:4700:4700::1111]:443".parse().unwrap(),
    ];
    assert!(check_addresses(&public).is_ok());
    assert!(check_addresses(&[]).is_err());
    for ip in [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.1.1",
      "172.16.0.1",
      "192.0.0.1",
      "192.168.0.1",
      "192.0.2.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "64:ff9b::1",
      "fc00::1",
      "fe80::1",
      "ff02::1",
      "2001::1",
      "2001:db8::1",
      "2002::1",
      "3fff::1",
    ] {
      let denied = SocketAddr::new(ip.parse().unwrap(), 443);
      assert!(
        matches!(
          check_addresses(&[public[0], denied]),
          Err(HttpFetchError::ForbiddenDestination)
        ),
        "{ip}"
      );
    }
  }
}
