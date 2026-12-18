#!/usr/bin/env node
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkLynxmlSource } from './check-lynxml-core.js';
import type { CheckIssue } from './check-lynxml-core.js';

export {
  checkLynxmlSource,
  type CheckIssue,
  type CheckResult,
  type IssueCode,
  type ScriptThread,
} from './check-lynxml-core.js';

function formatUsage(): string {
  return [
    'Usage: node check-lynxml.mjs [--json] <file.lynxml|-> [...]',
    '',
    'Statically validates build-free Lynx XML (.lynxml) artifacts:',
    '  - Document envelope (`<!doctype lynx>`, `<lynx engine-version="..." [config=\'...\']>`, canonical block order)',
    '  - JavaScript syntax in `<script thread="main">` and `<script thread="background">`',
    '  - Thread-specific Lynx global allowlists and forbidden APIs',
  ].join('\n');
}

function runCli(argv: string[]): void {
  let jsonOutput = false;
  const targets: string[] = [];

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.info(formatUsage());
      return;
    }
    if (arg === '--json') {
      jsonOutput = true;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      console.error(`Unknown option: ${arg}\n\n${formatUsage()}`);
      process.exitCode = 1;
      return;
    }
    targets.push(arg);
  }

  if (targets.length === 0) {
    console.error(formatUsage());
    process.exitCode = 1;
    return;
  }

  const fileReports: Array<{
    file: string;
    ok: boolean;
    issues: CheckIssue[];
  }> = [];
  let allOk = true;

  for (const target of targets) {
    const displayFile = target === '-' ? '<stdin>' : target;
    let source: string;
    try {
      source = target === '-'
        ? readFileSync(0, 'utf8')
        : readFileSync(resolve(target), 'utf8');
    } catch (error) {
      allOk = false;
      const message = error instanceof Error ? error.message : String(error);
      fileReports.push({
        file: displayFile,
        ok: false,
        issues: [
          {
            line: 1,
            column: 1,
            code: 'envelope-error',
            message: `Failed to read file: ${message}`,
          },
        ],
      });
      continue;
    }

    const result = checkLynxmlSource(source);
    if (!result.ok) {
      allOk = false;
    }
    fileReports.push({
      file: displayFile,
      ok: result.ok,
      issues: result.issues,
    });
  }

  if (jsonOutput) {
    console.info(
      JSON.stringify(
        {
          ok: allOk,
          files: fileReports,
        },
        null,
        2,
      ),
    );
  } else {
    for (const report of fileReports) {
      if (report.ok) {
        console.info(`OK ${report.file}`);
        continue;
      }
      const shownHints = new Set<string>();
      for (const issue of report.issues) {
        const scopeLabel = issue.thread === undefined
          ? issue.code
          : `${issue.code}/${issue.thread}`;
        console.error(
          `${report.file}:${issue.line}:${issue.column} error [${scopeLabel}] ${issue.message}`,
        );
        if (issue.hint !== undefined && !shownHints.has(issue.hint)) {
          shownHints.add(issue.hint);
          console.error(`  Hint: ${issue.hint}`);
        }
      }
    }
  }

  if (!allOk) {
    process.exitCode = 1;
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return (
      realpathSync(resolve(entry))
        === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return resolve(entry) === resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2));
}
