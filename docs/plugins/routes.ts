// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { GroupRouter, RendererEvent } from 'typedoc';
import type { Application } from 'typedoc';

import { LOCALES, json, write } from './workspace.ts';

/** Keep TypeDoc's group titles for navigation and use lowercase directories for links. */
export function configureReactGroupRouter(app: Application): void {
  const groups = new Map<string, string>();
  class ReactGroupRouter extends GroupRouter {
    override extension = app.options.getValue('fileExtension') as string;

    protected override getFileName(baseName: string): string {
      // The Markdown renderer merges the testing-library README and exports.
      if (baseName === 'modules' && app.options.getValue('mergeReadme')) {
        return `index${this.extension}`;
      }
      const slash = baseName.lastIndexOf('/');
      if (slash === -1) return super.getFileName(baseName);

      const group = baseName.slice(0, slash);
      const dir = group.toLowerCase();
      const previous = groups.get(dir);
      if (previous && previous !== group) {
        throw new Error(
          `Conflicting React API groups: ${previous} and ${group}`,
        );
      }
      groups.set(dir, group);
      const path = dir + baseName.slice(slash);
      // TypeDoc normally resolves collisions by appending a number to the API name.
      const file = super.getFileName(path);
      if (file !== path + this.extension) {
        throw new Error(`Duplicate React API route: ${path}`);
      }
      return file;
    }
  }
  app.renderer.defineRouter('react-group', ReactGroupRouter);
  app.options.setValue('includeHierarchySummary', false);
  // Supply the original spelling before Rspress infers labels from directory names.
  app.renderer.on(RendererEvent.END, ({ outputDirectory }) => {
    const items = [...groups.keys()].sort().map(name => ({
      type: 'dir',
      name,
      label: groups.get(name),
    }));
    write(join(outputDirectory, '_meta.json'), json(items));
  });
}

/** Fails generation if language switching would target a missing API page. */
export function assertLocaleRoutes(content: string): void {
  const pages = (locale: string) =>
    new Set(
      readdirSync(join(content, locale, 'api'), {
        recursive: true,
        withFileTypes: true,
      }).filter(entry => entry.isFile() && /\.mdx?$/.test(entry.name))
        .map(entry =>
          join(entry.parentPath, entry.name)
            .slice(join(content, locale).length + 1)
        ),
    );
  const english = pages('en');
  for (const locale of LOCALES.filter(locale => locale !== 'en')) {
    const localized = pages(locale);
    const missing = [...english].filter(page => !localized.has(page));
    const extra = [...localized].filter(page => !english.has(page));
    if (missing.length > 0 || extra.length > 0) {
      throw new Error(
        `API routes differ between en and ${locale}:\n${
          missing.map(page => `  Missing in ${locale}: ${page}`).join('\n')
        }\n${extra.map(page => `  Missing in en: ${page}`).join('\n')}`,
      );
    }
  }
}
