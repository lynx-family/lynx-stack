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
import { parseArgs } from 'node:util';

import {
  parseLynxXMLResources,
  validateLynxXMLPage,
} from '@lynx-js/lynx-xml/parser';
import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const usage = `Usage:
  lynxml check <file|->
  lynxml build --target lynx [--preserve-page] [--merge-resources] [file.page.lynxml|-] [-o <file|->]

Commands:
  check   Validate Lynx XML syntax and declarative <page> semantics without executing scripts.
  build   Prepare standalone Lynx XML for the target host. By default, compile <page> into a main-thread script.

Options for build:
  --target lynx       Required target for standalone Lynx XML output.
  --preserve-page     Keep <page> when the host supports it.
  --merge-resources   Merge inline scripts per thread and styles in declaration order.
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

function runBuild(file, values) {
  if (!values.target) {
    throw new Error(usage);
  }
  if (values.target !== 'lynx') {
    throw new Error(
      `Unsupported target '${values.target}'. Use --target lynx.`,
    );
  }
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

  const result = compileLynxXMLPage(
    readFileSync(input === '-' ? 0 : input, 'utf8'),
    {
      preservePage: values['preserve-page'],
      mergeResources: values['merge-resources'],
    },
  );
  if (!result.success) throw new Error(result.message);
  if (output === '-') {
    process.stdout.write(result.xml);
  } else {
    writeFileSync(output, result.xml);
  }
}

function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      target: { type: 'string' },
      'preserve-page': { type: 'boolean' },
      'merge-resources': { type: 'boolean' },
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
    runBuild(file, values);
    return;
  }
  throw new Error(usage);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
