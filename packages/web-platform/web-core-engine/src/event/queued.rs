// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The events this crate's own elements queue for the embedder to fire.

use std::rc::Rc;

use crate::tree::document::{Document, NodeId};

pub trait QueuedEventSink {
  fn queue(&self, target: NodeId, name: &'static str);
}

impl Document {
  pub fn set_queued_event_sink(&mut self, sink: Rc<dyn QueuedEventSink>) {
    self.queued_events = Some(sink);
  }

  pub(crate) fn queue_element_event(&self, target: NodeId, name: &'static str) {
    if let Some(sink) = &self.queued_events {
      sink.queue(target, name);
    }
  }
}
