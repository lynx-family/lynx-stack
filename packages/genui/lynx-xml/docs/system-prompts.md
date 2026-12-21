# System prompts

`LYNX_XML_SYSTEM_PROMPT` is the result of `buildLynxXmlSystemPrompt()`.
It asks the model to return one complete `.lynxml` artifact. Both the default
prompt and customized prompts use `<page>` for the initial tree and
`LynxRuntime` for main-thread interactions.

## Customize the prompt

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

| Option              | Default | Effect                                                                                                               |
| ------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| `engineVersion`     | `'4.2'` | Sets the root engine version. Use numeric segments separated by dots.                                                |
| `appendix`          | Omitted | Appends application instructions after the built-in requirements.                                                    |
| `outputInstruction` | Default | Replaces the raw-artifact delivery bullet with a non-empty string, or passes `false` to omit it for outer envelopes. |
| `stylePreset`       | `false` | Set `'default'` to let the model use built-in utility classes. Pass the same value during assembly.                  |

New Playground Create conversations and Bench groups enable StylePreset by
default. The package API leaves it off unless requested.

## Runtime guidance

The prompt combines Vanilla Lynx guidance with requirements for single-file
output, explicit Flex layout and main-thread events. The model writes the
business logic. GenUI supplies the implementation of `LynxRuntime` when it
[assembles the artifact](./artifact-guide.md).
