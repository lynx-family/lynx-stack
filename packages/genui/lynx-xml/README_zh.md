# Lynx XML

[English](./README.md) | 简体中文

`@lynx-js/genui/lynx-xml` 可以根据提示词生成单个 `.lynxml` 文件。
用声明式 `<page>` 描述初始界面。静态页面只需标记和可选的 CSS。
需要交互时，在主线程脚本里使用 `LynxRuntime` 和 Element PAPI，GenUI 会在组装产物时自动注入运行时。

## 安装

```sh
pnpm add @lynx-js/genui
```

## 快速开始

下面的 `generate` 代表业务自己的模型调用。收到完整回复后组装一次，再按渲染器的能力选择产物。

```ts
import {
  assembleLynxXmlArtifact,
  buildLynxXmlSystemPrompt,
  normalizeLynxXmlArtifact,
  toNativeLynxXmlArtifact,
} from '@lynx-js/genui/lynx-xml';

const systemPrompt = buildLynxXmlSystemPrompt();
const modelOutput = await generate(systemPrompt, userPrompt);
const { text } = assembleLynxXmlArtifact(modelOutput);
const webSource = normalizeLynxXmlArtifact(text);
const nativeSource = toNativeLynxXmlArtifact(webSource);
```

支持 `<page>` 的渲染器可以直接使用 `webSource`。需要主线程脚本创建初始节点树的宿主使用 `nativeSource`。
业务负责模型接入、流式传输、存储和渲染。

## 文档

- [概览与架构](./docs/overview_zh.md)
- [产物与校验](./docs/artifact-guide_zh.md)
- [系统提示词](./docs/system-prompts_zh.md)

在 [GenUI Playground](https://lynx-stack.dev/genui/#/lynx-xml) 中生成并预览页面。
