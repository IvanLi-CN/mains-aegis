#![allow(dead_code)]

#[path = "../../../firmware/src/runtime_audio_recovery.rs"]
mod runtime_audio_recovery;

#[cfg(test)]
mod tests {
    use super::runtime_audio_recovery::{
        AudioUnderrunAction, AudioUnderrunMonitor, AUDIO_UNDERRUN_LIMIT,
        AUDIO_UNDERRUN_MAX_CONSECUTIVE,
    };
    use std::time::Duration;

    #[test]
    fn in_time_refill_reports_no_burst() {
        let mut monitor = AudioUnderrunMonitor::new();
        assert_eq!(
            monitor.observe(Duration::ZERO),
            AudioUnderrunAction::Healthy { recovered_from: 0 }
        );
    }

    #[test]
    fn lateness_below_the_limit_stays_healthy() {
        let mut monitor = AudioUnderrunMonitor::new();
        assert_eq!(
            monitor.observe(AUDIO_UNDERRUN_LIMIT - Duration::from_micros(1)),
            AudioUnderrunAction::Healthy { recovered_from: 0 }
        );
    }

    #[test]
    fn lateness_at_the_limit_counts_as_a_stall() {
        let mut monitor = AudioUnderrunMonitor::new();
        assert_eq!(
            monitor.observe(AUDIO_UNDERRUN_LIMIT),
            AudioUnderrunAction::Stalled { consecutive: 1 }
        );
    }

    #[test]
    fn late_chunks_escalate_to_the_cap() {
        let mut monitor = AudioUnderrunMonitor::new();
        let late = AUDIO_UNDERRUN_LIMIT;
        assert_eq!(
            monitor.observe(late),
            AudioUnderrunAction::Stalled { consecutive: 1 }
        );
        assert_eq!(
            monitor.observe(late),
            AudioUnderrunAction::Stalled { consecutive: 2 }
        );
        assert_eq!(
            monitor.observe(late),
            AudioUnderrunAction::DropCue {
                consecutive: AUDIO_UNDERRUN_MAX_CONSECUTIVE
            }
        );
    }

    #[test]
    fn recovery_reports_the_burst_that_ended() {
        let mut monitor = AudioUnderrunMonitor::new();
        monitor.observe(AUDIO_UNDERRUN_LIMIT);
        monitor.observe(AUDIO_UNDERRUN_LIMIT);
        assert_eq!(
            monitor.observe(Duration::ZERO),
            AudioUnderrunAction::Healthy { recovered_from: 2 }
        );
    }

    #[test]
    fn clear_drops_the_burst() {
        let mut monitor = AudioUnderrunMonitor::new();
        monitor.observe(AUDIO_UNDERRUN_LIMIT);
        monitor.observe(AUDIO_UNDERRUN_LIMIT);
        monitor.clear();
        assert_eq!(
            monitor.observe(AUDIO_UNDERRUN_LIMIT),
            AudioUnderrunAction::Stalled { consecutive: 1 }
        );
    }

    #[test]
    fn a_late_chunk_after_a_healthy_one_restarts_the_burst() {
        let mut monitor = AudioUnderrunMonitor::new();
        monitor.observe(AUDIO_UNDERRUN_LIMIT);
        assert_eq!(
            monitor.observe(Duration::ZERO),
            AudioUnderrunAction::Healthy { recovered_from: 1 }
        );
        assert_eq!(
            monitor.observe(AUDIO_UNDERRUN_LIMIT),
            AudioUnderrunAction::Stalled { consecutive: 1 }
        );
    }
}
