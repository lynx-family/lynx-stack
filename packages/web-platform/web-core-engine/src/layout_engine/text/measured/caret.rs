// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! Caret positions in a laid-out paragraph: which one a point means, where one
//! is drawn, and the one to its left or right.
//!
//! A caret is a byte offset at a grapheme boundary and the side it is attached
//! to. One offset has two places where the direction changes and where a line
//! wraps softly: [`Affinity::Upstream`] is the one beside the character
//! before the offset, [`Affinity::Downstream`] the one beside the character
//! after it.
//!
//! Moving goes by what is on the screen, so in right-to-left text a step to
//! the right goes to a smaller offset. At a soft wrap the end of one line and
//! the start of the next are the same offset, and a step between them changes
//! only the affinity.
//!
//! The unit of all of this is the [`Cluster`]: a grapheme, a tab, an atomic
//! box or a forced break. Inline box edges have a width and no caret position
//! of their own. A point beside a forced break means the place before it; the
//! place after it is on the next line.

use core::ops::Range;

use super::breaker::BreakReason;
use super::content::small;
use super::line::{ItemKind, MeasuredItem};
use super::query::LaidOut;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(in crate::layout_engine::text) enum Affinity {
  #[default]
  Downstream,
  Upstream,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(in crate::layout_engine::text) struct Caret {
  pub(in crate::layout_engine::text) byte: u32,
  pub(in crate::layout_engine::text) affinity: Affinity,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(in crate::layout_engine::text) struct CaretPlace {
  pub(in crate::layout_engine::text) line: usize,
  pub(in crate::layout_engine::text) x: f32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Cluster {
  line: usize,
  item: usize,
  bytes: Range<u32>,
  rtl: bool,
}

impl Cluster {
  const fn left(&self) -> u32 {
    if self.rtl {
      self.bytes.end
    } else {
      self.bytes.start
    }
  }

  const fn right(&self) -> u32 {
    if self.rtl {
      self.bytes.start
    } else {
      self.bytes.end
    }
  }
}

fn attached_after_moving(rtl: bool, right: bool) -> Affinity {
  if rtl == right {
    Affinity::Downstream
  } else {
    Affinity::Upstream
  }
}

impl LaidOut<'_> {
  pub(in crate::layout_engine::text) fn caret(&self, byte: u32, affinity: Affinity) -> Caret {
    match self.cluster_at(byte) {
      Some(cluster) => Caret {
        byte: cluster.bytes.start,
        affinity: if cluster.bytes.start == 0 {
          Affinity::Downstream
        } else {
          affinity
        },
      },
      None => Caret {
        byte: small(self.paragraph.text().len()),
        affinity: Affinity::Upstream,
      },
    }
  }

  pub(in crate::layout_engine::text) fn caret_from_point(&self, x: f32, y: f32) -> Caret {
    let end = Caret {
      byte: small(self.paragraph.text().len()),
      affinity: Affinity::Downstream,
    };
    let Some(line) = self.line_at(y) else {
      return end;
    };
    let items = self.lines.items(line);
    let mut hit = None;
    for item in items
      .iter()
      .filter(|item| !matches!(item.kind, ItemKind::Edge { .. }))
    {
      hit = Some(item);
      if x <= item.x + item.advance {
        break;
      }
    }
    let Some(item) = hit else {
      return end;
    };
    if matches!(item.kind, ItemKind::LineEnd { .. }) {
      return self.caret(item.bytes.start, Affinity::Downstream);
    }
    let rtl = item.is_rtl();
    let distance = if rtl {
      item.x + item.advance - x
    } else {
      x - item.x
    };
    let bytes = self.grapheme_at(line, item, distance);
    let middle = f32::midpoint(
      self.x_at(line, item, bytes.start),
      self.x_at(line, item, bytes.end),
    );
    if (x <= middle) == rtl {
      self.caret(bytes.end, Affinity::Upstream)
    } else {
      self.caret(bytes.start, Affinity::Downstream)
    }
  }

  pub(in crate::layout_engine::text) fn caret_place(&self, caret: Caret) -> Option<CaretPlace> {
    let last = self.lines.lines.len().checked_sub(1)?;
    let place = |cluster: &Cluster, byte: u32| {
      let item = &self.lines.items(cluster.line)[cluster.item];
      CaretPlace {
        line: cluster.line,
        x: self.x_at(cluster.line, item, byte),
      }
    };
    let last_line = CaretPlace {
      line: last,
      x: self.lines.lines[last].offset,
    };
    Some(match self.around(caret) {
      (Some(left), Some(right)) => {
        let stays_left = if self.is_last_on_line(&left) {
          self.wraps_after(&left) && left.rtl == (caret.affinity == Affinity::Downstream)
        } else {
          true
        };
        if stays_left {
          place(&left, left.right())
        } else {
          place(&right, right.left())
        }
      }
      (Some(left), None) if self.is_line_end(&left) => last_line,
      (Some(left), None) => place(&left, left.right()),
      (None, Some(right)) => place(&right, right.left()),
      (None, None) => last_line,
    })
  }

  pub(in crate::layout_engine::text) fn caret_to_the_right(&self, caret: Caret) -> Caret {
    let (left, right) = self.around(caret);
    let Some(right) = right else {
      return caret;
    };
    if let Some(left) = left
      && self.wraps_after(&left)
      && left.rtl == (caret.affinity == Affinity::Downstream)
    {
      let affinity = if left.rtl {
        Affinity::Upstream
      } else {
        Affinity::Downstream
      };
      return self.caret(right.left(), affinity);
    }
    self.caret(right.right(), attached_after_moving(right.rtl, true))
  }

  pub(in crate::layout_engine::text) fn caret_to_the_left(&self, caret: Caret) -> Caret {
    let (left, right) = self.around(caret);
    let Some(left) = left else {
      return caret;
    };
    if let Some(right) = right
      && self.wraps_after(&left)
      && left.rtl == (caret.affinity == Affinity::Upstream)
    {
      return if left.rtl {
        let byte = if right.rtl {
          left.bytes.start
        } else {
          left.bytes.end
        };
        self.caret(byte, Affinity::Downstream)
      } else {
        self.caret(right.left(), Affinity::Upstream)
      };
    }
    self.caret(left.left(), attached_after_moving(left.rtl, false))
  }

  fn around(&self, caret: Caret) -> (Option<Cluster>, Option<Cluster>) {
    let before = caret
      .byte
      .checked_sub(1)
      .and_then(|byte| self.cluster_at(byte));
    let after = self.cluster_at(caret.byte);
    let (cluster, is_before, other) = match (caret.affinity, before, after) {
      (Affinity::Upstream, Some(before), _) => (before, true, true),
      (Affinity::Downstream, _, Some(after)) => (after, false, true),
      (Affinity::Upstream, None, Some(after)) => (after, true, false),
      (Affinity::Downstream, Some(before), None) => (before, true, false),
      (_, None, None) => return (None, None),
    };
    if is_before == cluster.rtl {
      let left = other.then(|| self.left_neighbour(&cluster)).flatten();
      (left, Some(cluster))
    } else {
      let right = other.then(|| self.right_neighbour(&cluster)).flatten();
      (Some(cluster), right)
    }
  }

  fn cluster_at(&self, byte: u32) -> Option<Cluster> {
    if byte as usize >= self.paragraph.text().len() {
      return None;
    }
    let lines = &self.lines.lines;
    let line = lines.partition_point(|line| line.end.byte <= byte);
    if line == lines.len() {
      return None;
    }
    let item = self
      .lines
      .items(line)
      .iter()
      .position(|item| item.bytes.contains(&byte))?;
    Some(self.cluster_in(line, item, byte))
  }

  fn cluster_in(&self, line: usize, index: usize, byte: u32) -> Cluster {
    let item = &self.lines.items(line)[index];
    let analysis = &self.paragraph.analysis;
    Cluster {
      line,
      item: index,
      bytes: analysis.grapheme_start(byte).max(item.bytes.start)
        ..analysis.grapheme_end(byte).min(item.bytes.end),
      rtl: item.is_rtl(),
    }
  }

  fn outermost(&self, line: usize, index: usize, rightmost: bool) -> Option<Cluster> {
    let item: &MeasuredItem = &self.lines.items(line)[index];
    if matches!(item.kind, ItemKind::Edge { .. }) {
      return None;
    }
    let byte = if rightmost == item.is_rtl() {
      item.bytes.start
    } else {
      item.bytes.end - 1
    };
    Some(self.cluster_in(line, index, byte))
  }

  fn beside_in_item(&self, cluster: &Cluster, right: bool) -> Option<Cluster> {
    let bytes = &self.lines.items(cluster.line)[cluster.item].bytes;
    let byte = if right == cluster.rtl {
      (cluster.bytes.start > bytes.start).then(|| cluster.bytes.start - 1)
    } else {
      (cluster.bytes.end < bytes.end).then_some(cluster.bytes.end)
    }?;
    Some(self.cluster_in(cluster.line, cluster.item, byte))
  }

  fn right_neighbour(&self, cluster: &Cluster) -> Option<Cluster> {
    self.beside_in_item(cluster, true).or_else(|| {
      let mut first = cluster.item + 1;
      (cluster.line..self.lines.lines.len()).find_map(|line| {
        let from = core::mem::take(&mut first);
        (from..self.lines.items(line).len()).find_map(|item| self.outermost(line, item, false))
      })
    })
  }

  fn left_neighbour(&self, cluster: &Cluster) -> Option<Cluster> {
    self.beside_in_item(cluster, false).or_else(|| {
      let mut end = Some(cluster.item);
      (0..=cluster.line).rev().find_map(|line| {
        let to = end.take().unwrap_or(self.lines.items(line).len());
        (0..to)
          .rev()
          .find_map(|item| self.outermost(line, item, true))
      })
    })
  }

  fn is_last_on_line(&self, cluster: &Cluster) -> bool {
    self
      .right_neighbour(cluster)
      .is_none_or(|next| next.line != cluster.line)
  }

  fn wraps_after(&self, cluster: &Cluster) -> bool {
    self.lines.lines[cluster.line].reason == BreakReason::Soft && self.is_last_on_line(cluster)
  }

  fn is_line_end(&self, cluster: &Cluster) -> bool {
    matches!(
      self.lines.items(cluster.line)[cluster.item].kind,
      ItemKind::LineEnd { .. }
    )
  }
}
