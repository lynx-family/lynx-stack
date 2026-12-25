// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { GroupRouter } from 'typedoc';
import type { Application, Reflection } from 'typedoc';

/** Keep TypeDoc's group and member names for display; lowercase only the directory in URLs. */
export function defineReactGroupRouter(
  app: Application,
  groups: Map<string, string>,
): void {
  app.options.setValue('includeHierarchySummary', false);
  app.renderer.defineRouter(
    'react-group',
    class extends GroupRouter {
      override extension = String(app.options.getValue('fileExtension'));

      protected override getIdealBaseName(reflection: Reflection): string {
        const path = super.getIdealBaseName(reflection);
        const slash = path.lastIndexOf('/');
        const group = path.slice(0, slash);
        const directory = group.toLowerCase();
        const previous = groups.get(directory);
        if (previous !== undefined && previous !== group) {
          throw new Error(
            `React API groups "${previous}" and "${group}" both map to "${directory}".`,
          );
        }
        groups.set(directory, group);
        return directory + path.slice(slash);
      }

      protected override getFileName(baseName: string): string {
        // The testing-library README and its member index share the same MDX page.
        if (baseName === 'modules' && app.options.getValue('mergeReadme')) {
          return `index${this.extension}`;
        }
        return super.getFileName(baseName);
      }
    },
  );
}
