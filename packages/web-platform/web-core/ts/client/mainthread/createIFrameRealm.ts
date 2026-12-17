/*
 * Copyright (C) 2025 The Lynx Authors. All rights reserved.
 * Licensed under the Apache License Version 2.0 that can be found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { JSRealm } from '../../types/index.js';
const existingScript = document.querySelector('script[nonce]') as
  | HTMLScriptElement
  | null;
const nonce = existingScript?.nonce || existingScript?.getAttribute('nonce');

function setExecutionSourceURL(
  script: HTMLScriptElement,
  sourceURL?: string,
): void {
  if (sourceURL === undefined) {
    return;
  }
  // The script still loads from its blob URL attribute, while bundled runtimes
  // observe the original bundle URL through `document.currentScript.src`.
  Object.defineProperty(script, 'src', {
    configurable: true,
    value: new URL(sourceURL, globalThis.location.href).href,
  });
}
/**
 * Creates a isolated JavaScript context for executing mts code.
 * This context has its own global variables and functions.
 */
export async function createIFrameRealm(parent: Node): Promise<JSRealm> {
  const iframe = document.createElement('iframe');
  const iframeReadyPromise = new Promise<void>((resolve) => {
    const listener = (event: MessageEvent) => {
      if (
        event.data === 'lynx:mtsready' && event.source === iframe.contentWindow
      ) {
        resolve();
        globalThis.removeEventListener('message', listener);
      }
    };
    globalThis.addEventListener('message', listener);
  });
  iframe.style.display = 'none';
  iframe.srcdoc = '<!DOCTYPE html><html><head><script nonce="' + nonce
    + '">parent.postMessage("lynx:mtsready","*")</script></head><body style="display:none"></body></html>';
  iframe.sandbox = 'allow-same-origin allow-scripts'; // Restrict capabilities for security
  iframe.loading = 'eager';
  parent.appendChild(iframe);
  await iframeReadyPromise;
  const iframeWindow = iframe.contentWindow! as unknown as typeof globalThis;
  const loadScript: JSRealm['loadScript'] = async (url, sourceURL) => {
    if (!iframe.isConnected) {
      return undefined;
    }
    const script = iframe.contentDocument!.createElement('script');
    script.fetchPriority = 'high';
    script.defer = true;
    script.async = false;
    script.nonce = nonce || '';
    return new Promise((resolve, reject) => {
      script.onload = () => {
        const ret = iframeWindow?.module?.exports;
        iframeWindow.module = { exports: undefined };
        resolve(ret);
      };
      script.onerror = (err) =>
        reject(new Error(`Failed to load script: ${url}`, { cause: err }));
      iframeWindow.module = { exports: undefined };
      script.setAttribute('src', url);
      setExecutionSourceURL(script, sourceURL);
      iframe.contentDocument!.head.appendChild(script);
    });
  };
  const loadScriptSync: JSRealm['loadScriptSync'] = (url, sourceURL) => {
    if (!iframe.isConnected) {
      return undefined;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, false); // Synchronous request
    xhr.send(null);
    if (xhr.status === 200) {
      const script = iframe.contentDocument!.createElement('script');
      script.nonce = nonce || '';
      script.textContent = xhr.responseText;
      setExecutionSourceURL(script, sourceURL);
      const previousModule = iframeWindow.module;
      const module = { exports: undefined as unknown };
      iframeWindow.module = module;
      try {
        iframe.contentDocument!.head.appendChild(script);
        return module.exports;
      } finally {
        // A nested load must return control to its caller's CommonJS module.
        iframeWindow.module = previousModule;
      }
    } else {
      throw new Error(`Failed to load script: ${url}`, { cause: xhr });
    }
  };
  return { globalWindow: iframeWindow, loadScript, loadScriptSync };
}
