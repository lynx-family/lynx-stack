// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Which press makes a node `:active`.
//!
//! The first pointer to go down with its primary button, while no other
//! pointer is down, makes the node it hit active. The press ends at that
//! pointer's release or cancel, or when a scroll consumes its movement.
//! Movement alone never ends it, as in a browser. A second pointer neither
//! starts one nor ends the first one's.
//!
//! The rule needs no tree: the runtime feeds it the target the browser
//! reported. Applying the answer is `Document::set_active_target`.
//!
//! A pointer that goes down again with no release between counts as still
//! down and starts nothing, so a platform that can lose a release cancels the
//! pointer before it reports the new press.

use smallvec::SmallVec;

use super::{PointerId, PointerPhase};
use crate::tree::document::NodeId;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ActiveChange {
  pub target: Option<NodeId>,
}

#[derive(Debug, Default)]
pub struct ActivePress {
  down: SmallVec<[PointerId; 2]>,
  active: Option<PointerId>,
}

impl ActivePress {
  pub fn on_pointer(
    &mut self,
    hit: Option<NodeId>,
    pointer: PointerId,
    phase: PointerPhase,
    button: i16,
  ) -> Option<ActiveChange> {
    match phase {
      PointerPhase::Down => {
        let first = self.down.is_empty();
        if !self.down.contains(&pointer) {
          self.down.push(pointer);
        }
        let node = hit.filter(|_| first && button == 0)?;
        self.active = Some(pointer);
        Some(ActiveChange { target: Some(node) })
      }
      PointerPhase::Move => None,
      PointerPhase::Up | PointerPhase::Cancel => {
        self.down.retain(|down| *down != pointer);
        self.end(pointer)
      }
    }
  }

  pub fn end(&mut self, pointer: PointerId) -> Option<ActiveChange> {
    self.active.take_if(|active| *active == pointer)?;
    Some(ActiveChange { target: None })
  }
}
