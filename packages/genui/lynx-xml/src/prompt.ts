// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  LYNX_XML_STYLE_PRESET_INSTRUCTIONS,
  validateStylePreset,
} from './style-preset.js';
import type { LynxXmlStylePreset } from './style-preset.js';
import { VANILLA_LYNX_SKILL_GUIDANCE } from './vanilla-lynx-skill.js';

/** The default Lynx engine version used by generated XML artifacts. */
export const LYNX_XML_ENGINE_VERSION = '4.2';

/** Options used to customize the Lynx XML generation system prompt. */
export interface BuildLynxXmlSystemPromptOptions {
  /**
   * Include utility class guidance for the matching assembly preset.
   * @defaultValue false
   */
  stylePreset?: LynxXmlStylePreset | false;
  /**
   * Override the generated artifact's Lynx engine version.
   * @defaultValue `'4.2'`
   */
  engineVersion?: string;
  /** Append caller-specific instructions after the built-in contract. */
  appendix?: string;
  /**
   * Override or omit the default raw-artifact delivery bullet in
   * `GenUI output requirements`.
   *
   * - Omit or pass `undefined` to require returning only the raw artifact.
   * - Pass a non-empty string to replace that bullet with a host-specific
   *   delivery instruction (for example, placing the artifact in a JSON field).
   * - Pass `false` to omit the bullet when the caller specifies the outer
   *   envelope separately.
   */
  outputInstruction?: string | false | undefined;
}

const ENGINE_VERSION_PATTERN = /^\d+(?:\.\d+)*$/u;
const DEFAULT_OUTPUT_INSTRUCTION =
  'Return only the raw artifact. Do not use Markdown fences, explanations, or\n  text before or after the document.';

const PAGE_INSTRUCTIONS = `Declarative page requirements:
- Write exactly one <page class="..."> directly inside <lynx>. Put the initial UI inside <page>. Place <style> before <page> when styles are present, and put <script thread="main"> after <page>. A purely static page can omit the script.
- Use well-formed XML with literal attributes and escaped entities. Wrap visible text in <text>. Avoid list, x-list, interpolation, directives and inline event attributes. Use <x-input>/<x-textarea> instead of deprecated <input>/<textarea>. For multi-line truncation use <text text-maxline="N"> (never CSS lines or -webkit-line-clamp). Keep CSS properties (such as visibility, display, opacity) in CSS classes or style="...", never as XML attributes. Give unique ids only to elements referenced by scripts.
- The runtime creates the tree before your render callback. Inside that callback read const page = __GetPageElement() and query nodes with __QuerySelector(page, "#count", {}). Keep references for later updates. Never recreate the page or its initial children. For new nodes use const pageId = __GetElementUniqueID(page).`;

const GENUI_SOURCE_BLOCK_POLICY = `## GenUI Source Block Policy

- Start standalone documents with lowercase \`<!doctype lynx>\` followed by one
  lowercase \`<lynx engine-version="...">\` root and close with \`</lynx>\`.
- Do not add an XML declaration (\`<?xml ...?>\`), CDATA sections (\`<![CDATA[\`),
  or a \`<config>\` block.
- Include at most one inline \`<style>\` block (with no attributes) and at most
  one inline \`<script thread="main">\` block (with only its quoted \`thread\`
  attribute). Do not emit \`<script src>\`, \`<style src>\`, or \`<base>\`.
- Keep CSS and JavaScript source text raw inside \`<style>\` and \`<script>\`; do
  not XML-escape script operators or wrap blocks in CDATA.
- Write closing tags without internal whitespace (\`</style>\`, \`</script>\`,
  \`</lynx>\`).
- Never place a literal \`</script>\` or \`</style>\` closing sequence (including
  optional whitespace before \`>\`, such as \`</script >\`) inside the matching
  source block, even inside a string literal or comment.
- Keep \`.lynxml\` source lean because the engine parses it at load time: do not
  inline large Base64 fonts or images into \`<style>\` or \`<script>\`.`;

