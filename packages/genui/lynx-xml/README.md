# Lynx XML

English | [简体中文](./README_zh.md)

`@lynx-js/genui/lynx-xml` helps you generate a single `.lynxml` file from a prompt.
Describe the initial UI in a declarative `<page>`. For interactions, write a
main-thread script using `LynxRuntime` and Element PAPI. GenUI supplies the
runtime during assembly. A static page needs only markup and optional CSS.

## Install

```sh
pnpm add @lynx-js/genui
```

## Quick start

Use your own model client for `generate`. Assemble the complete response once
and select the output your renderer accepts.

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

Use `webSource` for a renderer that understands `<page>`. Use `nativeSource`
for a host that requires the initial tree in a main-thread script.
Your application controls model access, streaming, storage and rendering.

## Documentation

- [Overview and architecture](./docs/overview.md)
- [Artifacts and validation](./docs/artifact-guide.md)
- [System prompts](./docs/system-prompts.md)

Try the [GenUI Playground](https://lynx-stack.dev/genui/#/lynx-xml).
