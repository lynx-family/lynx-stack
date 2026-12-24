// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

export const templateRepo = Object.create(null) as Record<string, unknown>;

export const BUILTIN_RAW_TEXT_TEMPLATE_ID = '_et_builtin_raw_text';

const builtinRawTextTemplate = {
  templateId: BUILTIN_RAW_TEXT_TEMPLATE_ID,
  compiledTemplate: {
    kind: 'element',
    type: 'raw-text',
    attributesArray: [
      {
        kind: 'slot',
        key: 'text',
        attrSlotIndex: 0,
      },
    ],
    children: [],
  },
};

export function registerBuiltinRawTextTemplate(): void {
  if (!(BUILTIN_RAW_TEXT_TEMPLATE_ID in templateRepo)) {
    templateRepo[builtinRawTextTemplate.templateId] = builtinRawTextTemplate.compiledTemplate;
  }
}

export function registerTemplates(templates: unknown[], entry?: string): void {
  for (const template of templates) {
    const { templateId, compiledTemplate } = template as { templateId: string; compiledTemplate: unknown };
    templateRepo[templateId] = compiledTemplate;
    if (entry && entry !== '__Card__' && templateId !== BUILTIN_RAW_TEXT_TEMPLATE_ID) {
      templateRepo[entry + ':' + templateId] = compiledTemplate;
    }
  }
}

export function clearTemplates(): void {
  for (const key of Object.keys(templateRepo)) delete templateRepo[key];
}
