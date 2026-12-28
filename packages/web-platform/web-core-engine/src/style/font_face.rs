// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The `@font-face` faces a document's sheets declare, and the loads its text
//! asks for.
//!
//! CSS Fonts 4 ("Font loading guidelines") loads a face only when text uses
//! it, so a mounted rule is not a fetch. Each rule's descriptors, read from
//! stylo's parsed rule, are declared to the document's `TextContext`, which
//! selects faces for each run it shapes and raises a request the first time
//! one is needed; the `src` list stays here, keyed by the face, because only
//! an embedder fetching the face reads it. Requests are therefore raised
//! during layout, and the embedder drains them after it lays out.
//!
//! A face's arrival is a change to the fonts of the paragraphs that waited
//! for it and of no other, so it relayouts exactly those. Each shaping's
//! waits are filed under the paragraph that shaped, by the layout state's
//! `own_font_waits`, keyed by `FontRequest`: a declared face, a script's
//! fallback fonts, or emoji. A failed face relayouts the same paragraphs,
//! since font matching treats it as absent and may then select another face
//! or family.
//!
//! The declarations belong to one `TextContext`; a context adopted later is
//! given every face again. A sheet that declares a new face after text was
//! shaped relayouts all text once, because a run naming that family shaped
//! before the face existed and recorded no wait.
//!
//! The faces of a sheet that is replaced or removed are no longer declared.
//! One that is not loaded is absent from then on, as a face that failed is.
//! One that is loaded stays in the `TextContext`, which cannot give a font
//! back, and text that names its family goes on using it.
//!
//! A context whose host answers fallback misses itself raises the other kind
//! of request, a script's fallback fonts at a weight class, during the same
//! shaping, into a queue of its own. One drain of that queue is one request
//! per weight class carrying every script it asked for, so a paragraph of
//! Han and kana asks the host once per weight. An answer closes every script
//! of its request, registers its fonts in every script's fallback list and
//! wakes the paragraphs that waited for any of them, as a face's arrival does
//! (only the text that waited relayouts). An empty
//! answer changes no font, so its waiters are dropped without a relayout.
//!
//! The same drain carries at most one emoji request, ISO 15924 `Zsye` with
//! the emoji characters the context missed, whatever their weight. Every
//! emoji answer wakes every paragraph waiting on emoji, empty or not: an
//! answer also returns the context's other pending emoji characters to
//! unasked, and only a relayout asks for them again.
//!
//! A context no document owns, such as a Worker's canvas context, drains and
//! answers through the same request type, which is why `take` and `answer`
//! take the context rather than the document.

use crate::layout_engine::text::{
  FontBlob, FontFaceDescriptor, FontFaceId, FontRequest, TextContext,
};
use parley::fontique::Script;
use rustc_hash::FxHashMap;
use stylo::font_face::{FontFaceRule, FontStyleRange, FontWeightRange, FontWidthRange, Source};
use stylo::servo_arc::Arc;
use stylo::shared_lock::Locked;

use crate::tree::document::Document;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FontFaceRequest {
  pub id: FontFaceId,
  pub family: String,
  pub sources: Vec<FontFaceSource>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FontFaceSource {
  Url(String),
  Local(String),
}

const EMOJI: Script = Script::from_bytes(*b"Zsye");

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct FallbackFontRequest {
  scripts: Vec<Script>,
  bold: bool,
  locale: Option<String>,
  characters: String,
}

impl FallbackFontRequest {
  pub fn scripts(&self) -> impl ExactSizeIterator<Item = &str> + '_ {
    self.scripts.iter().map(Script::as_str)
  }

  #[must_use]
  pub(crate) fn is_emoji(&self) -> bool {
    self.scripts == [EMOJI]
  }

  #[must_use]
  pub fn characters(&self) -> &str {
    &self.characters
  }

  #[must_use]
  pub const fn bold(&self) -> bool {
    self.bold
  }

  #[must_use]
  pub fn locale(&self) -> Option<&str> {
    self.locale.as_deref()
  }

  pub(crate) fn take(context: &mut TextContext) -> Vec<Self> {
    let asked = context.take_fallback_requests();
    let emoji = context.take_emoji_requests();
    if asked.is_empty() && emoji.is_empty() {
      return Vec::new();
    }
    let locale = context.locale().map(|locale| locale.as_str().to_owned());
    let mut requests: Vec<Self> = [false, true]
      .into_iter()
      .filter_map(|bold| {
        let scripts: Vec<Script> = asked
          .iter()
          .filter(|&&(_, asked_bold)| asked_bold == bold)
          .map(|&(script, _)| script)
          .collect();
        (!scripts.is_empty()).then(|| Self {
          scripts,
          bold,
          locale: locale.clone(),
          characters: String::new(),
        })
      })
      .collect();
    if !emoji.is_empty() {
      requests.push(Self {
        scripts: vec![EMOJI],
        bold: false,
        locale,
        characters: emoji,
      });
    }
    requests
  }

  pub(crate) fn answer(&self, context: &mut TextContext, fonts: Vec<FontBlob>) -> usize {
    if self.is_emoji() {
      context.answer_emoji(&self.characters, fonts)
    } else {
      context.answer_fallback(&self.scripts, self.bold, fonts)
    }
  }
}

pub(crate) type DeclaredRule = Arc<Locked<FontFaceRule>>;

#[derive(Debug)]
struct DeclaredFace {
  rule: DeclaredRule,
  family: String,
  sources: Vec<FontFaceSource>,
}

#[derive(Debug, Default)]
pub(crate) struct FontFaces {
  pub(crate) dirty: bool,
  pub(crate) declared: Vec<DeclaredRule>,
  faces: FxHashMap<FontFaceId, DeclaredFace>,
  gone: Vec<FontFaceId>,
}

