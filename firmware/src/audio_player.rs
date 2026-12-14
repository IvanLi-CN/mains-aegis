//! Chunk-at-a-time I2S playback for the panel alert cues.
//!
//! `esp-hal` 1.2 removed the circular (`write_dma_circular`) transfer. What is
//! left is [`I2sTx::write`], which consumes the transmitter and hands it back
//! only once the transfer reports done, and `I2sTxDmaTransfer::is_done` is only
//! true at `TX_IDLE`, that is after the last frame has left the transmitter.
//! The next chunk can therefore only be queued once the current one has played
//! out completely, so every chunk boundary leaves the line idle for as long as
//! the caller needs to refill and restart it.
//!
//! That idle gap is what [`AudioDma::poll`] reports as lateness. It is imposed
//! by the HAL rather than by this module, and it is only audible when a chunk
//! ends in the middle of a cue. The caller measures that after filling the
//! chunk and hands it to [`AudioDma::start`], so a chunk whose cue ran out
//! early only has a silent tail and a late refill after it cuts nothing.

use esp_hal::dma::{DmaError, DmaTxBuf};
use esp_hal::i2s::master::{Error as I2sError, I2sTx, I2sTxDmaTransfer};
use esp_hal::time::{Duration, Instant};
use esp_hal::Blocking;

use mains_aegis_firmware::audio::PLAYBACK_SAMPLE_RATE_HZ;

/// One DMA chunk: enough headroom for a stalled main loop without turning a cue
/// into something the owner waits for.
pub const CHUNK_BYTES: usize = 16 * 4092;

// `TdmConfig` runs 8 kHz stereo with 16-bit slots and the audio manager writes
// every mono sample to both channels: four bytes per frame.
const PLAYBACK_BYTES_PER_SECOND: u32 = PLAYBACK_SAMPLE_RATE_HZ * 4;

/// How long one chunk keeps the I2S line busy.
fn playout(bytes: usize) -> Duration {
    Duration::from_micros((bytes as u64 * 1_000_000) / u64::from(PLAYBACK_BYTES_PER_SECOND))
}

/// A chunk the player finished during one poll.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReapedChunk {
    /// How late the refill followed the chunk's playout deadline.
    ///
    /// The line already went idle when the chunk ended, so this is the stall
    /// the owner would hear if the chunk ended in the middle of a cue.
    pub late: Duration,
    /// Whether the finished chunk ends in the middle of a cue.
    ///
    /// Taken after the fill that staged the chunk: once `fill` drains a cue the
    /// rest of the chunk is silence, so a late refill that follows it cuts
    /// nothing.
    pub ends_mid_cue: bool,
}

/// One poll of the chunked player.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AudioDmaSlot {
    /// Bytes that can be filled now; zero while a chunk is still playing.
    pub free: usize,
    /// The chunk this poll reaped, when one finished.
    pub reaped: Option<ReapedChunk>,
}

/// Chunked I2S playback: fill while idle, `start`, refill once the chunk ends.
pub struct AudioDma {
    tx: Option<I2sTx<'static, Blocking>>,
    buf: Option<DmaTxBuf>,
    transfer: Option<I2sTxDmaTransfer<'static, Blocking, DmaTxBuf>>,
    /// When the in-flight chunk is expected to finish playing.
    playout_deadline: Option<Instant>,
    /// Whether the in-flight chunk ends in the middle of a cue.
    chunk_ends_mid_cue: bool,
}

impl AudioDma {
    pub fn new(tx: I2sTx<'static, Blocking>, buf: DmaTxBuf) -> Self {
        Self {
            tx: Some(tx),
            buf: Some(buf),
            transfer: None,
            playout_deadline: None,
            chunk_ends_mid_cue: false,
        }
    }

    /// Reap a finished chunk and report what the caller just missed.
    fn reclaim(&mut self, now: Instant) -> Result<Option<ReapedChunk>, DmaError> {
        if !self
            .transfer
            .as_ref()
            .is_some_and(|transfer| transfer.is_done())
        {
            return Ok(None);
        }
        let Some(transfer) = self.transfer.take() else {
            return Ok(None);
        };
        let deadline = self.playout_deadline.take();
        let ends_mid_cue = self.chunk_ends_mid_cue;
        let (result, tx, buf) = transfer.wait();
        self.tx = Some(tx);
        self.buf = Some(buf);
        result?;
        Ok(Some(ReapedChunk {
            late: deadline.map_or(Duration::ZERO, |deadline| {
                if now > deadline {
                    now - deadline
                } else {
                    Duration::ZERO
                }
            }),
            ends_mid_cue,
        }))
    }

    /// Reap a finished chunk, then report writable capacity.
    pub fn poll(&mut self, now: Instant) -> Result<AudioDmaSlot, DmaError> {
        let reaped = self.reclaim(now)?;
        let free = if self.transfer.is_some() {
            0
        } else {
            self.buf.as_ref().map_or(0, |buf| buf.len())
        };
        Ok(AudioDmaSlot { free, reaped })
    }

    pub fn push_with(&mut self, f: impl FnOnce(&mut [u8]) -> usize) -> Result<usize, DmaError> {
        // `poll` already reaped the finished chunk this tick, so only a chunk
        // still playing keeps the buffer unavailable.
        if self.transfer.is_some() {
            return Ok(0);
        }
        let Some(buf) = self.buf.take() else {
            return Ok(0);
        };
        let (descriptors, mut memory) = buf.split();
        let written = f(&mut memory[..]);
        match DmaTxBuf::new(descriptors, memory) {
            Ok(buf) => {
                self.buf = Some(buf);
                Ok(written)
            }
            Err(_) => Err(DmaError::OutOfDescriptors),
        }
    }

    /// Start the filled buffer.
    ///
    /// `ends_mid_cue` describes the buffer the caller just filled, so the
    /// underrun accounting can tell a silent tail from a stall that chopped off
    /// audio.
    pub fn start(&mut self, now: Instant, ends_mid_cue: bool) -> Result<(), I2sError> {
        if self.transfer.is_some() {
            return Ok(());
        }
        let Some(tx) = self.tx.take() else {
            // `push_with` reported the loss already; surface it rather than
            // reporting a start that did not happen.
            return Err(I2sError::Unknown);
        };
        let Some(buf) = self.buf.take() else {
            self.tx = Some(tx);
            return Err(I2sError::Unknown);
        };
        let playout = playout(buf.len());
        match tx.write(buf) {
            Ok(transfer) => {
                self.transfer = Some(transfer);
                self.playout_deadline = Some(now + playout);
                self.chunk_ends_mid_cue = ends_mid_cue;
                Ok(())
            }
            Err((err, tx, buf)) => {
                self.tx = Some(tx);
                self.buf = Some(buf);
                Err(err)
            }
        }
    }

    pub fn stop(&mut self) {
        self.playout_deadline = None;
        self.chunk_ends_mid_cue = false;
        if let Some(transfer) = self.transfer.take() {
            let (tx, buf) = transfer.stop();
            self.tx = Some(tx);
            self.buf = Some(buf);
        }
    }
}

impl Drop for AudioDma {
    fn drop(&mut self) {
        self.stop();
    }
}
