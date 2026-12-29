# Text test fixtures

`Ahem.ttf` is the CSS Working Group's deterministic test font, vendored from
the web-platform-tests repository at `fonts/Ahem.ttf` (SHA-256
`b719ecb31c5b21fc573c03f6421c74ac63c271a5a3ff841e34f9705fb94b8448`).
Every printable glyph is one em wide, which makes text-layout geometry exact
and independent of fonts installed on the test host.

The web-platform-tests project distributes this fixture under its 3-Clause
BSD license. Copyright web-platform-tests contributors. See
<https://github.com/web-platform-tests/wpt/blob/master/LICENSE.md>.

`Roboto-Regular.ttf` is the second text fixture, vendored from
<https://github.com/googlefonts/roboto-2> at `src/hinted/Roboto-Regular.ttf`
(SHA-256
`56a45233d29f11b4dfb86d248e921939d115778f87325e7ae8cc108383d6664d`).
Ahem has only regular em squares, so the tests that need real letterforms, a
second face or characters Ahem does not cover register Roboto. It is committed
rather than resolved from the host so that those tests measure the same font
on every machine.

Google distributes Roboto under the Apache License 2.0, reproduced verbatim
in `Roboto.LICENSE.txt`. Copyright 2015 Google Inc.

`NotoColorEmoji-Subset.ttf` is a four-glyph subset of Noto Color Emoji
(U+2705, U+1F440, U+1F389, U+1F920) with `COLR` color glyphs, vendored from
the Linebender project's 2D renderer repository at commit
`a9636048f7e1b9ffcde21de86afc01846e306b88`, path
`examples/assets/noto_color_emoji/NotoColorEmoji-Subset.ttf` (SHA-256
`467e3e7074b6cdf8bbb7795124eb88f87a08934f1446d5716795554cfb6e00cb`). The font
fallback tests answer emoji requests with it: the color emoji fonts installed
on a host differ between machines, and a CI host may have none.

Google distributes Noto Color Emoji under the SIL Open Font License 1.1,
reproduced verbatim in `NotoColorEmoji.LICENSE.txt`. Copyright 2021 Google
Inc.
