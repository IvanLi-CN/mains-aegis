//! Runtime audio underrun accounting for the chunked I2S player.
//!
//! `I2sTx` plays one DMA buffer at a time: the chunk runs to its end, the main
//! loop reaps the finished transfer, refills the buffer and starts the next
//! chunk. There is no ring buffer anymore, so `DmaError::Overflow` cannot
//! happen and a late main loop simply leaves the I2S line idle. That stall is
//! still measurable: the chunk's playout deadline follows from the sample rate,
//! so the lateness of the poll that reaps the finished chunk says how far the
//! refill fell behind that deadline.
//!
//! The transfer reports done at `TX_IDLE`, after the last frame left the
//! transmitter, so every chunk boundary already costs the time the caller needs
//! to refill and restart: the limit below is a stall budget, not a jitter margin.
//! Going past it is not a reason to tear the player down, because the next chunk
//! starts on its own. A chunk that keeps getting cut does mean the cue is
//! unusable, so the cap drops the cue rather than the line.

// The module is included verbatim by `host-tests/runtime-audio-recovery`,
// which has no esp-hal target to link against.
#[cfg(not(any(test, codex_host_test)))]
use esp_hal::time::Duration;
#[cfg(any(test, codex_host_test))]
use std::time::Duration;

/// Lateness that is still an ordinary refill.
///
/// The transfer reports completion at `TX_IDLE`, after the chunk played out and
/// the line already went silent, so a healthy refill reports the main loop's
/// iteration time rather than zero. Anything past this limit means the loop
/// stalled while the line was idle. Opening a panel overlay can hold the loop
/// close to a second while the redraw completes, so one late chunk is ordinary
/// rather than a fault.
pub(crate) const AUDIO_UNDERRUN_LIMIT: Duration = Duration::from_millis(120);

/// Consecutive stalled chunks that drop the cue: the third one does.
///
/// The player restarts at the next chunk on its own, so this never disables the
/// line; it stops re-cutting a cue the main loop keeps making late.
pub(crate) const AUDIO_UNDERRUN_MAX_CONSECUTIVE: u8 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AudioUnderrunAction {
    /// The chunk restarted in time; `recovered_from` is the burst that just ended.
    Healthy { recovered_from: u8 },
    /// A stall was recorded while the burst is still below the cap.
    Stalled { consecutive: u8 },
    /// The burst reached the cap: drop the cue that keeps getting cut.
    DropCue { consecutive: u8 },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct AudioUnderrunMonitor {
    consecutive: u8,
}

impl AudioUnderrunMonitor {
    pub(crate) const fn new() -> Self {
        Self { consecutive: 0 }
    }

    /// Fold the lateness of a reaped chunk into the burst state.
    pub(crate) fn observe(&mut self, late: Duration) -> AudioUnderrunAction {
        if late < AUDIO_UNDERRUN_LIMIT {
            let recovered_from = self.consecutive;
            self.consecutive = 0;
            return AudioUnderrunAction::Healthy { recovered_from };
        }

        self.consecutive = self.consecutive.saturating_add(1);
        if self.consecutive >= AUDIO_UNDERRUN_MAX_CONSECUTIVE {
            AudioUnderrunAction::DropCue {
                consecutive: self.consecutive,
            }
        } else {
            AudioUnderrunAction::Stalled {
                consecutive: self.consecutive,
            }
        }
    }

    pub(crate) fn clear(&mut self) {
        self.consecutive = 0;
    }
}
