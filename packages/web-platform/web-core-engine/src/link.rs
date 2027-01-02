// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The link: the only paths an embedder names.
//!
//! Every other module of the document engine is private and the crate root
//! re-exports nothing, so an item of it is named from outside through here or
//! not at all. [`crate::lynx`] names it through here too. An item is
//! re-exported because the runtime or `lynx` names it; a type they only hold a
//! value of is not here. The `layout-test-utils` feature adds what the
//! benchmarks name. The crate denies `unreachable_pub`, so a `pub` item that
//! nothing here reaches fails the build. `Document::matched_styles`,
//! `Document::sheet_rule` and `Document::box_model`, with the types they answer,
//! are here for what the runtime answers an inspector.

pub use crate::layout_engine::text::measured::{
  FontDescription, FontMetrics, FontSlant, TextMeasurer,
};
pub use euclid::default::{Point2D, Rect, Size2D, Vector2D};
pub use stylo;
pub use stylo_dom::ElementState;
pub use stylo_traits::ToCss;

pub use crate::layout::TextLineReport;
pub use crate::layout::box_model::{BoxModel, BoxModelError};
pub use crate::render::image::{ImageEvent, ImageStatus};
pub use crate::render::picture::{PictureId, PictureKey};
pub use crate::style::animation_events::AnimationEvent;
pub use crate::style::composite_animations::{
  CompositeAnimations, CompositeEffect, CompositeProperty, CompositeTimeline, CompositeTrack,
};
pub use crate::style::computed::text_reader::{
  ComputedTextReader, LonghandEquals, ReadStyle, ResolvedLonghands,
};
pub use crate::style::device::Viewport;
#[cfg(feature = "layout-test-utils")]
pub use crate::style::device::{Device, standards_device};
pub(crate) use crate::style::engine::parse_font_family;
pub use crate::style::engine::{
  CssDeclaration, CssKeyframe, CssRule, MountedSheet, ShadowSheet, StylesheetOrigin,
  UserAgentStylesheet,
};
pub use crate::style::font_face::{DeclaredFontFace, FontFaceChanges, FontFaceId, FontFaceSource};
pub use crate::style::matched::{
  MatchedDeclaration, MatchedRule, MatchedSelector, MatchedStyles, SheetRule,
};
pub use crate::style::report::StyleChange;
pub use crate::style::script_animation::{
  EffectTiming, FillMode, PlaybackDirection, ScriptKeyframe,
};
pub use crate::tree::custom::{CustomElement, MethodCall, MethodError, MethodOutcome, UsedDisplay};
pub use crate::tree::document::{Document, NodeId};
pub use crate::tree::node::Node;
pub use crate::tree::shadow::PLACEHOLDER_PSEUDO_ID;
pub use crate::tree::top_layer::TopLayerEntry;
pub use crate::visual::resize::{ResizeEventHandler, ResizeObserverEntry, ResizeObserverId};
pub use crate::visual::{CONTENT_VISIBILITY_AUTO_STATE_CHANGE, ContentVisibilityChange};

pub mod clock {
  pub use crate::clock::{ClockInstant, sync_clock};
}

pub mod editing {
  pub use crate::editing::{Command, Direction, DocumentSelection};
}

pub mod event {
  pub use crate::event::{
    ElementEvent, EventDetail, EventPhase, EventSteps, EventWalk, HostStep, ListenerKinds,
    QueuedEventSink, TouchPoint,
  };
}

pub mod input {
  pub use crate::input::{ActivePress, Modifiers, PointerId, PointerKind, PointerPhase};
}

pub mod layout {
  #[cfg(feature = "layout-test-utils")]
  pub use crate::layout_engine::compute::NaturalSize;
  pub use crate::layout_engine::text::paragraph::Direction;

  pub use crate::layout::{
    FixedContainingBlock, LaidOutItem, LaidOutRun, LaidOutText, Layout, RunRole,
  };
  pub use crate::visual::sticky::sticky_box::StickyBox;
}

pub mod scroll {
  pub use crate::scroll::{
    AutoScrollState, CaptureAxes, ScrollAction, ScrollArea, ScrollAxes, ScrollBehavior, ScrollBox,
    ScrollCapture, ScrollCommand, ScrollContainer, ScrollData, ScrollIntoViewContainer,
    ScrollIntoViewOptions, ScrollLogicalPosition, ScrollReport, ScrollReports, ScrollRun,
    ScrollState, SnapAxis, SnapPoint, SnapTable,
  };
}

pub mod html {
  pub mod dialog {
    pub use crate::html::dialog::{DIALOG_TAG, UA_RULES, close, show_modal};
  }

  pub mod popover {
    pub use crate::html::popover::UA_RULES;
  }
}

pub mod observe {
  pub use crate::observe::{CreatedNode, Operation, Operations};
}
