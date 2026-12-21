# Overview and architecture

A Lynx XML artifact describes a Vanilla Lynx page in a single file. The host
loads it directly without a project build or a component catalog. For example,
a counter can declare its initial value in a `<text>` node and update that same
node on each tap.

## Processing pipeline

1. Build the [system prompt](./system-prompts.md) and send it with the user request to your model.
2. Display streamed text as it arrives. Wait for the full response before calling `assembleLynxXmlArtifact`.
3. The shared Lynx XML parser reads the page. GenUI checks the page and script, adds the official main-thread runtime for interactions and optionally inserts preset CSS.
4. Call `normalizeLynxXmlArtifact` to extract, normalize and validate the artifact. Keep `<page>` in the Web preview. For a script-only host, call `toNativeLynxXmlArtifact` to compile the page with the shared Lynx XML transform.

## Source and preview

The Playground shows the authored source as **Original** and the assembled
artifact as **Transformed** when they differ. The server returns the original
response in `done.metadata.modelOutput`. Use it for follow-up prompts to avoid
sending the runtime back to the model. Use the final `done.text` for preview.
Native preview links and screenshot requests use the compiled form.

## Validation boundary

The package processes source without running it. A valid envelope cannot
guarantee correct JavaScript, layout or interactions. Test the resulting page
in the target host. See [Artifacts and validation](./artifact-guide.md) for an
interactive example.