impl FontFaces {
  pub(crate) fn forget(&mut self, rule: &DeclaredRule) {
    self
      .declared
      .retain(|declared| !Arc::ptr_eq(declared, rule));
    let gone = self
      .faces
      .extract_if(|_, face| Arc::ptr_eq(&face.rule, rule));
    self.gone.extend(gone.map(|(id, _)| id));
  }
}

pub(crate) fn declaration(
  rule: &FontFaceRule,
) -> Option<(FontFaceDescriptor, Vec<FontFaceSource>)> {
  let descriptors = &rule.descriptors;
  let family = descriptors.font_family.as_ref()?;
  let sources = descriptors
    .src
    .as_ref()?
    .0
    .iter()
    .filter_map(|source| match source {
      Source::Url(url) => {
        let url = url.url.as_str();
        (!url.is_empty()).then(|| FontFaceSource::Url(url.to_owned()))
      }
      Source::Local(name) => Some(FontFaceSource::Local(name.name.to_string())),
    })
    .collect::<Vec<_>>();
  if sources.is_empty() {
    return None;
  }
  let face = FontFaceDescriptor {
    family: family.name.to_string(),
    weight: descriptors
      .font_weight
      .as_ref()
      .and_then(FontWeightRange::compute),
    style: descriptors
      .font_style
      .as_ref()
      .and_then(FontStyleRange::compute),
    width: descriptors
      .font_width
      .as_ref()
      .and_then(FontWidthRange::compute),
    unicode_range: descriptors
      .unicode_range
      .as_ref()
      .map(|ranges| ranges.iter().map(|range| range.start..=range.end).collect()),
  };
  Some((face, sources))
}

impl Document {
  pub(crate) fn declare_font_faces(&mut self) {
    for face in std::mem::take(&mut self.style_engine_mut().font_faces.gone) {
      self.font_face_failed(face);
    }
    let declared = self.style_engine_mut().take_declared_font_faces();
    if declared.is_empty() {
      return;
    }
    for (rule, face, sources) in declared {
      let family = face.family.clone();
      let id = self.text_context_mut().declare_font_face(face);
      self.style_engine_mut().font_faces.faces.insert(
        id,
        DeclaredFace {
          rule,
          family,
          sources,
        },
      );
    }
    self.invalidate_layout_all();
  }

  pub fn take_font_face_requests(&mut self) -> Vec<FontFaceRequest> {
    let Some(context) = self.layout_state_mut().text_context.as_deref_mut() else {
      return Vec::new();
    };
    let requests = context.take_font_requests();
    if requests.is_empty() {
      return Vec::new();
    }
    let faces = &self.style_engine().font_faces.faces;
    requests
      .into_iter()
      .filter_map(|request| match request {
        FontRequest::Face(id) => {
          let face = faces.get(&id)?;
          Some(FontFaceRequest {
            id,
            family: face.family.clone(),
            sources: face.sources.clone(),
          })
        }
        FontRequest::Fallback { .. } | FontRequest::Emoji => None,
      })
      .collect()
  }

  pub fn take_fallback_font_requests(&mut self) -> Vec<FallbackFontRequest> {
    self
      .layout_state_mut()
      .text_context
      .as_deref_mut()
      .map(FallbackFontRequest::take)
      .unwrap_or_default()
  }

  pub fn missing_fallback_scripts(&mut self, request: &FallbackFontRequest) -> Vec<String> {
    self.layout_state_mut().own_font_waits(None);
    let waiters = &self.layout_state().font_waiters;
    request
      .scripts
      .iter()
      .filter(|&&script| {
        let waited = if request.is_emoji() {
          FontRequest::Emoji
        } else {
          FontRequest::Fallback {
            script,
            bold: request.bold,
          }
        };
        waiters.get(&waited).is_some_and(|waiting| {
          waiting
            .iter()
            .any(|&paragraph| self.get(paragraph).is_some())
        })
      })
      .map(|script| script.as_str().to_owned())
      .collect()
  }

  pub fn answer_fallback_fonts(
    &mut self,
    request: &FallbackFontRequest,
    fonts: Vec<FontBlob>,
  ) -> usize {
    let registered = request.answer(self.text_context_mut(), fonts);
    if request.is_emoji() {
      self.wake_font_waiters(FontRequest::Emoji);
      return registered;
    }
    for &script in &request.scripts {
      let waited = FontRequest::Fallback {
        script,
        bold: request.bold,
      };
      if registered == 0 {
        let state = self.layout_state_mut();
        state.own_font_waits(None);
        state.font_waiters.remove(&waited);
      } else {
        self.wake_font_waiters(waited);
      }
    }
    registered
  }

  pub fn register_font_face(&mut self, face: FontFaceId, data: FontBlob) -> usize {
    let registered = self.text_context_mut().register_font_face(face, data);
    self.wake_font_waiters(FontRequest::Face(face));
    registered
  }

  pub fn font_face_failed(&mut self, face: FontFaceId) {
    self.text_context_mut().fail_font_face(face);
    self.wake_font_waiters(FontRequest::Face(face));
  }

  fn wake_font_waiters(&mut self, request: FontRequest) {
    let state = self.layout_state_mut();
    state.own_font_waits(None);
    let Some(waiting) = state.font_waiters.remove(&request) else {
      return;
    };
    for others in state.font_waiters.values_mut() {
      others.retain(|paragraph| !waiting.contains(paragraph));
    }
    for paragraph in waiting {
      if self.get(paragraph).is_none() {
        continue;
      }
      self.layout_state_mut().clear_text_artifact(paragraph);
      self.invalidate_layout(paragraph);
    }
  }
}
