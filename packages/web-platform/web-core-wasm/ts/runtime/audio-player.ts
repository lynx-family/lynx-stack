// Copyright 2024 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
//
// Derived from `packages/web-platform/web-elements`,
// `src/elements/XAudioTT`.
//
// The `x-audio-tt` of a card: an `<audio>` that is in no document, since the
// element draws nothing (`display: none` in web-elements' sheet), and what a
// card can tell and ask it. The engine has no component for the tag. No
// custom element is needed.
//
// Engine to main thread: `Create` (kind `Audio`) and `Destroy` (the
// constructor, `dispose`) as the node enters and leaves the document, which
// wait for no box, as it has none (`src/engine/player.rs`); its `src`,
// `headers`, `loop`, `interval` and `pause-on-hide` as `SetParameter`
// (`parameterChanged`), in the order the card wrote them.
// Main thread to engine: `report`, one component event of the node, as
// `web-view.ts` has it; none bubbles. `timeupdate` is made by a timer at the
// card's `interval`, which is 0 unless it wrote one, so the caller must drop
// the names nobody listens for.
// A UI method: `methods` (`main-thread-methods.ts`), before the methods every
// element has.
//
// The events, codes, units and answers are web-elements', oddities included
// (`playerInfo` throws before anything is buffered; its `duration` is in
// milliseconds and its `currentTime` in seconds). Five things differ:
// - A new `src` ends the download of the old one, which web-elements lets
//   finish and then plays, or plays in place of the new one.
// - A download that never got a response, or whose body could not be read, is
//   the `DownloadError` a bad status is; web-elements reports nothing.
// - `timeupdate` ends with an error of the player, which has no `pause`.
// - A `resume` the browser refuses is not an unhandled rejection.
// - The object URL of a file no longer played is revoked.

import type { MethodsOf } from './main-thread-methods.js';
import type { ReportEvent } from './web-view.js';

const SRC_ERROR = -1;
const SRC_JSON_ERROR = -2;
const DOWNLOAD_ERROR = -3;
const PLAYER_LOADING_ERROR = -5;
const PLAYER_PLAYBACK_ERROR = -6;

const PLAYBACK = {
  stop: { code: 0, type: 'stopped' },
  play: { code: 1, type: 'playing' },
  pause: { code: 2, type: 'paused' },
};
// `stalled` stands for the decoder's own stall, which a page is not told of.
const LOADING = {
  loadstart: { code: 0, type: 'init' },
  canplay: { code: 1, type: 'playable' },
  stalled: { code: 2, type: 'stalled' },
  error: { code: 3, type: 'error' },
};

interface Source {
  id?: string;
  play_url?: string;
}

function parsed(text: string, what: string): Record<string, unknown> {
  try {
    return (JSON.parse(text) || {}) as Record<string, unknown>;
  } catch (error) {
    console.error(`JSON.parse ${what} error: ${String(error)}`);
    return {};
  }
}

export class AudioPlayer {
  readonly methods: MethodsOf<'audio'>;
  readonly #audio: HTMLAudioElement;
  readonly #document: Document;
  readonly #report: ReportEvent;
  readonly #attributes = new Map<string, string>();
  #source: Source | undefined;
  /** The source's file, once `play` or `prepare` asked for it. */
  #file: Promise<void> | undefined;
  #download: AbortController | undefined;
  #url: string | undefined;
  #timer: number | undefined;

