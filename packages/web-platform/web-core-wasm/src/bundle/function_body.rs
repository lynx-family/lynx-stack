// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! What each section of a container is to a realm, and its text as a
//! function body: the form of a card body the browser's own engine runs,
//! which loads no ES module.
//!
//! A body is in strict mode, and reads `navigator`, `postMessage` and `window`
//! as `undefined`, as under web-core's wrapper (`markupResource.ts`). They are
//! declared around the function that holds the card's text, so that a card may
//! declare the same names. The Lynx names are globals of the realm.
//!
//! `root` and `main-thread` of a lazy bundle, one whose own configuration has
//! `isLazy`, are expressions, whose value is the component's, unless they are
//! empty: there is no value to assign then. A custom section named `*.json` is
//! its text. Every other chunk is a program. web-core's decode worker also
//! writes the expression form for the nonempty code of a lazy bundle alone.
//!
//! [`FunctionBodyTable`] is every body the main-thread realm can load of a
//! decoded template, under its URL (`section_url.rs`). The URLs, and the
//! collisions refused, are `placement.rs`'s walk. The background scripts
//! (`Manifest`) are not the engine's: the page hands them to the background
//! thread's Worker.

use serde_json::Value;
use url::Url;

use crate::bundle::placement::{Placement, Section, SectionConflict};
use crate::bundle::web::WebTemplate;

const CHUNK_SCOPE_OPEN: &str = "(function () { ";

const CHUNK_SCOPE_CLOSE: &str = "\n})();";

const ROOT: &str = "root";
const MAIN_THREAD: &str = "main-thread";

const PROLOGUE: &str = concat!(
  "\"use strict\"; ",
  "const navigator = void 0, postMessage = void 0; ",
  "let window = void 0; ",
);

pub(crate) fn bare(name: &str) -> &str {
  name.strip_prefix('/').unwrap_or(name)
}

#[expect(
  clippy::case_sensitive_file_extension_comparisons,
  reason = "a URL path is case-sensitive, as is Node's own extension match"
)]
fn json_path(name: &str) -> bool {
  name.ends_with(".json")
}

fn program(body: &str) -> String {
  [PROLOGUE, CHUNK_SCOPE_OPEN, body, CHUNK_SCOPE_CLOSE].concat()
}

fn expression(body: &str) -> String {
  [
    PROLOGUE,
    CHUNK_SCOPE_OPEN,
    "module.exports = ",
    body,
    CHUNK_SCOPE_CLOSE,
  ]
  .concat()
}

fn function_body(section: Section, name: &str, lazy: bool, body: &str) -> String {
  let name = bare(name);
  if section == Section::Custom && json_path(name) {
    body.to_owned()
  } else if lazy && matches!(name, ROOT | MAIN_THREAD) && !body.is_empty() {
    expression(body)
  } else {
    program(body)
  }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct FunctionBodyTable {
  pub main_thread: Vec<(Url, String)>,
}

impl WebTemplate {
  pub(crate) fn function_body_table(
    &self,
    container: &Url,
  ) -> Result<FunctionBodyTable, SectionConflict> {
    let lazy = self.config.get("isLazy").and_then(Value::as_str) == Some("true");
    let write = |section: Section, name: &str, body: &str| function_body(section, name, lazy, body);
    let mut placement = Placement::default();
    placement.lepus_code(
      container,
      self
        .lepus_code
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str())),
      write,
    )?;
    placement.custom_sections(container, self.custom_sections.as_ref(), write)?;
    Ok(FunctionBodyTable {
      main_thread: placement.into_entries().into_iter().collect(),
    })
  }
}

#[cfg(test)]
mod tests {
  use url::Url;

  use super::function_body;
  use crate::bundle::placement::Section;
  use crate::bundle::web;

  fn main_thread_body(name: &str, body: &str) -> String {
    function_body(Section::Lepus, name, false, body)
  }

  fn section_body(path: &str, body: &str) -> String {
    function_body(Section::Custom, path, false, body)
  }

