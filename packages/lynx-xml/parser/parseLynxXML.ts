// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { decodeHTMLStrict } from 'entities/decode';
import { QuoteType, Tokenizer } from 'htmlparser2';

/**
 * The structured error describing why a document could not be parsed.
 *
 * @public
 */
export interface LynxXMLParseError {
  /**
   * The offset inside the source where the failure was detected, counted in
   * JavaScript string indices, i.e. UTF-16 code units. Note that the reference
   * implementation counts UTF-8 bytes instead, so for documents containing
   * non-ASCII text before the failure the two numbers differ.
   */
  offset: number;
  /**
   * The human readable reason, without the offset prefix.
   */
  message: string;
  /**
   * The full message, formatted exactly like the reference implementation:
   * `invalid TemplateBundle XML at offset <offset>: <message>`.
   */
  formattedMessage: string;
}

/**
 * A parsed attribute on an element inside `<page>`.
 *
 * @public
 */
export interface LynxXMLAttribute {
  /** The attribute name as written in the source. */
  name: string;
  /**
   * The decoded attribute value. Empty string when the attribute has no value
   * (`hasValue === false`) or an explicit empty value (`name=""`).
   */
  value: string;
  /** `true` when the attribute was written with `="..."` / `='...'`. */
  hasValue: boolean;
  /** Zero-based UTF-16 offset of the attribute name in the source document. */
  offset: number;
}

/**
 * A text node inside a `<page>` element tree.
 *
 * @public
 */
export interface LynxXMLTextNode {
  type: 'text';
  /** Decoded text content. */
  value: string;
  /** Zero-based UTF-16 offset of the text node start in the source document. */
  offset: number;
}

/**
 * An element node inside a `<page>` element tree.
 *
 * @public
 */
export interface LynxXMLElementNode {
  type: 'element';
  /** The element tag name as written in the source. */
  tag: string;
  /** Attributes in source order. */
  attributes: LynxXMLAttribute[];
  /** Child elements and text nodes in source order. */
  children: LynxXMLChildNode[];
  /** Zero-based UTF-16 offset of the element's `<` in the source document. */
  offset: number;
}

/**
 * A child node inside a {@link LynxXMLElementNode}.
 *
 * @public
 */
export type LynxXMLChildNode = LynxXMLElementNode | LynxXMLTextNode;

/**
 * Common fields present on every successful parse result.
 *
 * @public
 */
export interface LynxXMLParseSuccessBase {
  /** Indicates that parsing succeeded. */
  success: true;
  /** The engine version declared by the root `<lynx>` element. */
  engineVersion: string;
  /** The JSON object declared by the optional `config` attribute on `<lynx>`. */
  config?: Record<string, unknown>;
  /**
   * The content of the `<style>` section. `undefined` when the document has no
   * `<style>` section, which is legal.
   */
  style: string | undefined;
  /**
   * The content of the `<script thread="background">` section. `undefined`
   * when the document has no background script section, which is legal.
   */
  backgroundThreadScript: string | undefined;
}

/**
 * The result of a successful parse. A valid document carries either a required
 * `<script thread="main">`, or a declarative `<page>` tree with an optional
 * `<script thread="main">`.
 *
 * @public
 */
export type LynxXMLParseSuccess =
  | (LynxXMLParseSuccessBase & {
    page?: undefined;
    /** The content of the `<script thread="main">` section. */
    mainThreadScript: string;
  })
  | (LynxXMLParseSuccessBase & {
    /** The declarative `<page>` element tree. */
    page: LynxXMLElementNode;
    /**
     * The content of the `<script thread="main">` section, or `undefined` when
     * omitted on a static `<page>` document.
     */
    mainThreadScript: string | undefined;
  });

/**
 * The result of a failed parse.
 *
 * @public
 */
export interface LynxXMLParseFailure {
  /** Indicates that parsing failed. */
  success: false;
  /** The first syntax error in the document. */
  error: LynxXMLParseError;
}

/**
 * The discriminated union returned by {@link parseLynxXML}. Errors are returned
 * instead of thrown so that callers can forward them as `error` events.
 *
 * @public
 */
export type LynxXMLParseResult = LynxXMLParseSuccess | LynxXMLParseFailure;

