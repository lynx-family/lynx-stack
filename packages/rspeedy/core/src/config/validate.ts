// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import color from 'picocolors'
import * as typia from 'typia'

import type { Config } from './index.js'

export const validateConfig: (
  input: unknown,
) => typia.IValidation<Config> = typia.createValidateEquals<
  Config
>()

export function validate(input: unknown, configPath?: string): Config {
  const result = validateConfig(input)

  if (result.success) {
    return result.data
  }

  const messages = result.errors.flatMap(({ expected, path, value }) => {
    if (expected === 'undefined') {
      // Unknown properties
      return [`Unknown property: \`${color.red(path)}\` in configuration`, '']
    }

    return [
      `Invalid config on \`${color.red(path)}\`.`,
      `  - Expect to be ${color.green(formatExpectedType(expected))}`,
      `  - Got: ${color.red(whatIs(value))}`,
      '',
    ]
  })

  // We use `Array.isArray` outside to deal with error messages
  throw new Error(
    [
      `Invalid configuration${
        configPath ? ` loaded from ${color.dim(configPath)}` : '.'
      }`,
      '',
    ]
      .concat(messages)
      .join('\n'),
  )
}

function formatExpectedType(expected: string): string {
  // Keep literal values intact while hiding Typia's internal object names.
  return expected.replace(
    /("(?:[^"\\]|\\.)*")|\b__(?:type|object)\b|\.o\d+(?=[\s,|)>\]]|$)/g,
    (part, literal: string | undefined) =>
      literal ?? (part.startsWith('.') ? '' : 'object'),
  )
}

function whatIs(value: unknown): string {
  return Object.prototype.toString.call(value)
    .replace(/^\[object\s+([a-z]+)\]$/i, '$1')
    .toLowerCase()
}
