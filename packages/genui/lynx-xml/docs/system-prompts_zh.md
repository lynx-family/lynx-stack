# 系统提示词

`LYNX_XML_SYSTEM_PROMPT` 等同于 `buildLynxXmlSystemPrompt()` 的返回值。
提示词要求模型只返回一个完整的 `.lynxml` 产物。默认提示词和自定义提示词都用 `<page>` 描述初始节点树，用 `LynxRuntime` 处理主线程交互。

## 自定义提示词

```ts
import {
  assembleLynxXmlArtifact,
  buildLynxXmlSystemPrompt,
  LYNX_XML_ENGINE_VERSION,
} from '@lynx-js/genui/lynx-xml';

const options = { stylePreset: 'default' } as const;
const prompt = buildLynxXmlSystemPrompt({
  ...options,
  engineVersion: LYNX_XML_ENGINE_VERSION,
  appendix: 'Use the supplied product names verbatim.',
});
const modelOutput = await generate(prompt, userPrompt);
const { text } = assembleLynxXmlArtifact(modelOutput, options);
```

| 选项                | 默认值  | 作用                                                                              |
| ------------------- | ------- | --------------------------------------------------------------------------------- |
| `engineVersion`     | `'4.2'` | 指定根标签上的引擎版本，使用点分隔的数字。                                        |
| `appendix`          | 省略    | 在内置要求后追加业务指令。                                                        |
| `outputInstruction` | 默认    | 传入非空字符串替换原始产物输出格式要求，或传 `false` 省略该条以配合外层封装协议。 |
| `stylePreset`       | `false` | 设为 `'default'` 后允许使用内置工具类。组装产物时传入相同的值。                   |

Playground 的新建 Create 对话和 Bench 分组默认启用 StylePreset。直接使用包 API 时需要显式开启。

## 运行时约定

提示词结合 Vanilla Lynx 指南和单文件输出、显式 Flex 布局、主线程事件等要求。
模型只需编写业务逻辑。GenUI 在[组装产物](./artifact-guide_zh.md)时提供 `LynxRuntime` 的实现。
