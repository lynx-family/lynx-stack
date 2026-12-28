# Text fields on plain HTML

`x-input` and `x-textarea` (and `input`, `textarea`, `-ng`): the engine runs
a component of `web-core-engine`, and the main thread draws the field's box as
a plain element with the browser's control in it. The parts:
`src/engine/text_field.rs`, `src/binding/text_field.rs` and
`ts/engine-realm/text-field.ts` on the engine's side, `ts/runtime/text-fields.ts`
and `ts/text-control.ts` on the page's, and the control's rules in
`ts/engine-layout.ts`.

The component (`web-core-engine/src/lynx/text_field.rs`) has the rules, the
events and the UI methods, and its value is the one a card reads. The main
thread has the control: an `<input>` or `<textarea>`, which the browser needs
for the keyboard, the IME, autofill, the clipboard, undo and the caret.

## What each side does

"web-core" is `@lynx-js/web-elements`' `XInput` and `XTextarea`. Rows marked
**R** are differences a card can see that are not decided on. R4, R7 and R8 were such
rows and are built as web-core has them; the numbers are kept.

| Behaviour                                                                   | The component                                                                                                | web-core                                                                                                                                                             | The control must                        |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `input`                                                                     | once per edit that changed the value: `value, textLength, cursor, isComposing, selectionStart, selectionEnd` | same detail, on every native `input`, also when the filter took everything back **R1**                                                                               | report the value and the selection      |
| `input` in a composition                                                    | with `send-composing-input` alone; always one at the end                                                     | same. With the attribute, none at the end **R2**                                                                                                                     | report each step and the end            |
| `focus`, `blur`                                                             | `{value}`                                                                                                    | same                                                                                                                                                                 | report both                             |
| `confirm`, input                                                            | Enter: `{value}`                                                                                             | Enter submits the form, same detail                                                                                                                                  | report Enter, though it changes nothing |
| `confirm`, textarea                                                         | with `confirm-enter`, after that Enter's `input`                                                             | with `confirm-enter`, at the key's release; an Enter that ends a composition confirms too                                                                            | report Enter                            |
| `selection`                                                                 | a selected range: `{selectionStart, selectionEnd}`                                                           | same, from the native `select`                                                                                                                                       | report each change                      |
| the native `input`                                                          | not visible                                                                                                  | stopped at the `<form>`; `beforeinput`, `change`, `select` and `composition*` get out                                                                                | stop all of them. Key events get out    |
| `maxlength`                                                                 | 140 without one; UTF-16 units; cuts what was typed, never what was there; after a composition                | same, by the browser. Text over the limit is cut in the same way                                                                                                     | see "The late answer"                   |
| `type="number"`, `input-filter`                                             | after `maxlength`, always                                                                                    | same order; `number` alone filters only while something listens for `input` **R3**                                                                                   | nothing                                 |
| a pattern that is no `RegExp`                                               | filters nothing                                                                                              | throws in the listener, so no `input` event                                                                                                                          | nothing                                 |
| `setInputFilter`                                                            | filters                                                                                                      | does not filter                                                                                                                                                      | nothing                                 |
| `maxlines`                                                                  | enforced (native)                                                                                            | not read                                                                                                                                                             | nothing                                 |
| `readonly`                                                                  | takes the focus, a selection, `focus` and `blur`; no edit                                                    | same                                                                                                                                                                 | be `readonly`                           |
| `confirm` in a `readonly` input                                             | none: Enter edits nothing                                                                                    | Enter submits the form **R9**                                                                                                                                        | nothing                                 |
| `disabled="false"`, `readonly="false"`                                      | off                                                                                                          | on: the attribute is there **R5**                                                                                                                                    | show what the engine says               |
| a press in the padding                                                      | focuses                                                                                                      | focuses: the padding is the `<input>`'s                                                                                                                              | lie over the padding                    |
| `select`, `setSelectionRange` without focus                                 | nothing                                                                                                      | change the selection the field keeps **R6**                                                                                                                          | nothing                                 |
| `placeholder`, `placeholder-*`, `::placeholder`                             | the `::placeholder` pseudo-element over the UA sheet's attributes                                            | the control's own; `::placeholder` reaches an input alone                                                                                                            | show the engine's values                |
| `confirm-type`, the keyboard of `type`                                      | `enterkeyhint` (`send`), `inputmode`                                                                         | same                                                                                                                                                                 | have both attributes                    |
| `autocomplete`, `spell-check`, `ios-spell-check`, `show-soft-input-onfocus` | not read; this runtime maps them as web-core does (`hints_of`)                                               | `autocomplete`, `spellcheck`, `virtualkeyboardpolicy` of the control. A textarea hears `ios-spell-check` alone of the two, and an input no `show-soft-input-onfocus` | have the attributes                     |
| size without `width` or `height`                                            | 20 characters, one line or two                                                                               | 20 characters; one line, or two and fixed for a textarea                                                                                                             | have the engine's box                   |
| text wider than the field                                                   | cut off                                                                                                      | the control scrolls to the caret                                                                                                                                     | does so, being a control                |
| a textarea with a `height` and a border or padding                          | the box is that high (`border-box`, Lynx's default)                                                          | web-elements' `<textarea>` is `content-box`, unlike its `<input>`, so it is higher **R10**                                                                           | have the engine's box                   |
| password                                                                    | one dot per character                                                                                        | one per UTF-16 unit                                                                                                                                                  | web-core's                              |

The size is that of a hidden text, 20 times the letter `x` in the field's font
for the 20 characters of HTML's default width; `docs/lynx-view-compat.md` ("Text fields") has the
numbers next to web-core's. An input's height is a `normal` line whatever its
`line-height`; a textarea's follows it. The hidden text is a box of the
shadow tree, so a field has one hidden element for it on the main thread.

## The contract

**The control is the editing host, laid over the whole field.** Its platform
node is the component's editor, a child of the field's box, so the border, the
background, the radius and the children of the field stay its own. Its
rectangle is not the editor's: the engine sends the field's border box, with
the field's border widths (transparent) and its padding (`control_layout`).

The reason is the keyboard of a phone. A browser opens it for a focus made
while it handles the user's press, and one the engine answers with is made
after the handler. With the control over the padding and the border, a press
anywhere in the field is a press on the control, and the browser focuses it by
itself; the engine hears of it afterwards. It also draws the text where the
engine has it, and a textarea's padding scrolls with the text, as in web-core.
The border is a border of the control and not more padding because a scrolled
text is cut at the control's padding edge.

A press on something an author placed over the control (a child of the field
with a `z-index`) is that child's, as anywhere.

**Main thread to engine**: the message `field` (`FieldMessage` of
`ts/runtime/protocol.ts`), with the node's id and one report. Offsets are UTF-16
units.

| Message         | Fields                                                  | When                                                                                              |
| --------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `edit`          | `version, seq, value, start, end, lineBreak, composing` | each native `input`; the end of a composition; Enter in an `<input>`                              |
| `select`        | `version, seq, start, end`                              | the selection differs from the last one both sides know, with the focus and outside a composition |
| `focus`, `blur` |                                                         | the control's own events                                                                          |

**Engine to main thread.** Three ops, and those every element has.

| Op                                | Fields                                                                                                                                                              | When                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SetFieldValue` (28)              | `version, seen, start, end, value`                                                                                                                                  | a script's write (`value`, `setValue`, `addText`, `sendDelEvent`): `version` is one more. A correction: the value after an `edit` is not the reported one |
| `SetFieldSelection` (29)          | `version, seen, start, end`                                                                                                                                         | the engine's selection moved with no change of the value and is not the reported one                                                                      |
| `SetFieldFocus` (30)              | `focused`                                                                                                                                                           | the document's focus is not what the browser has                                                                                                          |
| `SetAttribute`, `RemoveAttribute` | `type` (`text`, `password`), `inputmode`, `enterkeyhint`, `placeholder`, `disabled`, `readonly`, `maxlength`, `autocomplete`, `spellcheck`, `virtualkeyboardpolicy` | as they change. The first three are the editor's attributes                                                                                               |
| `SetStyle`                        | the text properties, and the four `--l-placeholder-*` of the `::placeholder`'s computed values                                                                      | all of them with the `Create`; then as they change                                                                                                        |

**The engine's rules.**

1. A report whose `version` is older than the field's is ignored, `focus` and
   `blur` apart. The write it did not know replaces it on screen, as a
   `setValue` that came after the key does in web-core.
2. The engine keeps the value it last _accepted_: after an edit outside a
   composition was corrected, or a script wrote. What an `edit` inserted is the
   difference between that and the reported value, with the text after the
   caret taken as the common end. It is right after several edits it had not
   answered, and over a whole composition; the inserted text of the last event
   alone is not (`abc` with a limit of 3, then `d` and `e` before the answer:
   only `e` would be taken back).
3. `edit`: write the value and the selection into the editor
   (`Document::set_host_value`), then dispatch the component's event with
   `Document::dispatch_element_event`: `input` with
   `EventDetail::Input { input_type, data, is_composing }`, `data` being the
   difference and `input_type` `insertLineBreak` for `lineBreak`; or
   `compositionend` for the first report that is not `composing` after one that
   was. Then the engine's selection-change event.
   An `edit` of a field that was made `readonly` or `disabled` meanwhile is
   answered with the value the field has.
4. `focus` and `blur` are `Document::focus(editor)` and `blur()`, and the
   component hears `take_focus_events`. The main thread does not report a focus
   the engine asked for. It reports `blur` when the browser refused it.

**The main thread's rule.** An answer with a newer `version` always applies, and
ends a composition. One with the same `version` applies if `seen` is the last
`seq` sent and nothing is being composed; if not, the answer to the newer
report comes. The engine must therefore answer every `edit` that it corrected.

**Why the two counters stay on one thread.** A report is handled in the task of
its DOM event, and a flush applied in the task that sent it. But both sides can
post in one task before either message is handled, because each waits for the
running script to return (`ts/runtime/microtask-delivery.ts`):

- `version`: a script blurs a field that is composing, flushes, writes its value
  and flushes again. Applying the first flush ends the composition, which the
  control reports with the old version while the second flush is already sent.
  Without the version the engine would take the composed text over the
  script's value, and the control would show the script's.
- `seq`: a page's script makes several edits in one task
  (`document.execCommand`). The correction of the first arrives after the last
  was made. Without `seen` it would replace the text of the last one, which the
  engine has accepted and does not send again.

`check:engine-realm` runs both.

**Text properties.** The browser's inner tree inherits from the control and
matches none of the view's rules. A control has its own value for most text
properties, so the engine states them on it, and the engine's sheet resets the
rest, over a `*` rule of the view. Chrome's `::placeholder` colour loses to the
sheet's.

**For the applier.** `insertBefore` on a focused control takes the focus away; a
moved field needs `moveBefore` where the browser has it (from the DOM standard,
not run here), and the applier does not do that yet. `input`, `focus` and
`blur` of a field come from the component, so no DOM listener is added for them
(`INPUT_EVENTS` of `ts/runtime/events.ts` has none of the names).

## The late answer

A correction is applied after the browser has changed the control, but in the
task of the `input` event, so no frame paints a refused character.
`scripts/engine-realm-check.ts --measure` counts the edits a frame painted, in a
field whose `input-filter` refuses every character: a key, five characters at
once (`Input.insertText`, not a real paste) and the end of a composition.

The browser enforces `maxlength` as well, by one attribute, with the engine's limit and its
default of 140. In Chrome it agrees with the component on every case tried:
UTF-16 units, no half surrogate pair, a character sequence cut inside, text
already over the limit kept, a composition cut at its end. What it still gives
is undo: a correction writes the control's value, and Chrome then has nothing
to undo.

A correction that a card's own `input` listener makes with `setValue` comes
after the task of the edit: before the next frame from the main-thread script,
later from the BTS.

### `RegExp` and `regex-lite`

Compared over 60 patterns, with the component's translation of `\uXXXX`
(`compile_filter`) and `value.replace(new RegExp(pattern, 'g'), '')`. The same:
character classes, `\d`, `\w`, `\b`, escapes of punctuation, groups,
quantifiers, anchors, and a character outside the BMP by itself or in a class.
Where they differ, a card sees a difference from web-core:

| Pattern                                                    | JavaScript                                    | `regex-lite`                             |
| ---------------------------------------------------------- | --------------------------------------------- | ---------------------------------------- |
| `\s`, `\S`                                                 | also U+00A0 and U+3000, the ideographic space | ASCII white space alone                  |
| `[^\ud800-\udfff]`, `\ud83d\ude00` (written to find emoji) | match surrogate halves                        | does not compile                         |
| `(?=…)`, `(?!…)`, `(?<=…)`, `(a)\1`, `\k<n>`               | lookaround, backreferences                    | does not compile                         |
| `[[]`, `[a[b]`, `[^]`, `[\w-z]`, `[a&&b]`, `[a~~b]`        | plain characters, any character               | does not compile                         |
| `{`, `a{`, `a{,2}`                                         | the characters                                | does not compile                         |
| `\p{L}`, `\cA`, `\e`                                       | the letters `p{L}`, a control character, `e`  | does not compile                         |
| `[]a]`                                                     | an empty class, then `a]`                     | a class of `]` and `a`                   |
| `\u{61}`                                                   | 61 times `u`                                  | `a`                                      |
| `\<`, `\z`                                                 | the characters                                | the start of a word, the end of the text |
| `(?i)`, `(?s)`, `a++`                                      | throws                                        | flags, a repetition                      |

What does not compile filters nothing.

## Not tested

A phone's keyboard. A press in the field focuses the control inside the
browser's own handling, which is what a browser asks for; a focus that a script
asks for (`focus`, `controlKeyBoard`) arrives as a message and may not open it.
Autofill, a paste from the clipboard, Safari and Firefox.
