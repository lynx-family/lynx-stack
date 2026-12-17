// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { parseLynxXML } from '@lynx-js/lynx-xml/parser';
import { checkLynxmlSource } from '@lynx-js/skill-vanilla-lynx/checker';
import type {
  CheckIssue,
  CheckResult,
  IssueCode,
  ScriptThread,
} from '@lynx-js/skill-vanilla-lynx/checker';

export type LynxXmlScriptThread = ScriptThread;
export type LynxXmlIssueCode = IssueCode;
export type LynxXmlValidationIssue = CheckIssue;
export type LynxXmlValidationResult = CheckResult;

/** Options for static validation of a compiled `.lynxml` artifact. */
export interface ValidateLynxXmlArtifactOptions {
  /**
   * Reject `<script thread="background">` blocks (for main-thread-only GenUI
   * generation contracts).
   * @defaultValue false
   */
  disallowBackgroundScript?: boolean | undefined;
}

/** Options for formatting static validation diagnostics. */
export interface FormatLynxXmlValidationIssuesOptions {
  /**
   * Include `line:column` positions from the validated artifact.
   * Set to `false` when presenting diagnostics against pre-assembly model output.
   * @defaultValue true
   */
  includePositions?: boolean | undefined;
  /**
   * Adapt checker hints to GenUI's declarative `<page>` and `LynxRuntime`
   * main-thread-only generation contract without recommending background
   * scripts, network requests, external bundles, or raw host lifecycle APIs.
   * @defaultValue false
   */
  genuiContract?: boolean | undefined;
}

const GENUI_CONFLICTING_HINT_PATTERN =
  /thread="background"|background thread|fetchBundle|loadScript|NativeModules|lynx\.getEngine|lynx\.getNative|__CreatePage|__FlushElementTree/iu;

function resolveIssueHint(
  issue: LynxXmlValidationIssue,
  options: FormatLynxXmlValidationIssuesOptions,
): string | undefined {
  if (options.genuiContract !== true) {
    return issue.hint;
  }

  let hint: string | undefined;

  if (issue.code === 'wrong-thread-global') {
    hint =
      'Keep all logic self-contained in `<script thread="main">` using local state and main-thread APIs only; do not add a background script or issue network or native module requests.';
  } else if (issue.code === 'unsupported-syntax') {
    hint =
      'Keep all JavaScript inline as classic script statements inside `<script thread="main">`; do not use imports, exports, or external bundles.';
  } else if (issue.code === 'forbidden-api') {
    hint =
      'Use `__AddEventListener`, `__SetInlineStyles`, and imperative JS loops/conditionals with `__ReplaceElements` (then `LynxRuntime.flushElementTree()`) instead.';
  } else if (issue.code === 'envelope-error') {
    if (issue.message.includes('main-thread-only')) {
      hint =
        'Remove the background script block and keep all logic in `<script thread="main">`.';
    } else if (issue.hint?.includes('thread="background"')) {
      hint =
        'Include `<page>`, optional `<style>`, and at most one `<script thread="main">` directly inside `<lynx>`.';
    } else if (issue.hint?.includes('__CreatePage')) {
      hint =
        'Declare the initial UI in `<page>` and register `LynxRuntime.onRenderPage(...)` in `<script thread="main">` (or omit the script for a static page).';
    } else {
      hint = issue.hint;
    }
  } else if (issue.code === 'undeclared-global') {
    switch (issue.symbol) {
      case 'document':
        hint =
          'Declare initial UI in `<page>`, read the root with `__GetPageElement()` inside `LynxRuntime.onRenderPage(...)`, and mutate dynamic nodes with Element PAPI (`__QuerySelector`, `__CreateView`, `__CreateText`, etc.) instead of `document`.';
        break;
      case 'getElementById':
        hint =
          'Query declared `<page>` nodes with `__QuerySelector(page, "#id", {})` inside `LynxRuntime.onRenderPage(...)` instead of calling `getElementById`.';
        break;
      case 'React':
        hint =
          'ReactLynx is not available in Vanilla Lynx artifacts; author declarative `<page>` markup and mutate dynamic nodes with Element PAPI and `LynxRuntime`.';
        break;
      case 'processData':
        hint = undefined;
        break;
      case 'WebSocket':
      case 'XMLHttpRequest':
        hint =
          `\`${issue.symbol}\` is unavailable; keep all data and interactions local inside \`<script thread="main">\` without network requests.`;
        break;
      case 'require':
      case 'module':
      case 'exports':
        hint =
          'Keep all JavaScript inline inside `<script thread="main">`; do not use CommonJS modules or external bundles.';
        break;
      case 'SystemInfo':
      case 'navigator':
        hint =
          'Read platform/device metadata from `lynx.SystemInfo` in `<script thread="main">`.';
        break;
      case 'queueMicrotask':
        hint =
          'Global `queueMicrotask` is not defined across Lynx runtimes; use `Promise.resolve().then(...)`.';
        break;
      case 'localStorage':
        hint =
          '`localStorage` is undefined in Lynx; keep state in script scope or use `lynx.setSessionStorageItem` / `lynx.getSessionStorageItem`.';
        break;
      case 'TextEncoder':
        hint =
          '`TextEncoder` is not a supported Lynx global in `.lynxml` scripts; pass strings directly or encode UTF-8 bytes in JS (`Uint8Array`).';
        break;
      case 'getNapiLoader':
        hint =
          '`getNapiLoader` is unavailable in main-thread GenUI artifacts; keep logic in standard JavaScript inside `<script thread="main">`.';
        break;
      case '__globalProps':
      case 'updateGlobalProps':
        hint =
          'Read initial GlobalProps via `LynxRuntime.getGlobalProps()` and subscribe to updates with `LynxRuntime.onGlobalPropsChanged(...)`.';
        break;
      default:
        hint = issue.hint;
        break;
    }
  } else {
    hint = issue.hint;
  }

  if (hint === undefined) return undefined;
  if (hint === issue.hint && GENUI_CONFLICTING_HINT_PATTERN.test(hint)) {
    return undefined;
  }
  return hint;
}

