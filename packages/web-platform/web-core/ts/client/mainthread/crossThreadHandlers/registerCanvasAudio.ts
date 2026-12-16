// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Rpc } from '@lynx-js/web-worker-rpc';
import {
  type AudioClock,
  audioCommands,
  audioControl,
  audioEnded,
  audioState,
} from '../../canvasAudio.js';

function snapshot(context: AudioContext): AudioClock {
  return {
    state: context.state,
    time: context.currentTime,
    timestamp: performance.timeOrigin + performance.now(),
  };
}

export function registerCanvasAudio(rpc: Rpc): () => void {
  let context: AudioContext | undefined;
  const nodes = new Map<number, OscillatorNode | GainNode>();
  const ended = rpc.createCall(audioEnded);
  const state = rpc.createCall(audioState);
  function close() {
    nodes.clear();
    if (!context || context.state === 'closed') return;
    context.onstatechange = null;
    return context.close();
  }
  rpc.registerHandler(audioControl, async (action) => {
    if (!context) {
      const audio = context = new AudioContext();
      audio.onstatechange = () => state(snapshot(audio));
    }
    if (action === 'resume') await context.resume();
    if (action === 'suspend') await context.suspend();
    if (action === 'close') await close();
    return snapshot(context);
  });
  rpc.registerHandler(audioCommands, (commands) => {
    if (!context || context.state === 'closed') return;
    for (const [op, id, value, time] of commands) {
      try {
        if (op === 'oscillator') {
          const oscillator = context.createOscillator();
          oscillator.onended = () => {
            nodes.delete(id);
            ended(id);
          };
          nodes.set(id, oscillator);
        } else if (op === 'gain') {
          nodes.set(id, context.createGain());
        } else {
          const node = nodes.get(id);
          if (!node) continue;
          if (op === 'disconnect') {
            node.disconnect();
            // A disconnected oscillator can still be playing. Keep it reachable
            // for a later stop(), and release it in onended.
            if ('gain' in node) nodes.delete(id);
          } else if (op === 'connect') {
            const destination = value === 0
              ? context.destination
              : nodes.get(value);
            if (destination) node.connect(destination);
          } else if (op === 'value' || op === 'set' || op === 'exponential') {
            const param = 'gain' in node ? node.gain : node.frequency;
            if (op === 'value') param.value = value;
            else if (op === 'set') param.setValueAtTime(value, time);
            else if (op === 'exponential') {
              param.exponentialRampToValueAtTime(value, time);
            }
          } else if ('frequency' in node) {
            if (op === 'type') node.type = value;
            if (op === 'start') node.start(value);
            if (op === 'stop') node.stop(value);
          }
        }
      } catch (error) {
        // One invalid edit must not drop later stop/disconnect operations.
        console.error('[lynx-web] Canvas audio command failed', op, error);
      }
    }
  });
  return () => {
    void close();
  };
}