const commentStart = '<!--';
const commentEnd = '-->';
const cdataStart = '<![CDATA[';
const lynxDoctype = '<!doctype lynx>';
const lynxRootClosingTag = '</lynx>';
const utf8ByteOrderMark = '\uFEFF';
// Lynx element names are lowercase; disallowing uppercase also prevents
// bypassing reserved-tag checks (`page`, `script`, `style`) or reaching
// case-insensitive HTML elements on Web.
const validTagName = /^[a-z][a-z0-9_-]*$/;
const validAttributeName = /^[a-z][\w:-]*$/i;

function isElementOpeningTag(
  source: string,
  position: number,
  tagName: string,
): boolean {
  if (
    position >= source.length || source[position] !== '<'
    || !source.startsWith(tagName, position + 1)
  ) {
    return false;
  }
  const boundary = position + tagName.length + 1;
  return boundary < source.length
    && (source[boundary] === '>'
      || source[boundary] === '/'
      || isASCIIWhitespace(source[boundary]!));
}

/**
 * The whitespace set of the reference implementation. Note that this is narrower than
 * what `String.prototype.trim` considers whitespace, therefore all trimming in
 * this module goes through {@link trimASCIIWhitespace}.
 */
function isASCIIWhitespace(value: string): boolean {
  return value === ' ' || value === '\t' || value === '\n' || value === '\r'
    || value === '\f';
}

function trimASCIIWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isASCIIWhitespace(value[start]!)) {
    start++;
  }
  while (end > start && isASCIIWhitespace(value[end - 1]!)) {
    end--;
  }
  return value.slice(start, end);
}

function isOpeningTag(
  source: string,
  position: number,
  tagName: string,
): boolean {
  if (
    position >= source.length || source[position] !== '<'
    || !source.startsWith(tagName, position + 1)
  ) {
    return false;
  }
  const boundary = position + tagName.length + 1;
  return boundary < source.length
    && (source[boundary] === '>' || isASCIIWhitespace(source[boundary]!));
}

function readQuotedAttribute(
  attributes: string,
  attributeName: string,
): string | undefined {
  if (!attributes.startsWith(attributeName)) {
    return undefined;
  }
  let rest = trimASCIIWhitespace(attributes.slice(attributeName.length));
  if (rest.length === 0 || !rest.startsWith('=')) {
    return undefined;
  }
  rest = trimASCIIWhitespace(rest.slice(1));
  const quote = rest[0];
  if (rest.length < 3 || (quote !== '"' && quote !== '\'')) {
    return undefined;
  }
  const closingQuote = rest.indexOf(quote, 1);
  if (closingQuote !== rest.length - 1 || closingQuote <= 1) {
    return undefined;
  }
  return rest.slice(1, closingQuote);
}

interface SectionSlot {
  assign: (content: string) => void;
  isSeen: () => boolean;
}

interface PendingElement {
  tag: string;
  offset: number;
  lastTokenEnd: number;
  attributes: LynxXMLAttribute[];
  seenAttributes: Set<string>;
}

interface PendingAttribute {
  name: string;
  offset: number;
  value: string;
}

class LynxXMLParser {
  #source: string;
  #position = 0;
  #engineVersion = '';
  #config?: Record<string, unknown>;
  #style: string | undefined;
  #page: LynxXMLElementNode | undefined;
  #mainThreadScript: string | undefined;
  #backgroundThreadScript: string | undefined;
  #rootClosed = false;
  #error: LynxXMLParseError | undefined;

  constructor(source: string) {
    this.#source = source;
  }

