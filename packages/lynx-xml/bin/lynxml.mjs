#!/usr/bin/env node
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { resolve as resolvePath } from 'node:path';
import { parseArgs } from 'node:util';

import {
  parseLynxXMLResources,
  validateLynxXMLPage,
} from '@lynx-js/lynx-xml/parser';
import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const REMOTE_TIMEOUT_MS = 15_000;
const MAX_REMOTE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const usage = `Usage:
  lynxml check <file|->
  lynxml build --target lynx [--preserve-page] [--merge-resources] [--map <url>=<file>] [--allow-remote] [file.page.lynxml|-] [-o <file|->]

Commands:
  check   Validate Lynx XML syntax and declarative <page> semantics without executing scripts.
  build   Prepare standalone Lynx XML for the target host. By default, compile <page> into a main-thread script.

Options for build:
  --target lynx       Required target for standalone Lynx XML output.
  --preserve-page     Keep <page> when the host supports it.
  --merge-resources   Merge inline scripts per thread and styles in declaration order.
  --map <url>=<file>  Map an external src URL to a local file when using --merge-resources (repeatable).
  --allow-remote      Allow fetching unmapped http(s) src URLs when using --merge-resources.
  -o, --output <path> Output path or - for stdout. Omit the input when the current directory contains one .page.lynxml file.`;

function findPage() {
  const pages = readdirSync('.', { withFileTypes: true }).filter(
    entry => entry.isFile() && entry.name.endsWith('.page.lynxml'),
  );
  if (pages.length !== 1) {
    throw new Error(
      `Found ${pages.length} .page.lynxml files. Specify an input file or - for stdin.`,
    );
  }
  return pages[0].name;
}

function runCheck(file, values) {
  if (
    !file || values.target !== undefined || values.output !== undefined
    || values['preserve-page'] || values['merge-resources']
    || values['allow-remote'] || (values.map && values.map.length > 0)
  ) {
    throw new Error(usage);
  }
  const source = readFileSync(file === '-' ? 0 : file, 'utf8');
  const parsed = parseLynxXMLResources(source);
  if (!parsed.success) {
    throw new Error(parsed.error.formattedMessage);
  }
  if (parsed.page) {
    const validated = validateLynxXMLPage(parsed.page);
    if (!validated.success) {
      throw new Error(validated.message);
    }
  }
}

function isSameFile(input, output) {
  const source = statSync(input, { bigint: true });
  const target = statSync(output, { bigint: true });
  if (source.dev !== target.dev || source.ino !== target.ino) {
    return false;
  }
  if (process.platform !== 'win32') {
    return true;
  }
  // On Windows, distinct files on container/virtual filesystems can still collide
  // on 0n or non-unique file IDs; verify canonical path or hard-link count.
  if (realpathSync.native(input) === realpathSync.native(output)) {
    return true;
  }
  return source.ino !== 0n && source.nlink > 1n && target.nlink > 1n;
}

function parseResourceMappings(entries) {
  const mappings = new Map();
  for (const entry of entries ?? []) {
    const sep = entry.indexOf('=');
    if (sep <= 0 || sep === entry.length - 1) {
      throw new Error(
        `Invalid --map value '${entry}'. Expected <url>=<local-file>.`,
      );
    }
    const rawUrl = entry.slice(0, sep);
    const localPath = entry.slice(sep + 1);
    let canonicalUrl;
    try {
      canonicalUrl = new URL(rawUrl).href;
    } catch {
      throw new Error(`Invalid --map URL '${rawUrl}'.`);
    }
    mappings.set(canonicalUrl, resolvePath(localPath));
  }
  return mappings;
}

