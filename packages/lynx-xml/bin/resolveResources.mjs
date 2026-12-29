// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { resolve as resolvePath } from 'node:path';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

import { parseLynxXMLResources } from '@lynx-js/lynx-xml/parser';

export const REMOTE_TIMEOUT_MS = 15_000;
export const MAX_REMOTE_BYTES = 5 * 1024 * 1024;
export const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HIERARCHICAL_SCHEMES = new Set([
  'http:',
  'https:',
  'ws:',
  'wss:',
  'ftp:',
  'file:',
]);

export function formatDiagnosticUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (!HIERARCHICAL_SCHEMES.has(parsed.protocol)) {
      return `${parsed.protocol}...`;
    }
    parsed.username = '';
    parsed.password = '';
    const hasSearch = parsed.search.length > 0;
    const hasHash = parsed.hash.length > 0;
    parsed.search = '';
    parsed.hash = '';
    return `${parsed.href}${hasSearch ? '?...' : ''}${hasHash ? '#...' : ''}`;
  } catch {
    return raw;
  }
}

export function parseResourceMappings(entries) {
  const mappings = new Map();
  for (const entry of entries ?? []) {
    const sep = entry.lastIndexOf('=');
    if (sep <= 0 || sep === entry.length - 1) {
      throw new Error('Invalid --map value. Expected <url>=<local-file>.');
    }
    const rawUrl = entry.slice(0, sep);
    const localPath = entry.slice(sep + 1);
    let canonicalUrl;
    try {
      canonicalUrl = new URL(rawUrl).href;
    } catch {
      throw new Error('Invalid --map URL.');
    }
    mappings.set(canonicalUrl, resolvePath(localPath));
  }
  return mappings;
}

function createDecodedStream(res, contentEncoding, displayUrl) {
  if (!contentEncoding) {
    return { stream: res, decoded: false };
  }
  const normalized = contentEncoding.trim().toLowerCase();
  if (normalized === '' || normalized === 'identity') {
    return { stream: res, decoded: false };
  }
  if (normalized === 'gzip' || normalized === 'x-gzip') {
    return { stream: res.pipe(createGunzip()), decoded: true };
  }
  if (normalized === 'deflate') {
    return { stream: res.pipe(createInflate()), decoded: true };
  }
  if (normalized === 'br') {
    return { stream: res.pipe(createBrotliDecompress()), decoded: true };
  }
  res.destroy();
  throw new Error(
    `Unsupported Content-Encoding '${contentEncoding}' for ${displayUrl}`,
  );
}

function fetchSingleHop(parsedUrl, signal, maxBytes) {
  const displayUrl = formatDiagnosticUrl(parsedUrl.href);
  const request = parsedUrl.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    let activeRes;
    let activeStream;

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (activeStream && activeStream !== activeRes) {
        activeStream.destroy();
      }
      if (activeRes) {
        activeRes.destroy();
      }
      req.destroy();
      reject(error);
    };
    const succeed = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onAbort = () => {
      fail(
        signal.reason instanceof Error
          ? signal.reason
          : new Error(`Timed out fetching ${displayUrl}`),
      );
    };

    if (signal.aborted) {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error(`Timed out fetching ${displayUrl}`),
      );
      return;
    }

    const req = request(
      parsedUrl,
      {
        headers: { 'accept-encoding': 'gzip, deflate, br' },
        signal,
      },
      (res) => {
        activeRes = res;
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (REDIRECT_STATUSES.has(status) && location) {
          res.destroy();
          succeed({ kind: 'redirect', location });
          return;
        }
        if (status !== 200) {
          res.destroy();
          fail(new Error(`Failed to fetch ${displayUrl}: HTTP ${status}`));
          return;
        }

        let decodedInfo;
        try {
          decodedInfo = createDecodedStream(
            res,
            res.headers['content-encoding'],
            displayUrl,
          );
        } catch (error) {
          fail(error);
          return;
        }

        const { stream, decoded } = decodedInfo;
        activeStream = stream;
        if (!decoded) {
          const contentLength = res.headers['content-length'];
          if (contentLength !== undefined && Number(contentLength) > maxBytes) {
            fail(
              new Error(
                `Remote resource exceeds ${maxBytes} byte limit: ${displayUrl}`,
              ),
            );
            return;
          }
        }

        const decoder = new TextDecoder('utf-8', { fatal: true });
        let total = 0;
        let text = '';
        let streamEnded = false;
        let resEnded = false;

        const maybeFinish = () => {
          if (settled || !streamEnded || !resEnded) return;
          if (!res.complete) {
            fail(new Error(`Incomplete response while fetching ${displayUrl}`));
            return;
          }
          succeed({ kind: 'body', text });
        };

        res.on('error', fail);
        if (stream !== res) {
          stream.on('error', fail);
          res.on('data', () => {
            if (streamEnded && !settled) {
              fail(
                new Error(
                  `Incomplete or malformed compressed response while fetching ${displayUrl}`,
                ),
              );
            }
          });
          res.on('end', () => {
            resEnded = true;
            maybeFinish();
          });
        }
        stream.on('data', (chunk) => {
          if (settled) return;
          total += chunk.byteLength;
          if (total > maxBytes) {
            fail(
              new Error(
                `Remote resource exceeds ${maxBytes} byte limit: ${displayUrl}`,
              ),
            );
            return;
          }
          try {
            text += decoder.decode(chunk, { stream: true });
          } catch {
            fail(new Error(`Invalid UTF-8 in remote resource: ${displayUrl}`));
          }
        });
        stream.on('end', () => {
          if (settled) return;
          try {
            text += decoder.decode();
          } catch {
            fail(new Error(`Invalid UTF-8 in remote resource: ${displayUrl}`));
            return;
          }
          streamEnded = true;
          if (stream === res) {
            resEnded = true;
          }
          maybeFinish();
        });
        res.on('close', () => {
          if (!settled && !res.complete) {
            fail(new Error(`Incomplete response while fetching ${displayUrl}`));
          }
        });
      },
    );

    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (error) => {
      if (signal.aborted) {
        onAbort();
        return;
      }
      fail(error);
    });
    req.end();
  });
}