/**
 * Statically validate a standalone `.lynxml` artifact using the Vanilla Lynx
 * skill checker (envelope, canonical block order, JavaScript syntax,
 * compiler-only or legacy Element PAPI globals, and thread-specific global
 * allowlists). Convert declarative `<page>` documents with
 * `toNativeLynxXmlArtifact` first. Does not execute code, validate CSS, or
 * guarantee runtime rendering.
 */
export function validateLynxXmlArtifact(
  source: string,
  options: ValidateLynxXmlArtifactOptions = {},
): LynxXmlValidationResult {
  const result = checkLynxmlSource(source);
  if (options.disallowBackgroundScript === true) {
    const parsed = parseLynxXML(source);
    if (parsed.success && parsed.backgroundThreadScript !== undefined) {
      return {
        ok: false,
        issues: [
          {
            code: 'envelope-error',
            line: 1,
            column: 1,
            message:
              'GenUI Lynx XML artifacts must be main-thread-only; `<script thread="background">` is not allowed.',
            hint:
              'Remove the background script block and keep all logic in `<script thread="main">`.',
          },
          ...result.issues,
        ],
      };
    }
  }
  return result;
}

/**
 * Format static validation issues into concise, deduplicated diagnostic lines
 * suitable for repair prompts and logs.
 */
export function formatLynxXmlValidationIssues(
  issues: readonly LynxXmlValidationIssue[],
  options: FormatLynxXmlValidationIssuesOptions = {},
): string[] {
  const includePositions = options.includePositions !== false;
  const lines: string[] = [];
  const shownLines = new Set<string>();
  const shownHints = new Set<string>();
  for (const issue of issues) {
    const scope = issue.thread === undefined
      ? issue.code
      : `${issue.code}/${issue.thread}`;
    const line = includePositions
      ? `line ${issue.line}:${issue.column} [${scope}] ${issue.message}`
      : `[${scope}] ${issue.message}`;
    if (includePositions || !shownLines.has(line)) {
      shownLines.add(line);
      lines.push(line);
    }
    const hint = resolveIssueHint(issue, options);
    if (hint !== undefined && !shownHints.has(hint)) {
      shownHints.add(hint);
      lines.push(`Hint: ${hint}`);
    }
  }
  return lines;
}