function fetchRemoteResource(src, redirectsLeft = MAX_REDIRECTS) {
  let parsedUrl;
  try {
    parsedUrl = new URL(src);
  } catch {
    return Promise.reject(new Error(`Unsupported remote URL: ${src}`));
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    return Promise.reject(
      new Error(
        `Only http(s) URLs can be fetched with --allow-remote: ${src}`,
      ),
    );
  }
  const request = parsedUrl.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(parsedUrl, { timeout: REMOTE_TIMEOUT_MS }, (res) => {
      const status = res.statusCode ?? 0;
      if (
        status >= 300
        && status < 400
        && res.headers.location
      ) {
        res.resume();
        if (redirectsLeft <= 0) {
          reject(new Error(`Too many redirects while fetching ${src}`));
          return;
        }
        let nextUrl;
        try {
          nextUrl = new URL(res.headers.location, parsedUrl);
        } catch {
          reject(
            new Error(
              `Invalid redirect URL for ${src}: ${res.headers.location}`,
            ),
          );
          return;
        }
        if (nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') {
          reject(
            new Error(
              `Blocked redirect to non-http(s) URL for ${src}: ${nextUrl.href}`,
            ),
          );
          return;
        }
        fetchRemoteResource(nextUrl.href, redirectsLeft - 1).then(
          resolve,
          reject,
        );
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        reject(new Error(`Failed to fetch ${src}: HTTP ${status}`));
        return;
      }
      const contentLength = res.headers['content-length'];
      if (
        contentLength !== undefined && Number(contentLength) > MAX_REMOTE_BYTES
      ) {
        res.destroy();
        reject(
          new Error(
            `Remote resource exceeds ${MAX_REMOTE_BYTES} byte limit: ${src}`,
          ),
        );
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.byteLength;
        if (total > MAX_REMOTE_BYTES) {
          res.destroy();
          reject(
            new Error(
              `Remote resource exceeds ${MAX_REMOTE_BYTES} byte limit: ${src}`,
            ),
          );
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error(`Timed out fetching ${src}`));
    });
    req.on('error', reject);
    req.end();
  });
}

async function resolveExternalResources(source, mappings, allowRemote) {
  const parsed = parseLynxXMLResources(source);
  if (!parsed.success) {
    throw new Error(parsed.error.formattedMessage);
  }
  const externalUrls = new Set();
  for (const resource of parsed.resources) {
    if (resource.src === undefined) continue;
    if (resource.async) {
      throw new Error(
        `Cannot merge async ${resource.kind} resource: ${resource.src}`,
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
      resolved.set(src, readFileSync(mappedFile, 'utf8'));
      continue;
    }
    if (allowRemote) {
      resolved.set(src, await fetchRemoteResource(src));
      continue;
    }
    throw new Error(
      `Unresolved external resource: ${src}. Map it with --map ${src}=<file> or pass --allow-remote.`,
    );
  }
  return resolved;
}

async function runBuild(file, values) {
  if (!values.target) {
    throw new Error(usage);
  }
  if (values.target !== 'lynx') {
    throw new Error(
      `Unsupported target '${values.target}'. Use --target lynx.`,
    );
  }
  const hasMap = Boolean(values.map && values.map.length > 0);
  const allowRemote = Boolean(values['allow-remote']);
  if ((hasMap || allowRemote) && !values['merge-resources']) {
    throw new Error('--map and --allow-remote require --merge-resources.');
  }
  const mappings = parseResourceMappings(values.map);

  const input = file ?? findPage();
  if (!values.output && input !== '-' && !input.endsWith('.page.lynxml')) {
    throw new Error('Expected a .page.lynxml input or an explicit --output.');
  }
  const output = values.output ?? input.replace(/\.page\.lynxml$/, '.lynxml');
  if (
    input !== '-'
    && output !== '-'
    && existsSync(output)
    && isSameFile(input, output)
  ) {
    throw new Error('Input and output must be different files.');
  }

  const source = readFileSync(input === '-' ? 0 : input, 'utf8');
  const resolvedResources = values['merge-resources']
    ? await resolveExternalResources(source, mappings, allowRemote)
    : undefined;

  const result = compileLynxXMLPage(source, {
    preservePage: values['preserve-page'],
    mergeResources: values['merge-resources'],
    ...(resolvedResources ? { resolvedResources } : {}),
  });
  if (!result.success) throw new Error(result.message);
  if (output === '-') {
    process.stdout.write(result.xml);
  } else {
    writeFileSync(output, result.xml);
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      target: { type: 'string' },
      'preserve-page': { type: 'boolean' },
      'merge-resources': { type: 'boolean' },
      map: { type: 'string', multiple: true },
      'allow-remote': { type: 'boolean' },
      output: { type: 'string', short: 'o' },
    },
  });
  if (values.help) {
    console.info(usage);
    return;
  }

  const [command, file] = positionals;
  if (positionals.length > 2) {
    throw new Error(usage);
  }
  if (command === 'check') {
    runCheck(file, values);
    return;
  }
  if (command === 'build') {
    await runBuild(file, values);
    return;
  }
  throw new Error(usage);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
