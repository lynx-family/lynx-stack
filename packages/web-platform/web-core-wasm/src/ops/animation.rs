// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The op of the animations the browser runs: opcode 34, a node's whole set
//! of effects in cascade order, and an empty one where the export ended
//! (`docs/ui-ops.md`, "Animations"; `ts/animation-op.ts` reads it).
//!
//! The record has the sequence web-animations-1 has: effects, each with a
//! timeline, a timing and tracks of keyframes. Every number that is a time, a
//! count or a proportion is an `f64` in two words, low word first, because a
//! start time in milliseconds of a clock does not fit an `f32`; every keyword
//! is a string in the spelling Web Animations takes, so neither side has a
//! table of them. A negative duration stands for `auto`.
//!
//! Which effects are sent is the engine's choice (`engine/animation.rs`), not the format's.

#[cfg(test)]
use std::fmt;

use super::NodeId;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Timeline<'a> {
  Running {
    start_time: f64,
  },
  Held {
    local_time: f64,
  },
  Scroll {
    source: NodeId,
    axis: &'a str,
    range: [&'a str; 2],
  },
  View {
    subject: NodeId,
    axis: &'a str,
    inset: [f64; 2],
    range: [&'a str; 2],
  },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Timing<'a> {
  pub(crate) duration: Option<f64>,
  pub(crate) delay: f64,
  pub(crate) iterations: f64,
  pub(crate) direction: &'a str,
  pub(crate) fill: &'a str,
  pub(crate) easing: &'a str,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Keyframe<'a> {
  pub(crate) offset: f64,
  pub(crate) easing: &'a str,
  pub(crate) value: &'a str,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Track<'a> {
  pub(crate) property: &'a str,
  pub(crate) keyframes: Vec<Keyframe<'a>>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Effect<'a> {
  pub(crate) timeline: Timeline<'a>,
  pub(crate) timing: Timing<'a>,
  pub(crate) tracks: Vec<Track<'a>>,
}

const RUNNING: u32 = 0;
const HELD: u32 = 1;
const SCROLL: u32 = 2;
const VIEW: u32 = 3;
const AUTO: f64 = -1.0;

struct Encoder<I> {
  words: Vec<u32>,
  intern: I,
}

impl<I: FnMut(&str) -> u32> Encoder<I> {
  fn str(&mut self, text: &str) {
    let number = (self.intern)(text);
    self.words.push(number);
  }

  #[expect(
    clippy::cast_possible_truncation,
    reason = "the two halves of the 64 bits"
  )]
  fn f64(&mut self, value: f64) {
    let bits = value.to_bits();
    self.words.extend([bits as u32, (bits >> 32) as u32]);
  }

  fn range(&mut self, [start, end]: [&str; 2]) {
    self.str(start);
    self.str(end);
  }

  fn count(&mut self, len: usize) {
    self.words.push(super::writer::word_count(len));
  }

  fn timeline(&mut self, timeline: &Timeline<'_>) {
    match *timeline {
      Timeline::Running { start_time } => {
        self.words.push(RUNNING);
        self.f64(start_time);
      }
      Timeline::Held { local_time } => {
        self.words.push(HELD);
        self.f64(local_time);
      }
      Timeline::Scroll {
        source,
        axis,
        range,
      } => {
        self.words.extend([SCROLL, source]);
        self.str(axis);
        self.range(range);
      }
      Timeline::View {
        subject,
        axis,
        inset,
        range,
      } => {
        self.words.extend([VIEW, subject]);
        self.str(axis);
        self.f64(inset[0]);
        self.f64(inset[1]);
        self.range(range);
      }
    }
  }

  fn effect(&mut self, effect: &Effect<'_>) {
    self.timeline(&effect.timeline);
    let timing = &effect.timing;
    self.f64(timing.duration.unwrap_or(AUTO));
    self.f64(timing.delay);
    self.f64(timing.iterations);
    self.str(timing.direction);
    self.str(timing.fill);
    self.str(timing.easing);
    self.count(effect.tracks.len());
    for track in &effect.tracks {
      self.str(track.property);
      self.count(track.keyframes.len());
      for keyframe in &track.keyframes {
        self.f64(keyframe.offset);
        self.str(keyframe.easing);
        self.str(keyframe.value);
      }
    }
  }
}

pub(super) fn encode(
  node: NodeId,
  effects: &[Effect<'_>],
  intern: impl FnMut(&str) -> u32,
) -> Vec<u32> {
  let mut encoder = Encoder {
    words: vec![node],
    intern,
  };
  encoder.count(effects.len());
  for effect in effects {
    encoder.effect(effect);
  }
  encoder.words
}

#[cfg(test)]
struct Decoder<W, S> {
  at: usize,
  word: W,
  str: S,
}

#[cfg(test)]
impl<'r, E, W, S> Decoder<W, S>
where
  W: Fn(usize) -> Result<u32, E>,
  S: Fn(usize) -> Result<&'r str, E>,
{
  fn word(&mut self) -> Result<u32, E> {
    self.at += 1;
    (self.word)(self.at - 1)
  }

  fn str(&mut self) -> Result<&'r str, E> {
    self.at += 1;
    (self.str)(self.at - 1)
  }

  fn f64(&mut self) -> Result<f64, E> {
    let low = u64::from(self.word()?);
    Ok(f64::from_bits(low | u64::from(self.word()?) << 32))
  }

  fn timeline(&mut self) -> Result<Option<Timeline<'r>>, E> {
    Ok(Some(match self.word()? {
      RUNNING => Timeline::Running {
        start_time: self.f64()?,
      },
      HELD => Timeline::Held {
        local_time: self.f64()?,
      },
      SCROLL => Timeline::Scroll {
        source: self.word()?,
        axis: self.str()?,
        range: [self.str()?, self.str()?],
      },
      VIEW => Timeline::View {
        subject: self.word()?,
        axis: self.str()?,
        inset: [self.f64()?, self.f64()?],
        range: [self.str()?, self.str()?],
      },
      _ => return Ok(None),
    }))
  }

  fn track(&mut self) -> Result<Track<'r>, E> {
    let property = self.str()?;
    let count = self.word()?;
    let mut keyframes = Vec::new();
    for _ in 0..count {
      keyframes.push(Keyframe {
        offset: self.f64()?,
        easing: self.str()?,
        value: self.str()?,
      });
    }
    Ok(Track {
      property,
      keyframes,
    })
  }

  fn effect(&mut self) -> Result<Option<Effect<'r>>, E> {
    let Some(timeline) = self.timeline()? else {
      return Ok(None);
    };
    let timing = Timing {
      duration: Some(self.f64()?).filter(|duration| *duration >= 0.0),
      delay: self.f64()?,
      iterations: self.f64()?,
      direction: self.str()?,
      fill: self.str()?,
      easing: self.str()?,
    };
    let count = self.word()?;
    let mut tracks = Vec::new();
    for _ in 0..count {
      tracks.push(self.track()?);
    }
    Ok(Some(Effect {
      timeline,
      timing,
      tracks,
    }))
  }
}

