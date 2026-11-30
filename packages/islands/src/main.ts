// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

/** The main-thread exports provided by an island in any Lynx DSL. @public */
export interface IslandModule<Props> {
  /** Create an independent renderer for each mounted container. */
  create(): IslandRenderer<Props>;
}

/** Main-thread lifecycle of one mounted island. @public */
export interface IslandRenderer<Props> {
  /** Attach the island's native nodes to the host view identified by the selector. */
  render(containerSelector: string, props: Props): void;
  /** Start interactions once the background section is initialized and the renderer is mounted. Called once per instance with its latest props. */
  onBackgroundReady?(props: Props): void;
  /** Apply the latest serializable props to the mounted nodes. */
  update(props: Props): void;
  /** Release the instance's nodes and listeners, including after a partial mount. */
  dispose(): void;
}

declare function __LoadStyleSheet(section: string, bundleName: string): unknown;
declare function __AdoptStyleSheet(sheet: unknown): void;

const modules = new Map<string, IslandModule<unknown>>();

/**
 * Mount an independent renderer into an existing native view on the main thread.
 * The host adapter signals background readiness and forwards prop updates and disposal
 * to the returned instance.
 * @public
 */
export function mountIsland<Props>(
  bundleName: string,
  name: string,
  container: string,
  props: Props,
): IslandRenderer<Props> {
  const key = JSON.stringify([bundleName, name]);
  let module = modules.get(key);
  if (!module) {
    const section = name + '__main-thread';
    const loaded = lynx.loadScript<IslandModule<unknown>>(section, {
      bundleName,
    });
    if (typeof loaded?.create !== 'function') {
      throw new Error(
        `Island "${name}" in ${bundleName} must export create() from its main script`,
      );
    }
    const sheet = __LoadStyleSheet(name + ':CSS', bundleName);
    if (sheet != null) __AdoptStyleSheet(sheet);
    modules.set(key, loaded);
    module = loaded;
  }
  const renderer = module.create();
  try {
    renderer.render(container, props);
  } catch (error) {
    renderer.dispose();
    throw error;
  }
  return renderer;
}