  constructor(audio: HTMLAudioElement, report: ReportEvent) {
    this.#audio = audio;
    this.#document = audio.ownerDocument;
    this.#report = report;
    const id = (): { currentSrcID: string | undefined } => ({
      currentSrcID: this.#source?.id,
    });
    this.methods = {
      play: () => {
        this.#play();
        return { ...id(), loadingSrcID: '' };
      },
      stop: () => {
        this.#stop();
        return id();
      },
      pause: () => {
        audio.pause();
        return id();
      },
      resume: () => {
        audio.play().catch(() => {});
        return { ...id(), loadingSrcID: '' };
      },
      seek: (params) => {
        audio.currentTime = (Number(params['currentTime']) || 0) / 1000;
        this.#tell('seek', { seekresult: 1 });
        return id();
      },
      mute: (params) => {
        audio.muted = params['mute'] as boolean;
        return id();
      },
      setVolume: (params) => {
        audio.volume = params['volume'] as number;
        return { code: 1 };
      },
      prepare: () => {
        this.#file ??= this.#fetch();
      },
      playerInfo: () => {
        const cacheTime = audio.buffered.end(audio.buffered.length - 1);
        return {
          ...id(),
          duration: audio.duration * 1000,
          playbackState: this.#state(),
          currentTime: audio.currentTime,
          cacheTime,
        };
      },
    };
    const listen = (name: string, run: () => void): void =>
      audio.addEventListener(name, run, { passive: true });
    listen('play', () => {
      clearInterval(this.#timer);
      this.#timer = setInterval(
        () => this.#tell('timeupdate', { currentTime: audio.currentTime }),
        Number(this.#attributes.get('interval')) || 0,
      ) as unknown as number;
      this.#tell('playbackstatechanged', PLAYBACK.play);
    });
    listen('pause', () => {
      clearInterval(this.#timer);
      this.#tell('playbackstatechanged', PLAYBACK.pause);
    });
    listen(
      'ended',
      () => this.#tell('finished', { loop: this.#attributes.has('loop') }),
    );
    for (const [name, state] of Object.entries(LOADING)) {
      listen(name, () => this.#tell('loadingstatechanged', state));
    }
    listen('error', () => {
      clearInterval(this.#timer);
      this.#error(
        audio.error?.code === MediaError.MEDIA_ERR_DECODE
          ? PLAYER_LOADING_ERROR
          : PLAYER_PLAYBACK_ERROR,
        'player',
      );
    });
  }

  parameterChanged(name: string, value: string | null): void {
    // web-elements reads the text `false` as no attribute.
    if (value === 'false') value = null;
    if (value === null) this.#attributes.delete(name);
    else this.#attributes.set(name, value);
    if (name === 'loop') this.#audio.loop = value !== null;
    else if (name === 'src') this.#setSource(value);
    else if (name === 'pause-on-hide') {
      if (value === null) {
        this.#document.removeEventListener(
          'visibilitychange',
          this.#visibility,
        );
      } else {this.#document.addEventListener(
          'visibilitychange',
          this.#visibility,
          { passive: true },
        );}
    }
  }

  dispose(): void {
    this.#document.removeEventListener('visibilitychange', this.#visibility);
    clearInterval(this.#timer);
    this.#download?.abort();
    this.#audio.pause();
    this.#audio.removeAttribute('src');
    this.#revoke();
  }

  #tell(name: string, detail: Record<string, unknown>): void {
    this.#report(name, { ...detail, currentSrcID: this.#source?.id }, false);
  }

  #error(code: number, from: 'res loader' | 'player'): void {
    this.#tell('error', { code, msg: '', from });
  }

  #setSource(value: string | null): void {
    const source: Source = parsed(value ?? '', 'src');
    if (value === null) this.#error(SRC_ERROR, 'res loader');
    else if (source.id === undefined || source.play_url === undefined) {
      this.#error(SRC_JSON_ERROR, 'res loader');
    }
    this.#download?.abort();
    this.#source = source;
    this.#file = undefined;
    this.#stop();
  }

  #stop(): void {
    this.#tell('playbackstatechanged', PLAYBACK.stop);
    this.#audio.currentTime = 0;
    this.#audio.pause();
  }

  #play(): void {
    this.#file ??= this.#fetch();
    this.#file?.then(() => {
      this.#audio.currentTime = 0;
      this.#audio.play().catch(() =>
        this.#error(PLAYER_PLAYBACK_ERROR, 'player')
      );
    }, () => {});
  }

  /** Downloads the source and gives it to the player; rejects when that failed or is no longer wanted. */
  #fetch(): Promise<void> | undefined {
    const source = this.#source;
    if (!source?.id || !source.play_url) return undefined;
    const headers = parsed(
      this.#attributes.get('headers') || '{}',
      'headers',
    ) as Record<string, string>;
    const download = this.#download = new AbortController();
    const run = async (url: string): Promise<void> => {
      this.#tell('srcloadingstatechanged', { code: 0, type: 'loading' });
      const response = await fetch(url, { headers, signal: download.signal })
        .catch(() => undefined);
      download.signal.throwIfAborted();
      if (response?.ok !== true) {
        this.#error(DOWNLOAD_ERROR, 'res loader');
        throw new Error('the download failed');
      }
      this.#tell('srcloadingstatechanged', { code: 1, type: 'success' });
      if (
        response.headers.get('content-type')?.toLowerCase().startsWith(
          'text/html',
        ) === true
      ) {
        this.#error(PLAYER_PLAYBACK_ERROR, 'player');
        throw new Error('a page, not a sound');
      }
      const blob = await response.blob().catch(() => undefined);
      download.signal.throwIfAborted();
      if (blob === undefined) {
        this.#error(DOWNLOAD_ERROR, 'res loader');
        throw new Error('the download failed');
      }
      this.#revoke();
      this.#audio.src = this.#url = URL.createObjectURL(blob);
    };
    const file = run(source.play_url);
    // What failed has been reported; `play` waits on the same promise.
    file.catch(() => {});
    return file;
  }

  #revoke(): void {
    if (this.#url !== undefined) URL.revokeObjectURL(this.#url);
    this.#url = undefined;
  }

  /** web-elements' `getAudioState`: 0 ended, 1 playing, 2 paused, 3 about to play. */
  #state(): number {
    if (this.#audio.paused) return this.#audio.ended ? 0 : 2;
    return this.#audio.currentTime > 0 ? 1 : 3;
  }

  readonly #visibility = (): void => {
    if (this.#document.visibilityState === 'hidden') this.#audio.pause();
  };
}
