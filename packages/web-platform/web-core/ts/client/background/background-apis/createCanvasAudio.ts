// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import type { Rpc } from '@lynx-js/web-worker-rpc';
import {
  type AudioClock,
  type AudioCommand,
  audioCommands,
  audioControl,
  audioEnded,
  audioState,
} from '../../canvasAudio.js';

// Web Audio lives on Window. Keep synchronous node construction and clock
// reads in the worker, and send a whole turn's graph edits in one message.
export function createCanvasAudio(rpc: Rpc) {
  const send = rpc.createCall(audioCommands);
  const control = rpc.createCall(audioControl);
  let clock: AudioClock = { state: 'suspended', time: 0, timestamp: 0 };
  const update = (next: AudioClock) => {
    if (next.timestamp >= clock.timestamp) clock = next;
  };
  rpc.registerHandler(audioState, update);
  const ended = new Map<number, () => void>();
  rpc.registerHandler(audioEnded, (id) => {
    const notify = ended.get(id);
    ended.delete(id);
    notify?.();
  });
  const commands: AudioCommand[] = [];
  function flush() {
    if (commands.length) send(commands.splice(0));
  }
  function enqueue(command: AudioCommand) {
    if (commands.push(command) === 1) queueMicrotask(flush);
  }
  async function change(action: 'open' | 'resume' | 'suspend' | 'close') {
    flush();
    update(await control(action));
    if (action === 'close') ended.clear();
  }
  void change('open').catch(console.error);

  let nextId = 0;
  const destination = { id: 0 };
  function node(id: number) {
    return {
      id,
      connect<T extends { id: number }>(target: T) {
        enqueue(['connect', id, target.id]);
        return target;
      },
      disconnect() {
        enqueue(['disconnect', id]);
      },
    };
  }
  function parameter(id: number, value: number) {
    return {
      get value() {
        return value;
      },
      set value(next: number) {
        value = next;
        enqueue(['value', id, next]);
      },
      setValueAtTime(next: number, time: number) {
        enqueue(['set', id, next, time]);
        return this;
      },
      exponentialRampToValueAtTime(next: number, time: number) {
        enqueue(['exponential', id, next, time]);
        return this;
      },
    };
  }
  return {
    destination,
    get state() {
      return clock.state;
    },
    get currentTime() {
      // Window and worker performance clocks have different time origins.
      return clock.time + (clock.state === 'running'
        ? (performance.timeOrigin + performance.now() - clock.timestamp) / 1000
        : 0);
    },
    resume: () => change('resume'),
    suspend: () => change('suspend'),
    close: () => change('close'),
    createGain() {
      const id = ++nextId;
      enqueue(['gain', id]);
      return { ...node(id), gain: parameter(id, 1) };
    },
    createOscillator() {
      const id = ++nextId;
      enqueue(['oscillator', id]);
      let type: OscillatorType = 'sine';
      return {
        ...node(id),
        frequency: parameter(id, 440),
        onended: null as (() => void) | null,
        get type() {
          return type;
        },
        set type(value: OscillatorType) {
          type = value;
          enqueue(['type', id, type]);
        },
        start(time = 0) {
          ended.set(id, () => this.onended?.());
          enqueue(['start', id, time]);
        },
        stop(time = 0) {
          enqueue(['stop', id, time]);
        },
      };
    },
  };
}
