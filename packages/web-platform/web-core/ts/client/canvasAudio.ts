// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { createRpcEndpoint } from '@lynx-js/web-worker-rpc';

export type AudioCommand =
  | ['oscillator' | 'gain' | 'disconnect', number]
  | ['connect' | 'start' | 'stop' | 'value', number, number]
  | ['type', number, OscillatorType]
  | ['set', number, number, number]
  | ['exponential', number, number, number];

export interface AudioClock {
  state: AudioContextState;
  time: number;
  timestamp: number;
}

export const audioControl = createRpcEndpoint<
  ['open' | 'resume' | 'suspend' | 'close'],
  AudioClock
>('canvasAudioControl', false, true);
export const audioCommands = createRpcEndpoint<[AudioCommand[]], void>(
  'canvasAudioCommands',
  false,
  false,
);
export const audioState = createRpcEndpoint<[AudioClock], void>(
  'canvasAudioState',
  false,
  false,
);
export const audioEnded = createRpcEndpoint<[number], void>(
  'canvasAudioEnded',
  false,
  false,
);
