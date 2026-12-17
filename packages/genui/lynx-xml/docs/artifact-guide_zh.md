# 产物与校验

## 编写页面

在 `<lynx>` 下直接放置一个 `<page>`。可见文字用 `<text>` 包裹，标记内的 XML 实体需要转义，
CSS 和 JavaScript 保留原文。静态页面可以省略脚本。下面是交互计数器在组装前的模型输出。

```xml
<!doctype lynx>
<lynx engine-version="4.2">
  <page class="root">
    <text id="count" class="button">0</text>
  </page>
  <style>
    .root { display: flex; flex-direction: column; }
    .button { width: 80px; height: 48px; line-height: 48px; text-align: center; }
  </style>
  <script thread="main">
    const stopRender = LynxRuntime.onRenderPage(() => {
      stopRender();
      const page = __GetPageElement();
      const label = __QuerySelector(page, "#count", {});
      const rawText = __GetChildren(label)[0];
      const options = {};
      let count = 0;
      function increment() {
        count += 1;
        __SetAttribute(rawText, "text", String(count));
        LynxRuntime.flushElementTree();
      }
      __AddEventListener(label, "tap", increment, options);
      LynxRuntime.onDestroy(() => {
        __RemoveEventListener(label, "tap", increment, options);
      });
    });
  </script>
</lynx>
```

运行时会在渲染回调执行前创建初始节点树。调用 `__GetPageElement()` 取得已有页面，保存节点引用供后续更新。
示例只绑定一次事件，点击时修改原始文本子节点，销毁时移除监听。首次刷新由宿主完成。
处理宿主的数据更新时，把原始选项传给 `LynxRuntime.flushElementTree(options)`。

## 组装与校验

```ts
import {
  assembleLynxXmlArtifact,
  normalizeLynxXmlArtifact,
  toNativeLynxXmlArtifact,
} from '@lynx-js/genui/lynx-xml';

const { text } = assembleLynxXmlArtifact(modelOutput);
const source = normalizeLynxXmlArtifact(text);
const nativeSource = toNativeLynxXmlArtifact(source);
```

- `assembleLynxXmlArtifact` 提取模型输出并检查声明式页面，在交互代码前内联 `@lynx-js/lynx-runtime/iife/mts`。主线程脚本直接使用全局的 `LynxRuntime`，无需导入或复制 SDK。
- `normalizeLynxXmlArtifact` 从说明文字或代码围栏中提取完整产物，补齐缺失的 doctype 并校验结构。已有的纯脚本产物也可使用该接口。
- `toNativeLynxXmlArtifact` 将页面编译为原生宿主所需的脚本。纯脚本产物会原样返回。
- `validateLynxXmlArtifact` 对独立 `.lynxml` 产物执行静态校验（文档信封、规范块顺序、JavaScript 语法、编译器专用或旧版 Element PAPI 全局变量及线程全局白名单；GenUI 仅主线程契约可传 `{ disallowBackgroundScript: true }`）。声明式 `<page>` 文档需先经 `toNativeLynxXmlArtifact` 转换。该方法不执行 JavaScript、不校验 CSS，也不保证运行时渲染；可使用 `formatLynxXmlValidationIssues(result.issues, options?)` 格式化诊断信息。

## 预设样式

向[提示词构建函数](./system-prompts_zh.md)和组装函数同时传入 `{ stylePreset: 'default' }` 即可使用预设工具类。
GenUI 会将匹配的规则插入自定义 CSS 之前。如果只想为已有产物添加样式，调用 `applyLynxXmlStylePreset(source)` 即可保留原脚本。

## 流式传输与错误处理

保留模型原文用于编辑或继续对话。解析或组装失败时，展示诊断信息并保留上一次成功的预览。
组装过程不会执行生成的脚本，仍需在宿主中验证 CSS 和交互行为。