  #[test]
  fn a_decoded_template_answers_each_chunk_as_a_function_body() {
    let template =
      web::decode(&crate::fixtures::sections("basic-bindtap")).expect("the fixture decodes");
    let root = &template.lepus_code["root"];
    let prologue =
      "\"use strict\"; const navigator = void 0, postMessage = void 0; let window = void 0; ";
    assert_eq!(
      main_thread_body("root", root),
      format!("{prologue}(function () {{ {root}\n}})();")
    );
    assert_eq!(
      section_body("utils", "f();"),
      format!("{prologue}(function () {{ f();\n}})();")
    );
  }

  #[test]
  fn the_table_places_each_body_where_the_container_registers_it() {
    let template =
      web::decode(&crate::fixtures::sections("basic-bindtap")).expect("the fixture decodes");
    let container = Url::parse("https://example.com/cards/basic.web.bundle?v=1").unwrap();
    let table = template.function_body_table(&container).unwrap();
    let entry = "https://example.com/cards/basic.web.bundle/root.js?v=1";
    let root = table
      .main_thread
      .iter()
      .find(|(url, _)| url.as_str() == entry);
    assert_eq!(
      root.map(|(_, body)| body.clone()),
      Some(main_thread_body("root", &template.lepus_code["root"]))
    );
  }

  #[test]
  fn root_and_main_thread_are_values_in_a_lazy_bundle_alone() {
    let container = Url::parse("https://example.com/some.web.bundle").unwrap();
    let ends = |config: Option<&str>| {
      let template = web::WebTemplate {
        config: config
          .map(|lazy| ("isLazy".to_owned(), lazy.into()))
          .into_iter()
          .collect(),
        lepus_code: ["chunk", "lib__main-thread", "main-thread", "root"]
          .map(|name| (name.to_owned(), "text".to_owned()))
          .into(),
        ..web::WebTemplate::default()
      };
      let table = template.function_body_table(&container).unwrap();
      table
        .main_thread
        .into_iter()
        .map(|(url, body)| {
          let name = url.path_segments().unwrap().next_back().unwrap().to_owned();
          (name, body.ends_with("{ module.exports = text\n})();"))
        })
        .collect::<Vec<_>>()
    };
    let written = |value: bool| {
      [
        ("chunk.js".to_owned(), false),
        ("lib__main-thread.js".to_owned(), false),
        ("main-thread.js".to_owned(), value),
        ("root.js".to_owned(), value),
      ]
    };
    assert_eq!(ends(Some("true")), written(true));
    assert_eq!(ends(Some("false")), written(false));
    assert_eq!(ends(None), written(false));
  }

  #[test]
  fn an_empty_root_or_main_thread_of_a_lazy_bundle_is_a_program() {
    for name in ["main-thread", "root"] {
      let lazy = |body| function_body(Section::Lepus, name, true, body);
      assert_eq!(lazy(""), main_thread_body(name, ""));
      assert!(lazy(" ").ends_with("{ module.exports =  \n})();"));
    }
  }

  #[test]
  fn two_bodies_at_one_url_are_refused() {
    let template = web::WebTemplate {
      lepus_code: [("x".to_owned(), "f();".to_owned())].into(),
      custom_sections: Some(serde_json::json!({ "x": { "content": "g();" } })),
      ..web::WebTemplate::default()
    };
    let container = Url::parse("https://example.com/card.web.bundle").unwrap();
    let conflict = template.function_body_table(&container).unwrap_err();
    assert_eq!(
      conflict.0.as_str(),
      "https://example.com/card.web.bundle/x.js"
    );
  }

  #[test]
  fn a_json_custom_section_is_its_text_and_a_json_chunk_a_program() {
    assert_eq!(section_body("/data.json", "{\"a\":1}"), "{\"a\":1}");
    assert!(main_thread_body("data.json", "f();").ends_with("(function () { f();\n})();"));
  }
}
