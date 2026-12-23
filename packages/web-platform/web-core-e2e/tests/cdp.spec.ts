// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { expect, test } from '@lynx-js/playwright-fixtures';
import type { LynxViewElement } from '@lynx-js/web-core/client';
import type {} from '@lynx-js/web-core/cdp';

declare global {
  // eslint-disable-next-line no-var
  var __lynxCDPReady:
    | Promise<typeof import('@lynx-js/web-core/cdp')>
    | undefined;
}

test.describe('@lynx-js/web-core/cdp browser E2E', () => {
  test('simulates DOM, CSS (with Lynx rpx/linear compilation), Overlay SVG, and DOM.documentUpdated on reload', async ({ page }) => {
    await page.goto(
      '/?casename=basic-element-text-baseline&enableCDP=true',
      { waitUntil: 'load' },
    );

    await page.waitForFunction(() => {
      const view = document.querySelector('lynx-view');
      return Boolean(
        globalThis.__lynxCDPReady
          && view?.shadowRoot?.querySelector('[part="page"] x-view'),
      );
    });

    const result = await page.evaluate(async () => {
      const { getCDPSession } = await globalThis.__lynxCDPReady!;
      const lynxView = document.querySelector('lynx-view') as LynxViewElement;
      lynxView.style.marginLeft = '40px';
      lynxView.style.marginTop = '30px';
      lynxView.style.paddingLeft = '10px';
      lynxView.style.paddingTop = '8px';
      lynxView.style.width = '375px';
      lynxView.style.height = '600px';

      const targetEl = lynxView.shadowRoot!.querySelector(
        '[part="page"] x-view',
      ) as HTMLElement;
      targetEl.id = 'cdp-e2e-box';
      targetEl.classList.add('cdp-card');

      const cdp = getCDPSession(lynxView);
      await cdp.send('DOM.enable');
      await cdp.send('CSS.enable');
      await cdp.send('Overlay.enable');

      // 1. DOM.getDocument with pierce & slot distributedNodes on real ReactLynx card
      const { root: docRoot } = await cdp.send('DOM.getDocument', {
        depth: -1,
        pierce: true,
      });

      const findNode = (
        n: typeof docRoot,
        pred: (x: typeof docRoot) => boolean,
      ): typeof docRoot | undefined => {
        if (pred(n)) return n;
        for (const c of n.children ?? []) {
          const hit = findNode(c, pred);
          if (hit) return hit;
        }
        for (const sr of n.shadowRoots ?? []) {
          const hit = findNode(sr, pred);
          if (hit) return hit;
        }
        return undefined;
      };

      const boxNode = findNode(
        docRoot,
        (n) =>
          n.localName === 'x-view'
          && (n.attributes ?? []).includes('cdp-e2e-box'),
      )!;
      const textNode = findNode(docRoot, (n) => n.localName === 'x-text')!;
      const slotNode = findNode(docRoot, (n) => n.localName === 'slot');

      // 2. CSS.createStyleSheet + CSS.setStyleSheetText with Lynx rpx & display: linear
      // At 375px container width, 1rpx = 375 / 750 = 0.5px, so 300rpx = 150px, 120rpx = 60px!
      const { styleSheetId } = await cdp.send('CSS.createStyleSheet');
      await cdp.send('CSS.setStyleSheetText', {
        styleSheetId,
        text: 'view.cdp-card {\n  height: 200rpx;\n  display: linear;\n}',
      });

      const matched = await cdp.send('CSS.getMatchedStylesForNode', {
        nodeId: boxNode.nodeId,
      });
      const inspectorMatch = matched.matchedCSSRules?.find(
        (m) => m.rule.styleSheetId === styleSheetId,
      );

      // Override inline styles via CSS.setStyleTexts using Lynx rpx
      const inlineId = matched.inlineStyle!.styleSheetId!;
      const inlineLines = (matched.inlineStyle!.cssText ?? '').split('\n');
      await cdp.send('CSS.setStyleTexts', {
        edits: [
          {
            styleSheetId: inlineId,
            range: {
              startLine: 0,
              startColumn: 0,
              endLine: inlineLines.length - 1,
              endColumn: inlineLines[inlineLines.length - 1]!.length,
            },
            text:
              'width: 300rpx; height: 120rpx; background-color: rgb(0, 128, 0);',
          },
        ],
      });

      const { computedStyle } = await cdp.send('CSS.getComputedStyleForNode', {
        nodeId: boxNode.nodeId,
      });
      const computedMap = Object.fromEntries(
        computedStyle.map((p) => [p.name, p.value]),
      );

      // 3. DOM.getBoxModel & DOM.getNodeForLocation (content-viewport-relative & unified nodeId === backendNodeId)
      const { model } = await cdp.send('DOM.getBoxModel', {
        nodeId: boxNode.nodeId,
      });
      const locHit = await cdp.send('DOM.getNodeForLocation', {
        x: model.border[0] + 5,
        y: model.border[1] + 5,
      });

      // 4. Overlay.highlightNode + hideHighlight
      await cdp.send('Overlay.highlightNode', {
        nodeId: boxNode.nodeId,
        highlightConfig: {
          showInfo: true,
          contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
        },
      });
      const overlayEl = document.querySelector(
        '[data-lynx-cdp-overlay="true"]',
      ) as HTMLElement | null;
      const overlayLeft = overlayEl?.style.left ?? '';
      const overlayTop = overlayEl?.style.top ?? '';
      const hasOverlayBeforeHide = Boolean(
        overlayEl?.querySelector('svg path'),
      );
      const tooltipText = document.querySelector(
        '[data-lynx-cdp-tooltip="true"]',
      )?.textContent ?? '';
      await cdp.send('Overlay.hideHighlight');
      const hasOverlayAfterHide = Boolean(
        document.querySelector('[data-lynx-cdp-overlay="true"]'),
      );

      // 5. Reload LynxView -> DOM.documentUpdated & stale nodeId invalidation
      let documentUpdatedCount = 0;
      const reloaded = new Promise<void>((resolve) => {
        cdp.on('DOM.documentUpdated', () => {
          documentUpdatedCount += 1;
          resolve();
        });
      });
      lynxView.reload();
      await reloaded;

      let staleIdRejected = false;
      try {
        await cdp.send('DOM.getBoxModel', { nodeId: boxNode.nodeId });
      } catch {
        staleIdRejected = true;
      }

      const { root: reloadedRoot } = await cdp.send('DOM.getDocument', {
        depth: 2,
      });

      return {
        unifiedIdsMatch: docRoot.nodeId === docRoot.backendNodeId
          && boxNode.nodeId === boxNode.backendNodeId
          && locHit.nodeId === locHit.backendNodeId,
        boxRelativeLeft: model.border[0],
        boxRelativeTop: model.border[1],
        overlayLeft,
        overlayTop,
        hasPiercedTextShadow: Boolean(textNode.shadowRoots?.length),
        hasSlotDistributedNodes: Boolean(slotNode?.distributedNodes?.length),
        locHitIsPositive: (locHit.nodeId ?? 0) > 0,
        inspectorSelector: inspectorMatch?.rule.selectorList.text,
        computedWidth: computedMap['width'],
        computedHeight: computedMap['height'],
        computedBg: computedMap['background-color'],
        hasOverlayBeforeHide,
        tooltipText,
        hasOverlayAfterHide,
        documentUpdatedCount,
        staleIdRejected,
        reloadedHasChildren: (reloadedRoot.children?.length ?? 0) > 0,
      };
    });

    expect(result.unifiedIdsMatch).toBe(true);
    // Relative to <lynx-view> content viewport (despite margin 40/30 + padding 10/8 on host)
    expect(result.boxRelativeLeft).toBe(0);
    expect(result.boxRelativeTop).toBe(0);
    expect(Number.parseFloat(result.overlayLeft)).toBeGreaterThanOrEqual(50);
    expect(Number.parseFloat(result.overlayTop)).toBeGreaterThanOrEqual(38);
    expect(result.hasPiercedTextShadow).toBe(true);
    expect(result.hasSlotDistributedNodes).toBe(true);
    expect(result.locHitIsPositive).toBe(true);
    expect(result.inspectorSelector).toBe('x-view.cdp-card:not([l-e-name])');
    // 300rpx on 375px-wide <lynx-view> => 150px; 120rpx => 60px
    expect(result.computedWidth).toBe('150px');
    expect(result.computedHeight).toBe('60px');
    expect(result.computedBg).toBe('rgb(0, 128, 0)');
    expect(result.hasOverlayBeforeHide).toBe(true);
    expect(result.tooltipText).toContain('x-view#cdp-e2e-box.cdp-card');
    expect(result.hasOverlayAfterHide).toBe(false);
    expect(result.documentUpdatedCount).toBe(1);
    expect(result.staleIdRejected).toBe(true);
    expect(result.reloadedHasChildren).toBe(true);
  });
});