  parse(): LynxXMLParseResult {
    const source = this.#source;
    if (source.startsWith(utf8ByteOrderMark)) {
      this.#position += utf8ByteOrderMark.length;
    }
    if (!this.#consumeIgnorable()) {
      return this.#result();
    }
    if (source.startsWith('<!', this.#position)) {
      if (!this.#consumeDoctype()) {
        return this.#result();
      }
      if (!this.#consumeIgnorable()) {
        return this.#result();
      }
    }
    if (!isOpeningTag(source, this.#position, 'lynx')) {
      this.#fail(
        this.#position,
        'expected \'<lynx engine-version="...">\' root element',
      );
      return this.#result();
    }
    if (!this.#consumeRootStart()) {
      return this.#result();
    }

    for (;;) {
      if (!this.#consumeIgnorable()) {
        return this.#result();
      }
      if (source.startsWith(lynxRootClosingTag, this.#position)) {
        this.#position += lynxRootClosingTag.length;
        this.#rootClosed = true;
        break;
      }
      if (this.#position === source.length) {
        break;
      }
      if (!this.#consumeSection()) {
        return this.#result();
      }
    }

    if (!this.#rootClosed) {
      this.#fail(this.#position, 'missing closing tag \'</lynx>\'');
      return this.#result();
    }
    if (!this.#consumeIgnorable()) {
      return this.#result();
    }
    if (this.#position !== source.length) {
      this.#fail(this.#position, 'unexpected content after \'</lynx>\'');
      return this.#result();
    }
    if (this.#page !== undefined) {
      return {
        success: true,
        engineVersion: this.#engineVersion,
        ...(this.#config && { config: this.#config }),
        style: this.#style,
        page: this.#page,
        mainThreadScript: this.#mainThreadScript,
        backgroundThreadScript: this.#backgroundThreadScript,
      };
    }
    if (this.#mainThreadScript === undefined) {
      this.#fail(
        this.#position,
        'missing \'<script thread="main">\' section',
      );
      return this.#result();
    }
    return {
      success: true,
      engineVersion: this.#engineVersion,
      ...(this.#config && { config: this.#config }),
      style: this.#style,
      mainThreadScript: this.#mainThreadScript,
      backgroundThreadScript: this.#backgroundThreadScript,
    };
  }

  /**
   * Skips ASCII whitespace and comments. Comments may appear anywhere an
   * ignorable token is allowed.
   */
  #consumeIgnorable(): boolean {
    const source = this.#source;
    for (;;) {
      while (
        this.#position < source.length
        && isASCIIWhitespace(source[this.#position]!)
      ) {
        this.#position++;
      }
      if (!source.startsWith(commentStart, this.#position)) {
        return true;
      }
      const foundCommentEnd = source.indexOf(
        commentEnd,
        this.#position + commentStart.length,
      );
      if (foundCommentEnd === -1) {
        return this.#fail(this.#position, 'unterminated comment');
      }
      this.#position = foundCommentEnd + commentEnd.length;
    }
  }

  #consumeDoctype(): boolean {
    const source = this.#source;
    if (!source.startsWith(lynxDoctype, this.#position)) {
      return this.#fail(this.#position, 'expected \'<!doctype lynx>\'');
    }
    this.#position += lynxDoctype.length;
    return true;
  }

  #consumeRootStart(): boolean {
    const source = this.#source;
    const engineVersionError =
      '\'<lynx>\' requires exactly one non-empty \'engine-version\' attribute';
    // Consume complete quoted values so a '>' inside JSON stays in the value.
    const attribute =
      /[\t\n\f\r ]+(engine-version|config)[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)')/uy;
    let cursor = this.#position + '<lynx'.length;
    attribute.lastIndex = cursor;
    for (let match; (match = attribute.exec(source)) !== null;) {
      const value = match[2] ?? match[3]!;
      if (match[1] === 'engine-version') {
        if (!value || this.#engineVersion) {
          return this.#fail(cursor, engineVersionError);
        }
        this.#engineVersion = value;
      } else if (!this.#readConfig(value, cursor)) {
        return false;
      }
      cursor = attribute.lastIndex;
    }
    while (cursor < source.length && isASCIIWhitespace(source[cursor]!)) {
      cursor++;
    }
    if (!source.includes('>', cursor)) {
      return this.#fail(this.#position, 'unterminated \'<lynx>\' opening tag');
    }
    if (!this.#engineVersion) {
      return this.#fail(this.#position, engineVersionError);
    }
    if (source[cursor] !== '>') {
      return this.#fail(cursor, 'invalid \'<lynx>\' attribute');
    }
    this.#position = cursor + 1;
    return true;
  }

  #readConfig(value: string, offset: number): boolean {
    if (this.#config) {
      return this.#fail(offset, 'duplicate \'config\' attribute');
    }
    let config: unknown;
    try {
      config = JSON.parse(value);
    } catch {
      return this.#fail(offset, 'invalid JSON in \'config\' attribute');
    }
    if (
      config === null || typeof config !== 'object' || Array.isArray(config)
    ) {
      return this.#fail(offset, '\'config\' must be a JSON object');
    }
    this.#config = config as Record<string, unknown>;
    return true;
  }

  #assignSectionContent(
    slot: SectionSlot,
    content: string,
    contentStart: number,
  ): boolean {
    if (trimASCIIWhitespace(content).startsWith(cdataStart)) {
      return this.#fail(contentStart, 'CDATA sections are not supported');
    }
    slot.assign(content);
    return true;
  }

  #consumeSection(): boolean {
    const source = this.#source;
    const sectionStart = this.#position;
    if (source[this.#position] !== '<') {
      return this.#fail(this.#position, 'unexpected content outside a section');
    }
    if (isElementOpeningTag(source, sectionStart, 'page')) {
      if (this.#page !== undefined) {
        return this.#fail(sectionStart, 'duplicate \'<page>\' section');
      }
      return this.#consumePageSection();
    }
    const openingTagEnd = source.indexOf('>', this.#position + 1);
    if (openingTagEnd === -1) {
      return this.#fail(this.#position, 'unterminated opening tag');
    }
    const openingTag = trimASCIIWhitespace(
      source.slice(this.#position + 1, openingTagEnd),
    );
    if (openingTag.length === 0 || openingTag.startsWith('/')) {
      return this.#fail(this.#position, 'unexpected closing tag');
    }
    const tagNameEnd = openingTag.search(/[\t\n\f\r ]/u);
    const tagName = tagNameEnd === -1
      ? openingTag
      : openingTag.slice(0, tagNameEnd);
    const attributes = tagNameEnd === -1
      ? ''
      : trimASCIIWhitespace(openingTag.slice(tagNameEnd));

    let closingTag: string;
    let slot: SectionSlot;
    if (tagName === 'style') {
      if (attributes.length > 0) {
        return this.#fail(
          sectionStart,
          '\'<style>\' does not accept attributes',
        );
      }
      closingTag = '</style>';
      slot = {
        assign: (content) => {
          this.#style = content;
        },
        isSeen: () => this.#style !== undefined,
      };
    } else if (tagName === 'script') {
      closingTag = '</script>';
      const thread = readQuotedAttribute(attributes, 'thread');
      if (thread === 'main') {
        slot = {
          assign: (content) => {
            this.#mainThreadScript = content;
          },
          isSeen: () => this.#mainThreadScript !== undefined,
        };
      } else if (thread === 'background') {
        slot = {
          assign: (content) => {
            this.#backgroundThreadScript = content;
          },
          isSeen: () => this.#backgroundThreadScript !== undefined,
        };
      } else {
        return this.#fail(
          sectionStart,
          '\'<script>\' requires exactly one \'thread="main"\' or \'thread="background"\' attribute',
        );
      }
    } else {
      return this.#fail(
        sectionStart,
        `unsupported top-level tag '<${tagName}>'`,
      );
    }

    if (slot.isSeen()) {
      return this.#fail(sectionStart, `duplicate '<${openingTag}>' section`);
    }

    const contentStart = openingTagEnd + 1;
    const closingTagStart = source.indexOf(closingTag, contentStart);
    if (closingTagStart === -1) {
      return this.#fail(contentStart, `missing closing tag '${closingTag}'`);
    }
    if (
      !this.#assignSectionContent(
        slot,
        source.slice(contentStart, closingTagStart),
        contentStart,
      )
    ) {
      return false;
    }
    this.#position = closingTagStart + closingTag.length;
    return true;
  }