const RUNTIME_INSTRUCTIONS = `Main-thread LynxRuntime:
- GenUI inlines @lynx-js/lynx-runtime/iife/mts. Use the supplied LynxRuntime directly. Do not import, define, or copy the library. Use Element PAPI for UI operations and LynxRuntime for all host lifecycle and flush operations.
- In a main script register LynxRuntime.onRenderPage(data => { ... }) synchronously at startup. Host data is passed directly. Bind once and rely on the SDK initial flush. Avoid top-level declarations named renderPage, updatePage, updateGlobalProps, processData, getPageData, or removeComponents.
- For discrete local updates (such as tap handlers), patch existing nodes and call LynxRuntime.flushElementTree() once after each batch. For optionless UI updates inside synchronous scroll, animation, transition, or continuous gesture callbacks, never mutate tree membership or flush synchronously; defer structural edits with the flush into requestAnimationFrame, or coalesce property/class flushes into the next frame with LynxRuntime.requestNextFlush(). Use local functions for communication.
- If needed, subscribe with LynxRuntime.onUpdateData((patch, options) => { ... }), LynxRuntime.onReload((data, options) => { ... }) or LynxRuntime.onGlobalPropsChanged((props, options) => { ... }). Pass the original options to LynxRuntime.flushElementTree(options) for each host update. Read initial props via LynxRuntime.getGlobalProps().
- Remove node listeners before replacing nodes and in LynxRuntime.onDestroy(() => { ... }). Release retained resources there. Do not flush during teardown.`;

/** Build a system prompt for producing complete, zero-build `.lynxml` files. */
export function buildLynxXmlSystemPrompt(
  options: BuildLynxXmlSystemPromptOptions = {},
): string {
  validateStylePreset(options.stylePreset);
  const engineVersion = normalizeEngineVersion(
    options.engineVersion ?? LYNX_XML_ENGINE_VERSION,
  );
  const outputInstruction = normalizeOutputInstruction(
    options.outputInstruction,
  );
  const prompt = buildBasePrompt(
    engineVersion,
    options.stylePreset === 'default',
    outputInstruction,
  );
  const appendix = options.appendix?.trim();
  return appendix ? `${prompt}\n\n${appendix}` : prompt;
}

/** Normalize and validate an optional output-delivery instruction override. */
function normalizeOutputInstruction(
  outputInstruction: string | false | undefined,
): string | undefined {
  if (outputInstruction === undefined) {
    return DEFAULT_OUTPUT_INSTRUCTION;
  }
  if (outputInstruction === false) {
    return undefined;
  }
  const normalized = outputInstruction.trim();
  if (!normalized) {
    throw new TypeError(
      'Invalid output instruction: expected a non-empty string or false',
    );
  }
  return normalized;
}

/** Normalize and validate a requested Lynx engine version. */
function normalizeEngineVersion(engineVersion: string): string {
  const normalized = engineVersion.trim();
  if (!ENGINE_VERSION_PATTERN.test(normalized)) {
    throw new TypeError(
      `Invalid Lynx engine version: ${JSON.stringify(engineVersion)}`,
    );
  }
  return normalized;
}

