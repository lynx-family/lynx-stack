# LynXML postcards

Use the arrows to browse three postcards about Lynx, ReactLynx, and Rspeedy.
Edit [`postcard.page.lynxml`](./postcard.page.lynxml) to change the layout,
main-thread interactions, or styles.

| Runtime      | File                                             | How it works                                                                                                |
| ------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Lynx for Web | [`postcard.page.lynxml`](./postcard.page.lynxml) | Web reads the declarative `<page>` tree directly. No conversion is required.                                |
| Lynx engine  | [`postcard.lynxml`](./postcard.lynxml)           | The build converts `<page>` into main-thread JavaScript that creates the same element tree on first render. |

## Preview on Web

Open [`index.html`](./index.html) in a browser with network access. It loads
Web Core and the three logos from a CDN. To support opening the HTML file
directly from disk, the example embeds the source in a `lynxml` template
literal and passes a Blob URL to `<lynx-view>`. Keep that string in sync with
`postcard.page.lynxml` and escape the closing script tag as `<\/script>`.

When serving the source over HTTP, a page with Lynx for Web loaded can
point the view directly at the file.

```html
<lynx-view height="auto" url="./postcard.page.lynxml"></lynx-view>
```

## Build for the Lynx engine

From the repository root, build the example and its workspace dependencies.

```sh
pnpm turbo build --filter @lynx-js/example-lynxml-page
```

The example's [build script](./package.json) runs the following command in
this directory.

```sh
lynxml build --target lynx postcard.page.lynxml
```

By default, the CLI writes [`postcard.lynxml`](./postcard.lynxml) next to the
source. Use `-o` or `--output` to choose a different filename.

```sh
lynxml build --target lynx postcard.page.lynxml -o preview.lynxml
```

Serve the generated file and open its URL in Lynx Explorer. Rebuild it after
editing the source. Any manual changes to the generated file will be overwritten.
