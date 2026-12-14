//! Runtime audio underrun accounting for the chunked I2S player.
//!
//! `I2sTx` plays one DMA buffer at a time: the chunk runs to its end, the main
//! loop reaps the finished transfer, refills the buffer and starts the next
//! chunk. There is no ring buffer anymore, so `DmaError::Overflow` cannot
//! happen and a late main loop simply leaves the I2S line idle. That stall is
//! still measurable: the chunk's playout deadline follows from the sample rate,
//! so the lateness of the poll that reaps the finished chunk is exactly how
//! long the line stayed silent.

// The module is included verbatim by `host-tests/runtime-audio-recovery`,
// which has no esp-hal target to link against.
#[cfg(not(any(test, codex_host_test)))]
use esp_hal::time::Duration;
#[cfg(any(test, codex_host_test))]
use std::time::Duration;

/// Lateness that is still ordinary scheduling noise.
///
/// The DMA reports completion once the last byte reaches the I2S FIFO, which
/// happens slightly before the audio actually ends, so a healthy refill
/// reports zero lateness. Anything past this limit means the main loop stalled
/// while the line was already idle.
pub(crate) const AUDIO_UNDERRUN_LIMIT: Duration = Duration::from_millis(120);

/// Consecutive stalled chunks tolerated before runtime audio stops.
pub(crate) const AUDIO_UNDERRUN_MAX_CONSECUTIVE: u8 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AudioUnderrunAction {
    /// The chunk restarted in time; `recovered_from` is the burst that just ended.
    Healthy { recovered_from: u8 },
    /// A stall was recorded while the burst is still below the cap.
    Stalled { consecutive: u8 },
    /// The burst reached the cap: stop the player instead of glitching forever.
    GiveUp { consecutive: u8 },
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
            AudioUnderrunAction::GiveUp {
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
