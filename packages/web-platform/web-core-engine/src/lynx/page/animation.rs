// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

//! The arguments of the `animateElement` host member, read once for the
//! runtime that hosts the built-ins.
//!
//! `web-core-wasm-builtins/src/element-papi.ts` converts the timing dictionary and
//! each keyframe object as `WebIDL` would, and the call crosses as primitives: the
//! six timing members, then per keyframe its offset (a number, or null), its
//! easing (a string, or null), the count of its property pairs, and the pairs
//! as strings. What becomes of the call is the runtime's: it checks the call
//! against the document engine's rules and sends it to the thread that holds
//! the drawn elements.
//!
//! Two outcomes are not successes. A malformed call from the realm's own
//! module is an engine error (the outer `Err`). A value the standard throws
//! a `TypeError` for is answered with its message (the inner `Err`), which
//! the realm throws.

use crate::link::{EffectTiming, FillMode, PlaybackDirection, ScriptKeyframe};

use crate::lynx::page::value::HostArgument;

#[derive(Clone, Debug, PartialEq)]
pub struct AnimateCall<'a> {
  pub timing: EffectTiming<'a>,
  pub keyframes: Vec<ScriptKeyframe<'a>>,
}

pub fn parse_animate_call<'a>(
  function: &str,
  arguments: &'a [HostArgument<'a>],
) -> Result<Result<AnimateCall<'a>, String>, String> {
  let number = |index: usize| match arguments.get(index) {
    Some(HostArgument::Number(value)) => Ok(*value),
    _ => Err(format!("{function} expects a number for argument {index}")),
  };
  let string = |index: usize| match arguments.get(index) {
    Some(HostArgument::String(value)) => Ok(*value),
    None | Some(HostArgument::Undefined | HostArgument::Null) => Ok(""),
    _ => Err(format!("{function} expects a string for argument {index}")),
  };
  let duration = number(1)?;
  let delay = number(2)?;
  let iterations = number(3)?;
  let direction = string(4)?;
  let fill = string(5)?;
  let easing = string(6)?;
  let keyframes = parse_keyframes(function, arguments.get(7..).unwrap_or_default())?;
  let Some(direction) = PlaybackDirection::from_idl(direction) else {
    return Ok(Err(format!(
      "'{direction}' is not a valid PlaybackDirection"
    )));
  };
  let Some(fill) = FillMode::from_idl(fill) else {
    return Ok(Err(format!("'{fill}' is not a valid FillMode")));
  };
  Ok(Ok(AnimateCall {
    timing: EffectTiming {
      delay,
      fill,
      iterations,
      duration,
      direction,
      easing,
    },
    keyframes,
  }))
}

fn parse_keyframes<'a>(
  function: &str,
  mut rest: &'a [HostArgument<'a>],
) -> Result<Vec<ScriptKeyframe<'a>>, String> {
  let malformed = || format!("{function} expects offset, easing, count and pairs per keyframe");
  let mut keyframes = Vec::new();
  while let [offset, easing, HostArgument::Number(count), tail @ ..] = rest {
    let offset = match *offset {
      HostArgument::Null => None,
      HostArgument::Number(offset) => Some(offset),
      _ => return Err(malformed()),
    };
    let easing = match *easing {
      HostArgument::Null => None,
      HostArgument::String(easing) => Some(easing),
      _ => return Err(malformed()),
    };
    let pairs = if count.fract() == 0.0 && *count >= 0.0 {
      #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a non-negative integer; the split below bounds it"
      )]
      let pairs = *count as usize;
      pairs
    } else {
      return Err(malformed());
    };
    let Some((pairs, after)) = pairs
      .checked_mul(2)
      .and_then(|length| tail.split_at_checked(length))
    else {
      return Err(malformed());
    };
    let properties = pairs
      .as_chunks::<2>()
      .0
      .iter()
      .map(|pair| match pair {
        [HostArgument::String(name), HostArgument::String(value)] => Ok((*name, *value)),
        _ => Err(malformed()),
      })
      .collect::<Result<_, _>>()?;
    keyframes.push(ScriptKeyframe {
      offset,
      easing,
      properties,
    });
    rest = after;
  }
  if rest.is_empty() {
    Ok(keyframes)
  } else {
    Err(malformed())
  }
}

#[cfg(test)]
mod tests {
  use super::parse_animate_call;
  use crate::lynx::page::value::HostArgument::{Null, Number, String as Text};

  const TIMING: [crate::lynx::page::value::HostArgument<'static>; 7] = [
    Number(1.0),
    Number(500.0),
    Number(0.0),
    Number(1.0),
    Text("alternate"),
    Text("both"),
    Text("linear"),
  ];

  #[test]
  fn keyframes_are_read_by_their_counts() {
    let mut arguments = TIMING.to_vec();
    arguments.extend([Null, Null, Number(0.0)]);
    arguments.extend([Number(1.0), Text("ease"), Number(1.0)]);
    arguments.extend([Text("opacity"), Text("0")]);
    let call = parse_animate_call("animate", &arguments)
      .expect("well formed")
      .expect("accepted");
    assert_eq!(call.keyframes.len(), 2);
    assert_eq!(call.keyframes[0].offset, None);
    assert_eq!(call.keyframes[1].easing, Some("ease"));
    assert_eq!(call.keyframes[1].properties, [("opacity", "0")]);

    arguments.pop();
    assert!(parse_animate_call("animate", &arguments).is_err());
  }

  #[test]
  fn an_unknown_direction_is_a_refusal_and_not_an_engine_error() {
    let mut arguments = TIMING.to_vec();
    arguments[4] = Text("sideways");
    assert_eq!(
      parse_animate_call("animate", &arguments),
      Ok(Err(
        "'sideways' is not a valid PlaybackDirection".to_owned()
      ))
    );
  }
}