  #consumePageSection(): boolean {
    const source = this.#source;
    const baseOffset = this.#position;
    const slice = source.slice(baseOffset);

    let root: LynxXMLElementNode | undefined;
    const stack: LynxXMLElementNode[] = [];
    let pendingElement: PendingElement | undefined;
    let pendingAttribute: PendingAttribute | undefined;
    let done = false;
    let failed = false;
    let consumedEnd = baseOffset;

    const failAndStop = (offset: number, message: string): void => {
      if (failed || done) {
        return;
      }
      failed = true;
      this.#fail(offset, message);
      tokenizer.pause();
    };

    const commitPendingElement = (
      endIndex: number,
      selfClosing: boolean,
    ): void => {
      if (!pendingElement) {
        return;
      }
      const { tag, offset, lastTokenEnd, attributes } = pendingElement;
      pendingElement = undefined;

      const tailEnd = selfClosing ? endIndex - 1 : endIndex;
      if (
        selfClosing
        && (endIndex <= lastTokenEnd || slice[endIndex - 1] !== '/')
      ) {
        let badIndex = lastTokenEnd;
        while (badIndex < endIndex && isASCIIWhitespace(slice[badIndex]!)) {
          badIndex++;
        }
        failAndStop(
          baseOffset + badIndex,
          `malformed self-closing '<${tag}>' tag`,
        );
        return;
      }
      for (let index = lastTokenEnd; index < tailEnd; index++) {
        if (!isASCIIWhitespace(slice[index]!)) {
          failAndStop(
            baseOffset + index,
            `unexpected '${slice[index]!}' inside '<${tag}>' opening tag`,
          );
          return;
        }
      }

      const node: LynxXMLElementNode = {
        type: 'element',
        tag,
        attributes,
        children: [],
        offset,
      };
      if (stack.length === 0) {
        root = node;
        if (selfClosing) {
          done = true;
          consumedEnd = baseOffset + endIndex + 1;
          tokenizer.pause();
        } else {
          stack.push(node);
        }
        return;
      }
      if (tag === 'page') {
        failAndStop(offset, 'nested \'<page>\' element is not supported');
        return;
      }
      if (tag === 'script' || tag === 'style') {
        failAndStop(offset, `'<${tag}>' is not supported inside '<page>'`);
        return;
      }
      stack[stack.length - 1]!.children.push(node);
      if (!selfClosing) {
        stack.push(node);
      }
    };

