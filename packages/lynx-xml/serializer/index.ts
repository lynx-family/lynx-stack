// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/**
 * Serialize rendered page markup and resources into a Lynx XML document.
 *
 * @packageDocumentation
 */

/**
 * An external stylesheet loaded by the Lynx host.
 *
 * @public
 */
export interface LynxXMLStyleResource {
  /** Absolute URL or a URL relative to `baseHref`. */
  src: string;
}

/**
 * An external script loaded by the Lynx host.
 *
 * @public
 */
export interface LynxXMLScriptResource {
  /** Absolute URL or a URL relative to `baseHref`. */
  src: string;
  /**
   * Emit the boolean `async` attribute on the script.
   *
   * @defaultValue `false`
   */
  async?: boolean | undefined;
}

/**
 * Page markup, document settings, and resources for {@link serializeLynxXML}.
 *
 * @public
 */
export interface SerializeLynxXMLOptions {
  /** Already serialized children of the single `<page>` element, inserted verbatim. */
  page: string;
  /** Attributes on the enclosing `<page>` element. */
  pageAttributes?: Record<string, string | boolean> | undefined;
  /**
   * Target Lynx engine version.
   *
   * @defaultValue `'4.2'`
   */
  engineVersion?: string | undefined;
  /** JSON configuration for the root `<lynx>` element. */
  config?: Record<string, unknown> | undefined;
  /** Base URL used to resolve relative resource references. */
  baseHref?: string | undefined;
  /** Inline CSS or external stylesheets in document order. */
  styles?: Array<string | LynxXMLStyleResource> | undefined;
  /** Inline code or external scripts for the main thread. */
  mainScripts?: Array<string | LynxXMLScriptResource> | undefined;
  /** Inline code or external scripts for the background thread. */
  backgroundScripts?: Array<string | LynxXMLScriptResource> | undefined;
}

const requiredValueAttrs = new Set(['id', 'class', 'style']);

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function pageOpeningTag(attributes: Record<string, string | boolean>): string {
  let tag = '<page';
  for (const [name, value] of Object.entries(attributes)) {
    if (
      requiredValueAttrs.has(name.toLowerCase())
      && (value === '' || value === true)
    ) continue;
    if (!/^[a-z][\w:-]*$/i.test(name)) {
      throw new TypeError(`Invalid page attribute name: ${name}`);
    }
    tag += value === true
      ? ` ${name}`
      : ` ${name}="${escapeAttribute(String(value))}"`;
  }
  return tag + '>';
}

function scriptTag(
  thread: 'main' | 'background',
  script: string | LynxXMLScriptResource,
): string {
  const tag = `<script thread="${thread}"`;
  if (typeof script !== 'string') {
    return `${tag} src="${escapeAttribute(script.src)}"${
      script.async ? ' async' : ''
    } />`;
  }
  const body = script.trim()
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
    .replace(/<\/(script)>/gi, '<\\/$1>');
  return `${tag}>\n${body}\n  </script>`;
}

/**
 * Assemble a single-file Lynx XML document without parsing or re-escaping its page markup.
 * Supply trusted markup and inline code. Attribute values are escaped by the serializer.
 *
 * @example
 * ```ts
 * const xml = serializeLynxXML({
 *   page: '<text>Tea &amp; coffee</text>',
 *   pageAttributes: { id: 'home' },
 *   styles: ['text { color: red; }'],
 * });
 * ```
 *
 * @public
 */
export function serializeLynxXML({
  page,
  pageAttributes = {},
  engineVersion = '4.2',
  config,
  baseHref,
  styles = [],
  mainScripts = [],
  backgroundScripts = [],
}: SerializeLynxXMLOptions): string {
  // The root parser reads config as JSON directly, without decoding XML entities.
  const configAttr = config
    ? ` config='${JSON.stringify(config).replaceAll('\'', '\\u0027')}'`
    : '';
  const sections: string[] = [];
  if (baseHref) sections.push(`<base href="${escapeAttribute(baseHref)}" />`);
  for (const style of styles) {
    sections.push(
      typeof style === 'string'
        ? `<style>\n${
          style.trim().replace(/<\/(style)>/gi, '<\\/$1>')
        }\n  </style>`
        : `<style src="${escapeAttribute(style.src)}" />`,
    );
  }
  sections.push(`${pageOpeningTag(pageAttributes)}\n    ${page}\n  </page>`);
  for (const script of mainScripts) sections.push(scriptTag('main', script));
  for (const script of backgroundScripts) {
    sections.push(scriptTag('background', script));
  }

  return [
    '<!doctype lynx>',
    `<lynx engine-version="${escapeAttribute(engineVersion)}"${configAttr}>`,
    '  ' + sections.join('\n\n  '),
    '</lynx>',
    '',
  ].join('\n');
}