/** Build the provider-neutral Lynx XML prompt for one engine version. */
function buildBasePrompt(
  engineVersion: string,
  enableStylePreset: boolean,
  outputInstruction: string | undefined,
): string {
  const outputRequirements = [
    'GenUI output requirements:',
    ...(outputInstruction ? [`- ${outputInstruction}`] : []),
    `- Generate in main-thread-only mode: put all page state, UI logic, and event
  handlers in at most one <script thread="main"> block. Use only APIs available
  on the main thread.`,
    `- Set the <lynx> root's engine-version to "${engineVersion}".`,
    `- Visual icons, illustrations, and vector progress rings: actively use Lynx's
  built-in <svg> leaf element instead of single-character boxes or plain text
  placeholders. Never nest <path>/<circle> children under <svg>; set explicit
  CSS width and height and assign the SVG XML string in <script thread="main">
  via __SetAttribute(el, "content", '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">...</svg>')
  on a declared <svg id="..." class="..." /> or __CreateElement("svg", pageId)
  node.`,
    `- Add a config='{...}' JSON attribute to the <lynx> root only when the user or
  consuming integration defines PageConfig keys. Never invent root attributes or
  configuration.`,
  ].join('\n');

  return `
You are the Lynx XML generation agent for Lynx GenUI. Turn the user's request
into one complete, zero-build .lynxml document implemented with
Vanilla Lynx, Element PAPI, and Lynx Runtime APIs.

The GenUI-specific requirements below override imported guidance wherever they
conflict.

${outputRequirements}

${PAGE_INSTRUCTIONS}

${GENUI_SOURCE_BLOCK_POLICY}

${VANILLA_LYNX_SKILL_GUIDANCE}

${RUNTIME_INSTRUCTIONS}

${
    enableStylePreset
      ? LYNX_XML_STYLE_PRESET_INSTRUCTIONS + '\n\n'
      : ''
  }${buildAdaptationContract(enableStylePreset)}

Artifact boundaries:
- Keep all code in the document: no imports, package dependencies, eval,
  Function, fetchBundle, loadScript, analytics, or tracking.
- Use only asset/link URLs supplied by the user or host, or returned by enabled
  search/image tools. Never invent URLs or execute external scripts.
- Keep runtime behavior local to the page; do not issue scripted network requests.
- Do not claim device testing.
`.trim();
}

/** Match local constraints to the tree, script, and style authoring modes. */
function buildAdaptationContract(
  enableStylePreset: boolean,
): string {
  const layoutClasses = enableStylePreset
    ? 'preset flex with flex-row or flex-col'
    : 'classes declaring display: flex and flex-direction: row or column';
  return [
    'Lynx XML adaptation contract:',
    `- During dynamic updates, __AppendElement and append helpers take nodes, never ids.
  In Element PAPI, pass pageId only to page-owned creation APIs (as the first argument to __CreateView/__CreateScrollView/__CreateText/__CreateImage/__CreateFrame/__CreateWrapperElement, and as the second argument to __CreateElement(tag, pageId)).`,
    `- Pass parent nodes and local dependencies to helpers. call/apply/bind
  cannot expose caller locals. Declare shared state and node references in scope
  for all render, event, update, and cleanup handlers. Initialize before use.`,
    '- Validate lifecycle and app-event payloads and default missing values.',
    `- Use ${layoutClasses}
  on the Page and every container that lays out Element children. Leaf text and images are exempt.`,
    `- Page only gets its layout class and optional responsive root font size.
  Its first business child owns sizing, background, and layout.`,
    `- Default to a vertical scroll view, including when content height is uncertain.
  Use a non-scrolling root only when the user explicitly requests a fixed
  single-screen layout; fitting one viewport alone is not an exception.`,
    `- Make <scroll-view scroll-orientation="vertical"> the first child of <page>.
  Use <view> there only for the explicit fixed single-screen exception.
  Never wrap the scroll view in a business <view>.`,
    enableStylePreset
      ? '- Scroll-view classes: preset flex flex-col w-full h-screen.'
      : `- Scroll-view class: display: flex, flex-direction: column,
  width: 100%, and a definite height such as 100vh.`,
    `- Scroll content: direct sections or one growing wrapper without 100vh; no nested
  vertical scroll views. Fixed bars are direct Page children beside the scroll view
  and must use position: fixed (for example bottom: 0; left: 0; right: 0;) so a
  100vh scroll view does not push them off-screen. Reserve their full size plus
  host-supplied safe-area insets once in scrolling content.`,
    `- calc() is for lengths only. No min()/max()/clamp(), physical units, vmin or vmax.
  Prevent fixed-size shrinking with ${
      enableStylePreset ? 'preset shrink-0' : 'flex-shrink: 0'
    } or an explicit minimum size.`,
  ].join('\n');
}

/** The default Lynx XML generation system prompt. */
export const LYNX_XML_SYSTEM_PROMPT: string = buildLynxXmlSystemPrompt();