    // Use `xmlMode: true` for strict XML comment/CDATA/PI/self-closing
    // tokenization while decoding semicolon-terminated HTML named & numeric
    // entities explicitly via `decodeHTMLStrict` (reusing the same decode tree
    // already referenced by `htmlparser2`'s Tokenizer).
    const tokenizer = new Tokenizer(
      { xmlMode: true, decodeEntities: false, recognizeSelfClosing: true },
      {
        onopentagname: (start, endIndex) => {
          const tag = slice.slice(start, endIndex);
          const offset = baseOffset + start - 1;
          if (!validTagName.test(tag)) {
            failAndStop(offset, 'invalid element name');
            return;
          }
          pendingElement = {
            tag,
            offset,
            lastTokenEnd: endIndex,
            attributes: [],
            seenAttributes: new Set(),
          };
        },
        onattribname: (start, endIndex) => {
          if (!pendingElement) {
            return;
          }
          const gap = slice.slice(pendingElement.lastTokenEnd, start);
          if (gap.length === 0) {
            failAndStop(
              baseOffset + start,
              'expected whitespace before attribute',
            );
            return;
          }
          for (let index = 0; index < gap.length; index++) {
            if (!isASCIIWhitespace(gap[index]!)) {
              failAndStop(
                baseOffset + pendingElement.lastTokenEnd + index,
                `unexpected '${gap[
                  index
                ]!}' inside '<${pendingElement.tag}>' opening tag`,
              );
              return;
            }
          }
          const name = slice.slice(start, endIndex);
          const offset = baseOffset + start;
          if (!validAttributeName.test(name)) {
            failAndStop(offset, 'invalid attribute name');
            return;
          }
          if (pendingElement.seenAttributes.has(name)) {
            failAndStop(offset, `duplicate attribute '${name}'`);
            return;
          }
          pendingElement.seenAttributes.add(name);
          pendingAttribute = { name, offset, value: '' };
        },
        onattribdata: (start, endIndex) => {
          if (pendingAttribute) {
            pendingAttribute.value += slice.slice(start, endIndex);
          }
        },
        onattribentity: () => {
          // Disabled (`decodeEntities: false`).
        },
        onattribend: (quote, endIndex) => {
          if (!pendingElement || !pendingAttribute) {
            return;
          }
          const attr = pendingAttribute;
          pendingAttribute = undefined;
          if (quote === QuoteType.Unquoted) {
            failAndStop(
              attr.offset,
              `attribute '${attr.name}' requires a quoted value`,
            );
            return;
          }
          pendingElement.lastTokenEnd = endIndex;
          pendingElement.attributes.push({
            name: attr.name,
            value: quote === QuoteType.NoValue
              ? ''
              : decodeHTMLStrict(attr.value),
            hasValue: quote !== QuoteType.NoValue,
            offset: attr.offset,
          });
        },
        onopentagend: (endIndex) => {
          commitPendingElement(endIndex, false);
        },
        onselfclosingtag: (endIndex) => {
          commitPendingElement(endIndex, true);
        },
        onclosetag: (start, endIndex) => {
          const closeName = slice.slice(start, endIndex);
          const closeOffset = baseOffset + start - 2;
          if (
            start < 2 || slice[start - 2] !== '<' || slice[start - 1] !== '/'
          ) {
            failAndStop(
              baseOffset + start,
              `malformed closing tag '</${closeName}>'`,
            );
            return;
          }
          let cursor = endIndex;
          while (cursor < slice.length && isASCIIWhitespace(slice[cursor]!)) {
            cursor++;
          }
          if (cursor >= slice.length || slice[cursor] !== '>') {
            failAndStop(
              closeOffset,
              `unterminated closing tag '</${closeName}>'`,
            );
            return;
          }
          const current = stack.pop();
          if (!current || current.tag !== closeName) {
            failAndStop(
              closeOffset,
              current
                ? `mismatched closing tag '</${closeName}>', expected '</${current.tag}>'`
                : 'unexpected closing tag',
            );
            return;
          }
          if (stack.length === 0) {
            done = true;
            consumedEnd = baseOffset + cursor + 1;
            tokenizer.pause();
          }
        },
        ontext: (start, endIndex) => { // spellchecker:disable-line
          if (stack.length === 0 || start >= endIndex) {
            return;
          }
          const raw = slice.slice(start, endIndex);
          const ltIndex = raw.indexOf('<');
          if (ltIndex !== -1) {
            failAndStop(
              baseOffset + start + ltIndex,
              'unexpected \'<\' in element text',
            );
            return;
          }
          const decoded = decodeHTMLStrict(raw);
          const parent = stack[stack.length - 1]!;
          const last = parent.children[parent.children.length - 1];
          if (last?.type === 'text') {
            last.value += decoded;
          } else {
            parent.children.push({
              type: 'text',
              value: decoded,
              offset: baseOffset + start,
            });
          }
        },
        ontextentity: () => {
          // Disabled (`decodeEntities: false`).
        },
        oncomment: (start, endIndex, endOffset) => {
          if (endOffset === 0) {
            failAndStop(
              baseOffset + Math.max(0, start - commentStart.length),
              'unterminated comment',
            );
            return;
          }
          if (slice.slice(endIndex - endOffset, endIndex + 1) !== '-->') {
            failAndStop(
              baseOffset + endIndex - endOffset,
              'malformed comment terminator',
            );
          }
        },
        oncdata: (start) => {
          failAndStop(
            baseOffset + Math.max(0, start - cdataStart.length),
            'CDATA sections are not supported',
          );
        },
        onprocessinginstruction: (start) => {
          failAndStop(
            baseOffset + Math.max(0, start - 2),
            'processing instructions are not supported',
          );
        },
        ondeclaration: (start) => {
          failAndStop(
            baseOffset + Math.max(0, start - 2),
            'unexpected markup declaration',
          );
        },
        onend: () => {
          // EOF state is validated after `tokenizer.end()`.
        },
      },
    );