#[cfg(test)]
pub(super) fn decode<'r, E>(
  word: impl Fn(usize) -> Result<u32, E>,
  str: impl Fn(usize) -> Result<&'r str, E>,
) -> Result<Option<(NodeId, Vec<Effect<'r>>)>, E> {
  let mut decoder = Decoder { at: 0, word, str };
  let node = decoder.word()?;
  let count = decoder.word()?;
  let mut effects = Vec::new();
  for _ in 0..count {
    let Some(effect) = decoder.effect()? else {
      return Ok(None);
    };
    effects.push(effect);
  }
  Ok(Some((node, effects)))
}

#[cfg(test)]
impl fmt::Display for Timeline<'_> {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    match *self {
      Self::Running { start_time } => write!(f, "running from={start_time}"),
      Self::Held { local_time } => write!(f, "held at={local_time}"),
      Self::Scroll {
        source,
        axis,
        range: [start, end],
      } => write!(f, "scroll {source} {axis} {start:?}..{end:?}"),
      Self::View {
        subject,
        axis,
        inset: [before, after],
        range: [start, end],
      } => write!(
        f,
        "view {subject} {axis} inset={before},{after} {start:?}..{end:?}"
      ),
    }
  }
}

#[cfg(test)]
impl fmt::Display for Effect<'_> {
  fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    let timing = &self.timing;
    write!(f, "{} duration=", self.timeline)?;
    match timing.duration {
      Some(duration) => write!(f, "{duration}")?,
      None => f.write_str("auto")?,
    }
    write!(
      f,
      " delay={} iterations={} {} {} {:?}",
      timing.delay, timing.iterations, timing.direction, timing.fill, timing.easing
    )?;
    for track in &self.tracks {
      write!(f, " {}", track.property)?;
      for keyframe in &track.keyframes {
        write!(
          f,
          " [{} {:?} {:?}]",
          keyframe.offset, keyframe.easing, keyframe.value
        )?;
      }
    }
    Ok(())
  }
}
