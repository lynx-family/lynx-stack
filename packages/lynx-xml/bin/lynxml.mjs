#!/usr/bin/env node
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { parseArgs } from 'node:util';

import { compileLynxXMLPage } from '@lynx-js/lynx-xml/transform';

const usage =
  `Usage: lynxml build --target lynx [file.page.lynxml|-] [-o <file|->]

Build a standalone Lynx XML document from a declarative page.
Omit the input when the current directory contains one .page.lynxml file.
By default file.page.lynxml becomes file.lynxml. Use - to read from stdin
or write to stdout. Use -o or --output to select a destination.`;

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

function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      target: { type: 'string' },
      output: { type: 'string', short: 'o' },
    },
  });
  if (values.help) {
    console.info(usage);
    return;
  }

  const [command, file] = positionals;
  if (command !== 'build' || positionals.length > 2 || !values.target) {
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
  if (input !== '-' && output !== '-' && existsSync(output)) {
    const source = statSync(input);
    const target = statSync(output);
    if (source.dev === target.dev && source.ino === target.ino) {
      throw new Error('Input and output must be different files.');
    }
  }

  const result = compileLynxXMLPage(
    readFileSync(input === '-' ? 0 : input, 'utf8'),
  );
  if (!result.success) throw new Error(result.message);
  if (output === '-') {
    process.stdout.write(result.xml);
  } else {
    writeFileSync(output, result.xml);
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