    tokenizer.write(slice);
    if (!done && !failed) {
      tokenizer.end();
    }

    if (failed) {
      return false;
    }
    if (!done || !root) {
      if (pendingAttribute) {
        return this.#fail(
          pendingAttribute.offset,
          'unterminated attribute value',
        );
      }
      if (pendingElement) {
        return this.#fail(
          pendingElement.offset,
          `unterminated '<${pendingElement.tag}>' opening tag`,
        );
      }
      if (stack.length > 0) {
        return this.#fail(
          source.length,
          `missing closing tag '</${stack[stack.length - 1]!.tag}>'`,
        );
      }
      return this.#fail(baseOffset, 'unterminated \'<page>\' opening tag');
    }

    this.#page = root;
    this.#position = consumedEnd;
    return true;
  }

  #fail(offset: number, message: string): false {
    this.#error = {
      offset,
      message,
      formattedMessage:
        `invalid TemplateBundle XML at offset ${offset}: ${message}`,
    };
    return false;
  }

  #result(): LynxXMLParseFailure {
    return {
      success: false,
      error: this.#error ?? {
        offset: this.#position,
        message: 'unknown error',
        formattedMessage:
          `invalid TemplateBundle XML at offset ${this.#position}: unknown error`,
      },
    };
  }
}

/**
 * Parses a single file Lynx XML markup document into its source sections and
 * optional declarative `<page>` element tree.
 *
 * This never throws for malformed input: inspect the `success` discriminant of
 * the returned {@link LynxXMLParseResult} instead.
 *
 * @example
 * ```ts
 * import { parseLynxXML } from '@lynx-js/lynx-xml/parser';
 *
 * const result = parseLynxXML(
 *   '<lynx engine-version="4.2"><script thread="main">render()</script></lynx>',
 * );
 * if (result.success) console.log(result.mainThreadScript);
 * ```
 *
 * @param source - The whole XML document. A leading UTF-8 BOM is tolerated.
 *
 * @public
 */
export function parseLynxXML(source: string): LynxXMLParseResult {
  return new LynxXMLParser(source).parse();
}
