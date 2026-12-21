# 概览与架构

Lynx XML 产物用一个文件描述 Vanilla Lynx 页面。宿主可直接加载产物，无需构建工程或准备组件目录。
例如，计数器可以在 `<text>` 节点中声明初始值，点击后就地更新同一节点。

## 处理流程

1. 构建[系统提示词](./system-prompts_zh.md)，连同用户需求一起发送给模型。
2. 流式返回期间可以展示源码。等回复完整后，再调用 `assembleLynxXmlArtifact`。
3. 共享的 Lynx XML 解析器读取页面。GenUI 检查页面和脚本，为交互逻辑注入官方主线程运行时，并按需插入预设 CSS。
4. 调用 `normalizeLynxXmlArtifact` 提取、规范化并校验产物。Web 预览保留 `<page>`。只支持脚本的宿主可调用 `toNativeLynxXmlArtifact`，使用共享的 Lynx XML 转换器编译初始页面。

## 源码与预览

当源码发生变化时，Playground 在 **Original** 中展示原始输出，在 **Transformed** 中展示组装后的产物。
服务端在 `done.metadata.modelOutput` 中保留模型原文。后续对话可直接使用原文，避免把运行时代码再次发给模型。
预览使用 `done.text` 中的最终产物。原生预览链接和截图请求使用编译后的版本。

## 校验边界

本包处理源码时不执行脚本。产物通过结构校验后，仍需在目标宿主中验证脚本行为、布局和交互。
交互示例见[产物与校验](./artifact-guide_zh.md)。
