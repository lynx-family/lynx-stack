// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Each text of `TEXTS` in each font of `FONTS`: what the card shows, and what
// `tests/web-core-wasm/text-width.spec.ts` names its widths by.

const TEXTS = {
  latin: 'AVATAR,LTAV.To-Wave,Yo.office',
  words: 'AVATAR To. Wave Yo, LTAV office affluent',
  spaces: 'two  spaces   and\u00a0one',
  cjk: '他说。」然后（一、二）；「三」，完。水火',
  arabic: 'مرحبا بالعالم لا إله',
  mixed: 'price 25 שלום (abc) مرحبا 12 他说',
  emoji: 'ok 😀 👨‍👩‍👧 1️⃣ done',
};

const FONTS = {
  Arial: { fontFamily: 'Arial', fontSize: '16px' },
  'Arial, bold and italic': {
    fontFamily: 'Arial',
    fontSize: '17.3px',
    fontWeight: '700',
    fontStyle: 'italic',
  },
  'Arial, spaced': {
    fontFamily: 'Arial',
    fontSize: '13.5px',
    letterSpacing: '1.7px',
  },
  'Georgia, italic': {
    fontFamily: 'Georgia',
    fontSize: '21px',
    fontStyle: 'italic',
  },
  'Georgia, oblique': {
    fontFamily: 'Georgia',
    fontSize: '15px',
    fontStyle: 'oblique 20deg',
  },
  'Helvetica Neue, condensed': {
    fontFamily: '"Helvetica Neue"',
    fontSize: '18px',
    fontStretch: 'condensed',
  },
  'system-ui': { fontFamily: 'system-ui', fontSize: '15px' },
  'system-ui, weight 650': {
    fontFamily: 'system-ui',
    fontSize: '23px',
    fontWeight: '650',
  },
  serif: { fontFamily: 'serif', fontSize: '16px' },
  monospace: { fontFamily: 'monospace', fontSize: '14px' },
  'no family of its own': { fontSize: '16px' },
  'an unknown family': { fontFamily: '"No Such Font"', fontSize: '16px' },
  'web font': { fontFamily: '"Noto Sans SC"', fontSize: '16px' },
  'web font, bold': {
    fontFamily: '"Noto Sans SC"',
    fontSize: '19px',
    fontWeight: '700',
  },
  'web font, synthesized': {
    fontFamily: '"Press Start 2P"',
    fontSize: '13px',
    fontWeight: '700',
    fontStyle: 'italic',
  },
  Late: { fontFamily: 'Late, Georgia', fontSize: '16px' },
  Added: { fontFamily: 'Added, Georgia', fontSize: '16px' },
  Ranged: { fontFamily: 'Ranged, Georgia', fontSize: '16px' },
};

export const cases = Object.entries(FONTS).flatMap(([font, style]) =>
  Object.entries(TEXTS).map(([name, text]) => ({
    name: `${font}: ${name}`,
    text,
    style,
  }))
);