export async function fetchRemoteResource(src, options = {}) {
  const {
    mappings,
    resolved,
    onMappedFile,
    timeoutMs = REMOTE_TIMEOUT_MS,
    maxBytes = MAX_REMOTE_BYTES,
    maxRedirects = MAX_REDIRECTS,
  } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(
      new Error(`Timed out fetching ${formatDiagnosticUrl(src)}`),
    );
  }, timeoutMs);

  let currentUrl = src;
  try {
    for (let hop = 0;; hop++) {
      let parsedUrl;
      try {
        parsedUrl = new URL(currentUrl);
      } catch {
        throw new Error(
          `Unsupported remote URL: ${formatDiagnosticUrl(currentUrl)}`,
        );
      }
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        throw new Error(
          `Only http(s) URLs can be fetched with --allow-remote: ${
            formatDiagnosticUrl(currentUrl)
          }`,
        );
      }

      const result = await fetchSingleHop(
        parsedUrl,
        controller.signal,
        maxBytes,
      );
      if (result.kind === 'body') {
        return result.text;
      }

      if (hop >= maxRedirects) {
        throw new Error(
          `Too many redirects while fetching ${formatDiagnosticUrl(src)}`,
        );
      }
      let nextUrl;
      try {
        nextUrl = new URL(result.location, parsedUrl);
      } catch {
        throw new Error(
          `Invalid redirect URL for ${formatDiagnosticUrl(src)}`,
        );
      }
      if (nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') {
        throw new Error(
          `Blocked redirect to non-http(s) URL for ${
            formatDiagnosticUrl(src)
          }: ${formatDiagnosticUrl(nextUrl.href)}`,
        );
      }
      const mappedFile = mappings?.get(nextUrl.href);
      if (mappedFile !== undefined) {
        onMappedFile?.(mappedFile);
        return readFileSync(mappedFile, 'utf8');
      }
      const cached = resolved?.get(nextUrl.href);
      if (cached !== undefined) {
        return cached;
      }
      currentUrl = nextUrl.href;
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveExternalResources(
  source,
  mappings,
  allowRemote,
  options = {},
) {
  const { onMappedFile } = options;
  const parsed = parseLynxXMLResources(source);
  if (!parsed.success) {
    throw new Error(parsed.error.formattedMessage);
  }
  const externalUrls = new Set();
  for (const resource of parsed.resources) {
    if (resource.src === undefined) continue;
    if (resource.async) {
      throw new Error(
        `Cannot merge async ${resource.kind} resource: ${
          formatDiagnosticUrl(resource.src)
        }`,
      );
    }
    externalUrls.add(resource.src);
  }
  if (externalUrls.size === 0) {
    return undefined;
  }
  const resolved = new Map();
  for (const src of externalUrls) {
    const mappedFile = mappings.get(src);
    if (mappedFile !== undefined) {
      onMappedFile?.(mappedFile);
      resolved.set(src, readFileSync(mappedFile, 'utf8'));
      continue;
    }
    if (allowRemote) {
      resolved.set(
        src,
        await fetchRemoteResource(src, { mappings, resolved, onMappedFile }),
      );
      continue;
    }
    throw new Error(
      `Unresolved external resource: ${
        formatDiagnosticUrl(src)
      }. Map it with --map <url>=<file> or pass --allow-remote.`,
    );
  }
  return resolved;
}
