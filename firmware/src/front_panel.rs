use core::convert::Infallible;

use crate::front_panel_logic::{
    any_alert_button_edge, dashboard_allowed, dashboard_enter_requires_variant_switch,
    dashboard_header_entry_target, dashboard_page_for_vertical_menu_gesture,
    dashboard_uses_frame_animation, front_panel_input_is_new_activity, FrontPanelInputSample,
    VerticalGestureDirection, DASHBOARD_VARIANT, SELF_CHECK_VARIANT,
};
use crate::front_panel_scene::{
    self, AlertDetailTouchTarget, AlertPreviewItem, AlertPreviewKind, AlertPreviewSeverity,
    AlertPreviewSoundState, AudioTestUiState, BeeperPrefs, BeeperSettingTarget,
    BeeperSettingsTouchTarget, BmsActivationState, BmsRecoveryUiAction, BmsResultKind,
    DashboardHomeFocus, DashboardHomeTouchTarget, DashboardMenuStyle, DashboardMenuTouchTarget,
    DashboardPrimaryPage, DashboardRoute, DashboardShellState, DashboardTouchTarget,
    ManualChargeLoopbackConfirmTarget, ManualChargeUiAction, MenuItem, SelfCheckCommState,
    SelfCheckHardwareTarget, SelfCheckOverlay, SelfCheckTouchTarget, SelfCheckUiSnapshot,
    TestFunctionUi, TpsTestUiSnapshot, UiFocus, UiModel, UiPainter, UiVariant, UpsMode,
};
use cst816d::logic::{map_touch, vertical_gesture_direction};
use embedded_hal::digital::OutputPin;
use embedded_hal::spi::{Operation, SpiBus, SpiDevice};
#[cfg(feature = "panel-async")]
use embedded_hal_async::spi::{
    Operation as AsyncOperation, SpiBus as AsyncSpiBus, SpiDevice as AsyncSpiDevice,
};
use esp_hal::gpio::{DriveMode, Flex, Input, OutputConfig, Pull};
use esp_hal::peripherals::PSRAM;
use esp_hal::spi::{
    master::{AnySpi, Spi as HalSpi, SpiDma, SpiMasterDmaChannel},
    Mode,
};
use esp_hal::time::{Duration, Instant, Rate};
#[cfg(feature = "panel-async")]
use esp_hal::Async;
use esp_hal::Blocking;
use gc9307_async::{Config as GcConfig, Orientation, Timer as GcTimer, GC9307C};
use mains_aegis_firmware::active_alerts::{
    ActiveAlerts, AlertId, AlertSeverity, AlertSoundState, ALERT_COUNT,
};
use mains_aegis_firmware::display_pipeline::{
    DirtyRows, DisplayBufferError, DisplayBuffers, DMA_STAGING_BYTES, FRAME_HEIGHT, FRAME_WIDTH,
};
use mains_aegis_firmware::display_power::{
    DisplayPowerCommand, DisplayPowerController, DisplayPowerMode, DisplayPowerPolicy,
};
use mains_aegis_firmware::net_types::{
    FrontPanelInputDiagnosticSnapshot, FrontPanelRuntimeSnapshot,
};

/// Map the display driver's panel orientation to the touch driver's coordinate space.
fn panel_orientation() -> cst816d::Orientation {
    match PANEL_ORIENTATION {
        Orientation::Portrait => cst816d::Orientation::Portrait,
        Orientation::Landscape => cst816d::Orientation::Landscape,
        Orientation::LandscapeSwapped => cst816d::Orientation::LandscapeSwapped,
        Orientation::PortraitSwapped => cst816d::Orientation::PortraitSwapped,
    }
}

// Front panel: GC9307 over SPI + slow control lines via TCA6408A (I2C2).
// This module uses gc9307-async (crates.io) for controller init.

const TCA6408A_ADDR: u8 = 0x21;

// TCA6408A registers.
const TCA_REG_INPUT: u8 = 0x00;
const TCA_REG_OUTPUT: u8 = 0x01;
const TCA_REG_POLARITY: u8 = 0x02;
const TCA_REG_CONFIG: u8 = 0x03;

const CST816D_ADDR: u8 = cst816d::ADDRESS;
const CST816D_REG_GESTURE: u8 = cst816d::regs::TOUCH_HEADER_START;
const CST816D_TOUCH_REG_LEN: usize = cst816d::regs::TOUCH_HEADER_LEN;

// TCA bit assignments.
const TCA_BIT_CS: u8 = 5; // P5, active-low
const TCA_BIT_RES: u8 = 6; // P6, active-low
const TCA_BIT_TP_RESET: u8 = 7; // P7, active-low

// DCS commands used for post-init test pattern writes.
const CMD_CASET: u8 = 0x2A;
const CMD_RASET: u8 = 0x2B;
const CMD_RAMWR: u8 = 0x2C;
const CMD_SLEEP_IN: u8 = 0x10;
const CMD_SLEEP_OUT: u8 = 0x11;
const CMD_DISPLAY_OFF: u8 = 0x28;
const CMD_DISPLAY_ON: u8 = 0x29;
const CMD_WRITE_DISPLAY_BRIGHTNESS: u8 = 0x51;
const CMD_WRITE_CTRL_DISPLAY: u8 = 0x53;

// Front panel is currently mounted 180° from the original lab orientation.
const LCD_W: u16 = 320;
const LCD_H: u16 = 172;
const OFFSET_X: u16 = 0;
const OFFSET_Y: u16 = 34;
const PANEL_ORIENTATION: Orientation = Orientation::LandscapeSwapped;
const PANEL_RGB_ORDER: bool = false;
const UI_ORIENTATION_MARKER: &str = "FP_ORI_PROBE_20260227";

const BACKLIGHT_ACTIVE_LOW: bool = true;
const BACKLIGHT_PWM_CHANNEL: usize = 3;
const BACKLIGHT_PWM_DUTY_BITS: u32 = 10;
const BACKLIGHT_PWM_FULL_PCT: u8 = 100;
const BACKLIGHT_PWM_DIM_PCT: u8 = 12;
const DISPLAY_BRIGHTNESS_FULL: u8 = 0xFF;
const DISPLAY_BRIGHTNESS_DIM: u8 = 0x40;
const DISPLAY_CTRL_BRIGHTNESS_ON_BACKLIGHT_ON: u8 = 0x24;
const DISPLAY_CTRL_BRIGHTNESS_DIM_BACKLIGHT_ON: u8 = 0x2C;

const FRAME_INTERVAL: Duration = Duration::from_millis(50);
const DASHBOARD_MENU_ANIMATION_FRAME_INTERVAL: Duration = Duration::from_millis(16);
const DASHBOARD_AMBIENT_ANIMATION_FRAME_INTERVAL: Duration = Duration::from_millis(250);
const DASHBOARD_STATUS_REDRAW_INTERVAL: Duration = Duration::from_millis(1000);
const CENTER_LONG_PRESS_THRESHOLD: Duration = Duration::from_millis(800);
const BOOT_SPLASH_HOLD: Duration = Duration::from_millis(900);
const DASHBOARD_MENU_ANIMATION_STEPS: u8 = 10;
const DISPLAY_REINIT_RETRY_INTERVAL: Duration = Duration::from_millis(1500);
const UI_LIVENESS_LOG_INTERVAL: Duration = Duration::from_millis(1000);
const PANEL_INIT_SPI_FREQ_MHZ: u32 = 10;
const PANEL_RUNTIME_SPI_FREQ_MHZ: u32 = if cfg!(feature = "display-spi-20mhz") {
    20
} else if cfg!(feature = "display-spi-40mhz") {
    40
} else {
    80
};
const DASHBOARD_MENU_DRAG_THRESHOLD_PX: i16 = 28;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UiAction {
    RequestBmsRecovery(BmsRecoveryUiAction),
    ManualCharge(ManualChargeUiAction),
    BeeperPreview {
        prefs: BeeperPrefs,
        target: BeeperSettingTarget,
    },
    BeeperPrefsChanged {
        prefs: BeeperPrefs,
    },
    ClearBmsActivationResult,
    MuteAlert {
        alert_id: AlertId,
        instance_id: u32,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AlertScreen {
    Closed,
    List,
    Detail(AlertPreviewKind),
}

pub const fn ui_action_triggers_interaction_feedback(action: &UiAction) -> bool {
    !matches!(action, UiAction::BeeperPreview { .. })
}

#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TestInputEvent {
    Up,
    Down,
    Left,
    Right,
    Center,
    Touch { x: u16, y: u16 },
    TouchDrag { x: u16, y: u16, dy: i16 },
    TouchRelease { x: u16, y: u16 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InitState {
    Disabled,
    Ready,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UiLifecycleEvent {
    BootInit,
    AutoRetry,
    CenterLongPressRestore,
    SelfCheckSnapshot,
    EnterDashboard,
    WakeRedraw,
    RuntimeTick,
}

impl UiLifecycleEvent {
    const fn label(self) -> &'static str {
        match self {
            Self::BootInit => "boot_init",
            Self::AutoRetry => "auto_retry",
            Self::CenterLongPressRestore => "center_long_press_restore",
            Self::SelfCheckSnapshot => "self_check_snapshot",
            Self::EnterDashboard => "enter_dashboard",
            Self::WakeRedraw => "wake_redraw",
            Self::RuntimeTick => "runtime_tick",
        }
    }
}

type InputSnapshot = FrontPanelInputSample;

impl FrontPanelInputSample {
    fn log_summary(self, reason: &'static str) {
        let (touch_x, touch_y) = self.touch_point.unwrap_or((0, 0));
        let touch_present = self.touch_point.is_some();
        defmt::info!(
            "ui: input_state reason={} up={=bool} down={=bool} left={=bool} right={=bool} center={=bool} touch={=bool} touch_present={=bool} touch_x={=u16} touch_y={=u16} gesture=0x{=u8:02x}",
            reason,
            self.up,
            self.down,
            self.left,
            self.right,
            self.center,
            self.touch,
            touch_present,
            touch_x,
            touch_y,
            self.touch_gesture_raw
        );
        esp_println::println!(
            "ui: input_state reason={} up={} down={} left={} right={} center={} touch={} touch_present={} touch_x={} touch_y={} gesture=0x{:02x}",
            reason,
            self.up,
            self.down,
            self.left,
            self.right,
            self.center,
            self.touch,
            touch_present,
            touch_x,
            touch_y,
            self.touch_gesture_raw
        );
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct TouchSample {
    gesture_raw: u8,
    finger_count: u8,
    raw_x: u16,
    raw_y: u16,
    point: Option<(u16, u16)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct TcaDiagSnapshot {
    input: u8,
    output: u8,
    polarity: u8,
    config: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Cst816dDiagSnapshot {
    gesture: u8,
    finger_count: u8,
    raw_x: u16,
    raw_y: u16,
    mapped_point: Option<(u16, u16)>,
}

impl Cst816dDiagSnapshot {
    fn from_sample(sample: TouchSample) -> Self {
        Self {
            gesture: sample.gesture_raw,
            finger_count: sample.finger_count,
            raw_x: sample.raw_x,
            raw_y: sample.raw_y,
            mapped_point: sample.point,
        }
    }
}

struct DashboardMenuAnimation {
    from_offset_y: i16,
    target_offset_y: i16,
    step_index: u8,
}

pub enum BacklightControl {
    Gpio(Flex<'static>),
    LedcChannel3 { brightness_pct: u8 },
}

impl From<Flex<'static>> for BacklightControl {
    fn from(bl: Flex<'static>) -> Self {
        Self::Gpio(bl)
    }
}

impl BacklightControl {
    fn configure(&mut self) {
        match self {
            Self::Gpio(bl) => {
                bl.apply_output_config(
                    &OutputConfig::default()
                        .with_drive_mode(DriveMode::PushPull)
                        .with_pull(Pull::None),
                );
                bl.set_input_enable(true);
                bl.set_output_enable(true);
            }
            Self::LedcChannel3 { .. } => {}
        }
    }

    fn set_brightness_pct(&mut self, pct: u8) {
        let pct = pct.min(100);
        match self {
            Self::Gpio(bl) => {
                let on = pct > 0;
                if BACKLIGHT_ACTIVE_LOW {
                    if on {
                        bl.set_low();
                    } else {
                        bl.set_high();
                    }
                } else if on {
                    bl.set_high();
                } else {
                    bl.set_low();
                }
            }
            Self::LedcChannel3 { brightness_pct } => {
                *brightness_pct = pct;
                set_backlight_pwm_channel3_pct(pct);
            }
        }
    }

    fn raw_level_high(&self) -> Option<bool> {
        match self {
            Self::Gpio(bl) => Some(bl.is_high()),
            Self::LedcChannel3 { .. } => None,
        }
    }

    fn brightness_pct(&self) -> u8 {
        match self {
            Self::Gpio(bl) => {
                let is_on = if BACKLIGHT_ACTIVE_LOW {
                    bl.is_low()
                } else {
                    bl.is_high()
                };
                if is_on {
                    BACKLIGHT_PWM_FULL_PCT
                } else {
                    0
                }
            }
            Self::LedcChannel3 { brightness_pct } => *brightness_pct,
        }
    }

    fn is_on(&self) -> bool {
        self.brightness_pct() > 0
    }
}

fn set_backlight_pwm_channel3_pct(brightness_pct: u8) {
    let output_high_pct = if BACKLIGHT_ACTIVE_LOW {
        100 - brightness_pct.min(100)
    } else {
        brightness_pct.min(100)
    };
    let duty_range = 1u32 << BACKLIGHT_PWM_DUTY_BITS;
    let duty = (duty_range * output_high_pct as u32) / 100;
    let ledc = esp_hal::peripherals::LEDC::regs();
    ledc.ch(BACKLIGHT_PWM_CHANNEL)
        .duty()
        .write(|w| unsafe { w.duty().bits(duty << 4) });
    ledc.ch(BACKLIGHT_PWM_CHANNEL).conf1().write(|w| {
        w.duty_start().set_bit();
        w.duty_inc().set_bit();
        unsafe {
            w.duty_num().bits(0x1);
            w.duty_cycle().bits(0x1);
            w.duty_scale().bits(0x0)
        }
    });
    ledc.ch(BACKLIGHT_PWM_CHANNEL)
        .conf0()
        .modify(|_, w| w.para_up().set_bit());
}

/// I2C flavour of the front-panel bus: blocking by default, `embedded-hal-async`
/// under `panel-async`.
#[cfg(not(feature = "panel-async"))]
pub trait PanelI2c: embedded_hal::i2c::I2c<Error = esp_hal::i2c::master::Error> {}
#[cfg(not(feature = "panel-async"))]
impl<T: embedded_hal::i2c::I2c<Error = esp_hal::i2c::master::Error>> PanelI2c for T {}

#[cfg(feature = "panel-async")]
pub trait PanelI2c: embedded_hal_async::i2c::I2c<Error = esp_hal::i2c::master::Error> {}
#[cfg(feature = "panel-async")]
impl<T: embedded_hal_async::i2c::I2c<Error = esp_hal::i2c::master::Error>> PanelI2c for T {}

pub struct FrontPanel<I2C>
where
    I2C: PanelI2c,
{
    i2c: I2C,
    panel_io: PanelIo,
    btn_center: Input<'static>,
    ctp_irq: Input<'static>,
    tca_reset_n: Flex<'static>,
    backlight: BacklightControl,
    display_buffers: DisplayBuffers,
    dirty_rows: DirtyRows,

    tca_output: u8,

    state: InitState,
    next_reinit_retry_at: Instant,
    next_liveness_log_at: Instant,
    next_frame_deadline: Instant,
    last_inputs: Option<InputSnapshot>,
    latest_input_diag: Option<FrontPanelInputDiagnosticSnapshot>,
    last_logged_input_snapshot: Option<InputSnapshot>,
    center_press_started_at: Option<Instant>,
    center_long_press_fired: bool,
    last_test_touch_point: Option<(u16, u16)>,
    needs_redraw: bool,
    ui_variant: UiVariant,
    dashboard_page: DashboardPrimaryPage,
    dashboard_route: DashboardRoute,
    dashboard_home_focus: DashboardHomeFocus,
    dashboard_menu_selected: MenuItem,
    dashboard_menu_offset_y: i16,
    dashboard_menu_animation: Option<DashboardMenuAnimation>,
    dashboard_status_dirty: bool,
    last_render_reason: &'static str,
    alert_screen: AlertScreen,
    alert_items: [AlertPreviewItem; ALERT_COUNT],
    alert_count: usize,
    alert_selected: usize,
    alert_detail: Option<AlertPreviewItem>,
    next_dashboard_status_redraw_deadline: Instant,
    next_dashboard_ambient_frame_deadline: Instant,
    beeper_prefs: BeeperPrefs,
    self_check_snapshot: SelfCheckUiSnapshot,
    bms_activation_state: BmsActivationState,
    self_check_overlay: SelfCheckOverlay,
    dashboard_touch_gesture_consumed: bool,
    pending_interaction_feedback: bool,
    touch_irq_stuck_hint_logged: bool,
    frame_no: u32,
    display_power_epoch: Instant,
    display_power: DisplayPowerController,
    attention_hold: bool,
    firmware_safe_mode: Option<(&'static str, u8)>,
}

/// Claims the display framebuffers from PSRAM.
///
/// `esp_hal::psram::Psram::new` retunes the MSPI clock and suspends the D-cache,
/// and esp-hal requires it to run before any interrupt is enabled, so both entry
/// points call this during early boot and hand the result to [`FrontPanel::new`].
pub fn display_buffers(psram: PSRAM<'static>) -> DisplayBuffers {
    unsafe {
        let psram = esp_hal::psram::Psram::new(psram, Default::default());
        let (psram_ptr, psram_bytes) = psram.raw_parts();
        DisplayBuffers::from_psram_raw_parts(psram_ptr, psram_bytes).unwrap_or_else(|err| match err
        {
            DisplayBufferError::MisalignedPsram => panic!("display PSRAM alignment is invalid"),
            DisplayBufferError::InsufficientPsram => {
                panic!("display PSRAM capacity is insufficient")
            }
        })
    }
}

impl<I2C> FrontPanel<I2C>
where
    I2C: PanelI2c,
{
    fn runtime_snapshot(&self) -> FrontPanelRuntimeSnapshot {
        FrontPanelRuntimeSnapshot {
            init_state: init_state_name(self.state),
            display_power_mode: display_power_mode_name(self.display_power.mode()),
            ui_variant: variant_name(self.ui_variant),
            frame_no: self.frame_no,
            ready: self.state == InitState::Ready,
            needs_redraw: self.needs_redraw,
            attention_hold: self.attention_hold,
            input: self.latest_input_diag,
        }
    }

    fn publish_runtime_snapshot(&self) {
        #[cfg(feature = "net_http")]
        {
            mains_aegis_firmware::net::set_front_panel_runtime(self.runtime_snapshot());
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new(
        i2c: I2C,
        spi: HalSpi<'static, Blocking>,
        dma_channel: impl SpiMasterDmaChannel<'static, AnySpi<'static>>,
        display_buffers: DisplayBuffers,
        btn_center: Input<'static>,
        ctp_irq: Input<'static>,
        tca_reset_n: Flex<'static>,
        dc: Flex<'static>,
        backlight: impl Into<BacklightControl>,
    ) -> Self {
        let dma_rx_buf = esp_hal::dma_rx_buffer!(4).expect("display dma rx buffer init failed");
        let dma_tx_buf =
            esp_hal::dma_tx_buffer!(DMA_STAGING_BYTES).expect("display dma tx buffer init failed");
        #[cfg(not(feature = "panel-async"))]
        let panel_io = PanelIo {
            spi: spi
                .with_dma(dma_channel)
                .with_buffers(dma_rx_buf, dma_tx_buf),
            dc,
        };
        // `with_dma` only exists on the blocking driver; switch to interrupt
        // driven transfers after the DMA descriptors are attached.
        #[cfg(feature = "panel-async")]
        let panel_io = PanelIo {
            spi: spi
                .with_dma(dma_channel)
                .with_buffers(dma_rx_buf, dma_tx_buf)
                .into_async(),
            dc,
        };

        Self {
            i2c,
            panel_io,
            btn_center,
            ctp_irq,
            tca_reset_n,
            backlight: backlight.into(),
            display_buffers,
            dirty_rows: DirtyRows::new(),
            tca_output: 0,
            state: InitState::Disabled,
            next_reinit_retry_at: Instant::now(),
            next_liveness_log_at: Instant::now(),
            next_frame_deadline: Instant::now(),
            last_inputs: None,
            latest_input_diag: None,
            last_logged_input_snapshot: None,
            center_press_started_at: None,
            center_long_press_fired: false,
            last_test_touch_point: None,
            needs_redraw: false,
            ui_variant: SELF_CHECK_VARIANT,
            dashboard_page: DashboardPrimaryPage::DashboardHome,
            dashboard_route: DashboardRoute::Home,
            dashboard_home_focus: DashboardHomeFocus::Output,
            dashboard_menu_selected: MenuItem::Dashboard,
            dashboard_menu_offset_y: 0,
            dashboard_menu_animation: None,
            dashboard_status_dirty: false,
            last_render_reason: "",
            alert_screen: AlertScreen::Closed,
            alert_items: [AlertPreviewItem::cleared(AlertPreviewKind::MainsAbsentDc); ALERT_COUNT],
            alert_count: 0,
            alert_selected: 0,
            alert_detail: None,
            next_dashboard_status_redraw_deadline: Instant::now(),
            next_dashboard_ambient_frame_deadline: Instant::now(),
            beeper_prefs: BeeperPrefs::defaults(),
            self_check_snapshot: SelfCheckUiSnapshot::pending(front_panel_scene::UpsMode::Standby),
            bms_activation_state: BmsActivationState::Idle,
            self_check_overlay: SelfCheckOverlay::None,
            dashboard_touch_gesture_consumed: false,
            pending_interaction_feedback: false,
            touch_irq_stuck_hint_logged: false,
            frame_no: 0,
            display_power_epoch: Instant::now(),
            display_power: DisplayPowerController::new(DisplayPowerPolicy::release_default(), 0),
            attention_hold: false,
            firmware_safe_mode: None,
        }
    }

    #[cfg(not(feature = "panel-async"))]
    pub fn init_best_effort(&mut self) {
        if self.reinitialize_display_path("boot_init").is_err() {
            return;
        }

        self.render_boot_confirmation_splash();
        busy_wait(BOOT_SPLASH_HOLD);

        let snapshot = match self.read_inputs() {
            Ok(snapshot) => {
                self.last_inputs = Some(snapshot);
                snapshot
            }
            Err(e) => {
                defmt::error!("ui: read input state failed err={}", i2c_error_kind(e));
                let idle = InputSnapshot::idle();
                self.last_inputs = Some(idle);
                idle
            }
        };

        if let Err(e) = self.render_with_log(snapshot, UiLifecycleEvent::BootInit) {
            defmt::error!("ui: render input state failed err={=?}", e);
        }

        defmt::info!(
            "ui: front panel ready (driver=gc9307-async mode=industrial-demo variant={} res={}x{} offset=({},{}))",
            variant_name(self.ui_variant),
            LCD_W,
            LCD_H,
            OFFSET_X,
            OFFSET_Y
        );
        defmt::info!(
            "ui: marker={} orientation_madctl=0x{=u8:02x}",
            UI_ORIENTATION_MARKER,
            PANEL_ORIENTATION as u8
        );
        esp_println::println!(
            "ui: marker={} orientation_madctl=0x{:02x}",
            UI_ORIENTATION_MARKER,
            PANEL_ORIENTATION as u8
        );
        esp_println::println!("ui: boot splash -> self-check");
    }

    #[cfg(feature = "panel-async")]
    pub async fn init_best_effort(&mut self) {
        if self.reinitialize_display_path("boot_init").await.is_err() {
            return;
        }

        self.render_boot_confirmation_splash().await;
        delay_for(BOOT_SPLASH_HOLD).await;

        let snapshot = match self.read_inputs().await {
            Ok(snapshot) => {
                self.last_inputs = Some(snapshot);
                snapshot
            }
            Err(e) => {
                defmt::error!("ui: read input state failed err={}", i2c_error_kind(e));
                let idle = InputSnapshot::idle();
                self.last_inputs = Some(idle);
                idle
            }
        };

        if let Err(e) = self
            .render_with_log(snapshot, UiLifecycleEvent::BootInit)
            .await
        {
            defmt::error!("ui: render input state failed err={=?}", e);
        }

        defmt::info!(
            "ui: front panel ready (driver=gc9307-async mode=industrial-demo variant={} res={}x{} offset=({},{}))",
            variant_name(self.ui_variant),
            LCD_W,
            LCD_H,
            OFFSET_X,
            OFFSET_Y
        );
        defmt::info!(
            "ui: marker={} orientation_madctl=0x{=u8:02x}",
            UI_ORIENTATION_MARKER,
            PANEL_ORIENTATION as u8
        );
        esp_println::println!(
            "ui: marker={} orientation_madctl=0x{:02x}",
            UI_ORIENTATION_MARKER,
            PANEL_ORIENTATION as u8
        );
        esp_println::println!("ui: boot splash -> self-check");
    }

    #[cfg(not(feature = "panel-async"))]
    pub fn enter_firmware_safe_mode(&mut self, reset_cause: &'static str, abnormal_boots: u8) {
        self.firmware_safe_mode = Some((reset_cause, abnormal_boots));
        self.attention_hold = true;
        self.dashboard_page = DashboardPrimaryPage::DashboardHome;
        self.needs_redraw = true;
        self.last_render_reason = "firmware_safe_mode";
        let variant = self.ui_variant;
        let _ = self.render_scene(|painter| {
            front_panel_scene::render_firmware_safe_mode(
                painter,
                variant,
                reset_cause,
                abnormal_boots,
            )
        });
    }

    #[cfg(feature = "panel-async")]
    pub async fn enter_firmware_safe_mode(
        &mut self,
        reset_cause: &'static str,
        abnormal_boots: u8,
    ) {
        self.firmware_safe_mode = Some((reset_cause, abnormal_boots));
        self.attention_hold = true;
        self.dashboard_page = DashboardPrimaryPage::DashboardHome;
        self.needs_redraw = true;
        self.last_render_reason = "firmware_safe_mode";
        let variant = self.ui_variant;
        let _ = self
            .render_scene(|painter| {
                front_panel_scene::render_firmware_safe_mode(
                    painter,
                    variant,
                    reset_cause,
                    abnormal_boots,
                )
            })
            .await;
    }

    #[cfg(not(feature = "panel-async"))]
    fn reinitialize_display_path(&mut self, trigger: &'static str) -> Result<(), ()> {
        self.panel_io.configure_dc();
        self.configure_backlight();
        self.configure_tca_reset();

        defmt::info!("ui: display_reinit trigger={} stage=tca_reset", trigger);
        self.pulse_tca_reset(Duration::from_millis(10));

        defmt::info!("ui: display_reinit trigger={} stage=tca_init", trigger);
        if let Err(e) = self.tca_init() {
            self.fail_display_reinit(trigger, "tca_init", i2c_error_kind(e));
            return Err(());
        }
        if let Err(e) = self.tca_set_res_released(false) {
            self.fail_display_reinit(trigger, "safe_lines_res", i2c_error_kind(e));
            return Err(());
        }
        if let Err(e) = self.tca_set_tp_reset_released(false) {
            self.fail_display_reinit(trigger, "safe_lines_tp_reset", i2c_error_kind(e));
            return Err(());
        }
        if let Err(e) = self.tca_set_cs_enabled(false) {
            self.fail_display_reinit(trigger, "safe_lines_cs", i2c_error_kind(e));
            return Err(());
        }
        busy_wait(Duration::from_millis(10));

        defmt::info!("ui: display_reinit trigger={} stage=release_lines", trigger);
        if let Err(e) = self.tca_set_res_released(true) {
            self.fail_display_reinit(trigger, "release_lines_res", i2c_error_kind(e));
            return Err(());
        }
        if let Err(e) = self.tca_set_tp_reset_released(true) {
            self.fail_display_reinit(trigger, "release_lines_tp_reset", i2c_error_kind(e));
            return Err(());
        }
        busy_wait(Duration::from_millis(120));
        if let Err(e) = self.tca_set_cs_enabled(true) {
            self.fail_display_reinit(trigger, "release_lines_cs", i2c_error_kind(e));
            return Err(());
        }
        busy_wait(Duration::from_millis(5));

        defmt::info!("ui: display_reinit trigger={} stage=gc9307_init", trigger);
        if self.gc9307_driver_init().is_err() {
            self.fail_display_reinit(trigger, "gc9307_init", "gc9307_init_failed");
            return Err(());
        }

        if self
            .set_display_brightness(
                DISPLAY_BRIGHTNESS_FULL,
                DISPLAY_CTRL_BRIGHTNESS_ON_BACKLIGHT_ON,
            )
            .is_err()
        {
            self.fail_display_reinit(trigger, "brightness_full", "spi_write_failed");
            return Err(());
        }
        self.set_backlight(true);
        self.state = InitState::Ready;
        self.next_reinit_retry_at = Instant::now() + DISPLAY_REINIT_RETRY_INTERVAL;
        self.display_power.reset(self.display_power_now_ms());
        self.next_frame_deadline = Instant::now();
        self.publish_runtime_snapshot();
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn reinitialize_display_path(&mut self, trigger: &'static str) -> Result<(), ()> {
        self.panel_io.configure_dc();
        self.configure_backlight();
        self.configure_tca_reset();

        defmt::info!("ui: display_reinit trigger={} stage=tca_reset", trigger);
        self.pulse_tca_reset(Duration::from_millis(10)).await;

        defmt::info!("ui: display_reinit trigger={} stage=tca_init", trigger);
        if let Err(e) = self.tca_init().await {
            self.fail_display_reinit(trigger, "tca_init", i2c_error_kind(e))
                .await;
            return Err(());
        }
        if let Err(e) = self.tca_set_res_released(false).await {
            self.fail_display_reinit(trigger, "safe_lines_res", i2c_error_kind(e))
                .await;
            return Err(());
        }
        if let Err(e) = self.tca_set_tp_reset_released(false).await {
            self.fail_display_reinit(trigger, "safe_lines_tp_reset", i2c_error_kind(e))
                .await;
            return Err(());
        }
        if let Err(e) = self.tca_set_cs_enabled(false).await {
            self.fail_display_reinit(trigger, "safe_lines_cs", i2c_error_kind(e))
                .await;
            return Err(());
        }
        delay_for(Duration::from_millis(10)).await;

        defmt::info!("ui: display_reinit trigger={} stage=release_lines", trigger);
        if let Err(e) = self.tca_set_res_released(true).await {
            self.fail_display_reinit(trigger, "release_lines_res", i2c_error_kind(e))
                .await;
            return Err(());
        }
        if let Err(e) = self.tca_set_tp_reset_released(true).await {
            self.fail_display_reinit(trigger, "release_lines_tp_reset", i2c_error_kind(e))
                .await;
            return Err(());
        }
        delay_for(Duration::from_millis(120)).await;
        if let Err(e) = self.tca_set_cs_enabled(true).await {
            self.fail_display_reinit(trigger, "release_lines_cs", i2c_error_kind(e))
                .await;
            return Err(());
        }
        delay_for(Duration::from_millis(5)).await;

        defmt::info!("ui: display_reinit trigger={} stage=gc9307_init", trigger);
        if self.gc9307_driver_init().await.is_err() {
            self.fail_display_reinit(trigger, "gc9307_init", "gc9307_init_failed")
                .await;
            return Err(());
        }

        if self
            .set_display_brightness(
                DISPLAY_BRIGHTNESS_FULL,
                DISPLAY_CTRL_BRIGHTNESS_ON_BACKLIGHT_ON,
            )
            .await
            .is_err()
        {
            self.fail_display_reinit(trigger, "brightness_full", "spi_write_failed")
                .await;
            return Err(());
        }
        self.set_backlight(true);
        self.state = InitState::Ready;
        self.next_reinit_retry_at = Instant::now() + DISPLAY_REINIT_RETRY_INTERVAL;
        self.display_power.reset(self.display_power_now_ms());
        self.next_frame_deadline = Instant::now();
        self.publish_runtime_snapshot();
        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn fail_display_reinit(
        &mut self,
        trigger: &'static str,
        stage: &'static str,
        err: &'static str,
    ) {
        self.log_display_reinit_failure(trigger, stage, err);
        self.enter_display_fail_safe();
    }

    #[cfg(feature = "panel-async")]
    async fn fail_display_reinit(
        &mut self,
        trigger: &'static str,
        stage: &'static str,
        err: &'static str,
    ) {
        self.log_display_reinit_failure(trigger, stage, err);
        self.enter_display_fail_safe().await;
    }

    fn log_display_reinit_failure(
        &self,
        trigger: &'static str,
        stage: &'static str,
        err: &'static str,
    ) {
        defmt::error!(
            "ui: display_reinit trigger={} stage={} result=err err={}",
            trigger,
            stage,
            err
        );
    }

    #[cfg(not(feature = "panel-async"))]
    fn enter_display_fail_safe(&mut self) {
        let _ = self.tca_set_cs_enabled(false);
        let _ = self.tca_set_res_released(false);
        let _ = self.tca_set_tp_reset_released(false);
        self.set_backlight(false);
        self.state = InitState::Disabled;
        self.next_reinit_retry_at = Instant::now() + DISPLAY_REINIT_RETRY_INTERVAL;
        self.publish_runtime_snapshot();
        self.log_ui_state("fail_safe_enter");
    }

    #[cfg(feature = "panel-async")]
    async fn enter_display_fail_safe(&mut self) {
        let _ = self.tca_set_cs_enabled(false).await;
        let _ = self.tca_set_res_released(false).await;
        let _ = self.tca_set_tp_reset_released(false).await;
        self.set_backlight(false);
        self.state = InitState::Disabled;
        self.next_reinit_retry_at = Instant::now() + DISPLAY_REINIT_RETRY_INTERVAL;
        self.publish_runtime_snapshot();
        self.log_ui_state("fail_safe_enter");
    }

    fn log_ui_state(&self, reason: &'static str) {
        self.publish_runtime_snapshot();
        defmt::info!(
            "ui: loop_state reason={} state={} frame_no={=u32} variant={} display_power={} needs_redraw={=bool} attention_hold={=bool} last_render={}",
            reason,
            init_state_name(self.state),
            self.frame_no,
            variant_name(self.ui_variant),
            display_power_mode_name(self.display_power.mode()),
            self.needs_redraw,
            self.attention_hold,
            self.last_render_reason
        );
        esp_println::println!(
            "ui: loop_state reason={} state={} frame_no={} variant={} display_power={} needs_redraw={} attention_hold={} last_render={}",
            reason,
            init_state_name(self.state),
            self.frame_no,
            variant_name(self.ui_variant),
            display_power_mode_name(self.display_power.mode()),
            self.needs_redraw,
            self.attention_hold,
            self.last_render_reason
        );
    }

    fn maybe_log_ui_liveness(&mut self, now: Instant, reason: &'static str) {
        if now < self.next_liveness_log_at {
            return;
        }
        self.next_liveness_log_at = now + UI_LIVENESS_LOG_INTERVAL;
        self.log_ui_state(reason);
    }

    #[cfg(not(feature = "panel-async"))]
    fn render_with_log(
        &mut self,
        snapshot: InputSnapshot,
        event: UiLifecycleEvent,
    ) -> Result<(), esp_hal::spi::Error> {
        if !matches!(event, UiLifecycleEvent::RuntimeTick) {
            self.last_render_reason = event.label();
        }
        let result = self.render_inputs(snapshot);
        match &result {
            Ok(()) => {
                defmt::info!(
                    "ui: render result=ok event={} frame_no={=u32}",
                    event.label(),
                    self.frame_no
                );
                esp_println::println!(
                    "ui: render result=ok event={} frame_no={}",
                    event.label(),
                    self.frame_no
                );
            }
            Err(e) => {
                defmt::error!(
                    "ui: render result=err event={} frame_no={=u32} err={=?}",
                    event.label(),
                    self.frame_no,
                    e
                );
                esp_println::println!(
                    "ui: render result=err event={} frame_no={} err={:?}",
                    event.label(),
                    self.frame_no,
                    e
                );
            }
        }
        result
    }

    #[cfg(feature = "panel-async")]
    async fn render_with_log(
        &mut self,
        snapshot: InputSnapshot,
        event: UiLifecycleEvent,
    ) -> Result<(), esp_hal::spi::Error> {
        if !matches!(event, UiLifecycleEvent::RuntimeTick) {
            self.last_render_reason = event.label();
        }
        let result = self.render_inputs(snapshot).await;
        match &result {
            Ok(()) => {
                defmt::info!(
                    "ui: render result=ok event={} frame_no={=u32}",
                    event.label(),
                    self.frame_no
                );
                esp_println::println!(
                    "ui: render result=ok event={} frame_no={}",
                    event.label(),
                    self.frame_no
                );
            }
            Err(e) => {
                defmt::error!(
                    "ui: render result=err event={} frame_no={=u32} err={=?}",
                    event.label(),
                    self.frame_no,
                    e
                );
                esp_println::println!(
                    "ui: render result=err event={} frame_no={} err={:?}",
                    event.label(),
                    self.frame_no,
                    e
                );
            }
        }
        result
    }

    #[cfg(not(feature = "panel-async"))]
    fn maybe_trigger_center_long_press(&mut self, snapshot: InputSnapshot) -> bool {
        let now = Instant::now();
        if !snapshot.center {
            self.center_press_started_at = None;
            self.center_long_press_fired = false;
            return false;
        }

        match self.center_press_started_at {
            Some(started_at)
                if !self.center_long_press_fired
                    && now >= started_at + CENTER_LONG_PRESS_THRESHOLD =>
            {
                self.center_long_press_fired = true;
                self.run_center_long_press_diag(snapshot);
                true
            }
            Some(_) => false,
            None => {
                self.center_press_started_at = Some(now);
                self.center_long_press_fired = false;
                false
            }
        }
    }

    #[cfg(feature = "panel-async")]
    async fn maybe_trigger_center_long_press(&mut self, snapshot: InputSnapshot) -> bool {
        let now = Instant::now();
        if !snapshot.center {
            self.center_press_started_at = None;
            self.center_long_press_fired = false;
            return false;
        }

        match self.center_press_started_at {
            Some(started_at)
                if !self.center_long_press_fired
                    && now >= started_at + CENTER_LONG_PRESS_THRESHOLD =>
            {
                self.center_long_press_fired = true;
                self.run_center_long_press_diag(snapshot).await;
                true
            }
            Some(_) => false,
            None => {
                self.center_press_started_at = Some(now);
                self.center_long_press_fired = false;
                false
            }
        }
    }

    #[cfg(not(feature = "panel-async"))]
    fn run_center_long_press_diag(&mut self, snapshot: InputSnapshot) {
        self.log_display_diag(snapshot);
        if self.reinitialize_display_path("center_long_press").is_err() {
            return;
        }

        defmt::info!("ui: display_reinit trigger=center_long_press stage=redraw_restore");
        if let Err(e) = self.render_with_log(snapshot, UiLifecycleEvent::CenterLongPressRestore) {
            defmt::error!(
                "ui: display_reinit trigger=center_long_press stage=redraw_restore result=err err={=?}",
                e
            );
            self.enter_display_fail_safe();
            self.needs_redraw = true;
            return;
        }

        self.needs_redraw = false;
        defmt::info!("ui: display_reinit trigger=center_long_press stage=redraw_restore result=ok");
        defmt::info!("ui: display_reinit trigger=center_long_press stage=ok");
    }

    #[cfg(feature = "panel-async")]
    async fn run_center_long_press_diag(&mut self, snapshot: InputSnapshot) {
        self.log_display_diag(snapshot).await;
        if self
            .reinitialize_display_path("center_long_press")
            .await
            .is_err()
        {
            return;
        }

        defmt::info!("ui: display_reinit trigger=center_long_press stage=redraw_restore");
        if let Err(e) = self
            .render_with_log(snapshot, UiLifecycleEvent::CenterLongPressRestore)
            .await
        {
            defmt::error!(
                "ui: display_reinit trigger=center_long_press stage=redraw_restore result=err err={=?}",
                e
            );
            self.enter_display_fail_safe().await;
            self.needs_redraw = true;
            return;
        }

        self.needs_redraw = false;
        defmt::info!("ui: display_reinit trigger=center_long_press stage=redraw_restore result=ok");
        defmt::info!("ui: display_reinit trigger=center_long_press stage=ok");
    }

    #[cfg(not(feature = "panel-async"))]
    fn log_display_diag(&mut self, snapshot: InputSnapshot) {
        defmt::info!(
            "ui: display_diag trigger=center_long_press page={} route={} overlay={} bms_state={} center={=bool} touch={=bool}",
            variant_name(self.ui_variant),
            dashboard_route_name(self.dashboard_route),
            overlay_name(self.self_check_overlay),
            bms_activation_state_name(self.bms_activation_state),
            snapshot.center,
            snapshot.touch
        );
        esp_println::println!(
            "ui: display_diag trigger=center_long_press page={} route={} overlay={} bms_state={} center={} touch={}",
            variant_name(self.ui_variant),
            dashboard_route_name(self.dashboard_route),
            overlay_name(self.self_check_overlay),
            bms_activation_state_name(self.bms_activation_state),
            snapshot.center,
            snapshot.touch
        );

        match self.read_tca_diag_snapshot() {
            Ok(diag) => {
                let actual = diag.input;
                defmt::info!(
                    "ui: display_diag tca_raw input=0x{=u8:02x} output=0x{=u8:02x} polarity=0x{=u8:02x} config=0x{=u8:02x}",
                    diag.input,
                    diag.output,
                    diag.polarity,
                    diag.config
                );
                defmt::info!(
                    "ui: display_diag tca_state up={=bool} down={=bool} left={=bool} right={=bool} usb2_pg={=bool} cs_enabled={=bool} res_released={=bool} tp_reset_released={=bool}",
                    (actual & (1 << 3)) == 0,
                    (actual & (1 << 0)) == 0,
                    (actual & (1 << 1)) == 0,
                    (actual & (1 << 2)) == 0,
                    (actual & (1 << 4)) != 0,
                    (diag.output & (1 << TCA_BIT_CS)) == 0,
                    (diag.output & (1 << TCA_BIT_RES)) != 0,
                    (diag.output & (1 << TCA_BIT_TP_RESET)) != 0
                );
                esp_println::println!(
                    "ui: display_diag tca_raw input=0x{:02x} output=0x{:02x} polarity=0x{:02x} config=0x{:02x}",
                    diag.input,
                    diag.output,
                    diag.polarity,
                    diag.config
                );
                esp_println::println!(
                    "ui: display_diag tca_state up={} down={} left={} right={} usb2_pg={} cs_enabled={} res_released={} tp_reset_released={}",
                    (actual & (1 << 3)) == 0,
                    (actual & (1 << 0)) == 0,
                    (actual & (1 << 1)) == 0,
                    (actual & (1 << 2)) == 0,
                    (actual & (1 << 4)) != 0,
                    (diag.output & (1 << TCA_BIT_CS)) == 0,
                    (diag.output & (1 << TCA_BIT_RES)) != 0,
                    (diag.output & (1 << TCA_BIT_TP_RESET)) != 0
                );
            }
            Err(e) => {
                defmt::error!("ui: display_diag tca_read err={}", i2c_error_kind(e));
                esp_println::println!("ui: display_diag tca_read err={}", i2c_error_kind(e));
            }
        }

        let tca_reset_high = self.tca_reset_n.is_high();
        let dc_high = self.panel_io.dc.is_high();
        let bl_high = self.backlight.raw_level_high();
        let bl_pwm_pct = self.backlight.brightness_pct();
        let center_low = self.btn_center.is_low();
        let ctp_irq_low = self.ctp_irq.is_low();
        defmt::info!(
            "ui: display_diag gpio gpio1_tca_reset_high={=bool} gpio10_dc_high={=bool} gpio13_blk_high={=?} gpio13_blk_pwm_pct={=u8} gpio0_center_low={=bool} gpio14_ctp_irq_low={=bool} backlight_on={=bool}",
            tca_reset_high,
            dc_high,
            bl_high,
            bl_pwm_pct,
            center_low,
            ctp_irq_low,
            self.backlight.is_on()
        );
        esp_println::println!(
            "ui: display_diag gpio gpio1_tca_reset_high={} gpio10_dc_high={} gpio13_blk_high={:?} gpio13_blk_pwm_pct={} gpio0_center_low={} gpio14_ctp_irq_low={} backlight_on={}",
            tca_reset_high,
            dc_high,
            bl_high,
            bl_pwm_pct,
            center_low,
            ctp_irq_low,
            self.backlight.is_on()
        );

        match self.read_touch_diag_snapshot() {
            Ok(diag) => {
                let (mapped_x, mapped_y) = match diag.mapped_point {
                    Some((x, y)) => (Some(x), Some(y)),
                    None => (None, None),
                };
                defmt::info!(
                    "ui: display_diag cst816d probe=ok gesture=0x{=u8:02x} fingers={=u8} raw_x={=u16} raw_y={=u16} mapped_x={=?} mapped_y={=?}",
                    diag.gesture,
                    diag.finger_count,
                    diag.raw_x,
                    diag.raw_y,
                    mapped_x,
                    mapped_y
                );
                let (mapped_present, mapped_x, mapped_y) = match diag.mapped_point {
                    Some((x, y)) => (true, x, y),
                    None => (false, 0, 0),
                };
                esp_println::println!(
                    "ui: display_diag cst816d probe=ok gesture=0x{:02x} fingers={} raw_x={} raw_y={} mapped_present={} mapped_x={} mapped_y={}",
                    diag.gesture,
                    diag.finger_count,
                    diag.raw_x,
                    diag.raw_y,
                    mapped_present,
                    mapped_x,
                    mapped_y
                );
            }
            Err(e) => {
                defmt::error!(
                    "ui: display_diag cst816d probe=err err={}",
                    i2c_error_kind(e)
                );
                esp_println::println!(
                    "ui: display_diag cst816d probe=err err={}",
                    i2c_error_kind(e)
                );
            }
        }
    }

    #[cfg(feature = "panel-async")]
    async fn log_display_diag(&mut self, snapshot: InputSnapshot) {
        defmt::info!(
            "ui: display_diag trigger=center_long_press page={} route={} overlay={} bms_state={} center={=bool} touch={=bool}",
            variant_name(self.ui_variant),
            dashboard_route_name(self.dashboard_route),
            overlay_name(self.self_check_overlay),
            bms_activation_state_name(self.bms_activation_state),
            snapshot.center,
            snapshot.touch
        );
        esp_println::println!(
            "ui: display_diag trigger=center_long_press page={} route={} overlay={} bms_state={} center={} touch={}",
            variant_name(self.ui_variant),
            dashboard_route_name(self.dashboard_route),
            overlay_name(self.self_check_overlay),
            bms_activation_state_name(self.bms_activation_state),
            snapshot.center,
            snapshot.touch
        );

        match self.read_tca_diag_snapshot().await {
            Ok(diag) => {
                let actual = diag.input;
                defmt::info!(
                    "ui: display_diag tca_raw input=0x{=u8:02x} output=0x{=u8:02x} polarity=0x{=u8:02x} config=0x{=u8:02x}",
                    diag.input,
                    diag.output,
                    diag.polarity,
                    diag.config
                );
                defmt::info!(
                    "ui: display_diag tca_state up={=bool} down={=bool} left={=bool} right={=bool} usb2_pg={=bool} cs_enabled={=bool} res_released={=bool} tp_reset_released={=bool}",
                    (actual & (1 << 3)) == 0,
                    (actual & (1 << 0)) == 0,
                    (actual & (1 << 1)) == 0,
                    (actual & (1 << 2)) == 0,
                    (actual & (1 << 4)) != 0,
                    (diag.output & (1 << TCA_BIT_CS)) == 0,
                    (diag.output & (1 << TCA_BIT_RES)) != 0,
                    (diag.output & (1 << TCA_BIT_TP_RESET)) != 0
                );
                esp_println::println!(
                    "ui: display_diag tca_raw input=0x{:02x} output=0x{:02x} polarity=0x{:02x} config=0x{:02x}",
                    diag.input,
                    diag.output,
                    diag.polarity,
                    diag.config
                );
                esp_println::println!(
                    "ui: display_diag tca_state up={} down={} left={} right={} usb2_pg={} cs_enabled={} res_released={} tp_reset_released={}",
                    (actual & (1 << 3)) == 0,
                    (actual & (1 << 0)) == 0,
                    (actual & (1 << 1)) == 0,
                    (actual & (1 << 2)) == 0,
                    (actual & (1 << 4)) != 0,
                    (diag.output & (1 << TCA_BIT_CS)) == 0,
                    (diag.output & (1 << TCA_BIT_RES)) != 0,
                    (diag.output & (1 << TCA_BIT_TP_RESET)) != 0
                );
            }
            Err(e) => {
                defmt::error!("ui: display_diag tca_read err={}", i2c_error_kind(e));
                esp_println::println!("ui: display_diag tca_read err={}", i2c_error_kind(e));
            }
        }

        let tca_reset_high = self.tca_reset_n.is_high();
        let dc_high = self.panel_io.dc.is_high();
        let bl_high = self.backlight.raw_level_high();
        let bl_pwm_pct = self.backlight.brightness_pct();
        let center_low = self.btn_center.is_low();
        let ctp_irq_low = self.ctp_irq.is_low();
        defmt::info!(
            "ui: display_diag gpio gpio1_tca_reset_high={=bool} gpio10_dc_high={=bool} gpio13_blk_high={=?} gpio13_blk_pwm_pct={=u8} gpio0_center_low={=bool} gpio14_ctp_irq_low={=bool} backlight_on={=bool}",
            tca_reset_high,
            dc_high,
            bl_high,
            bl_pwm_pct,
            center_low,
            ctp_irq_low,
            self.backlight.is_on()
        );
        esp_println::println!(
            "ui: display_diag gpio gpio1_tca_reset_high={} gpio10_dc_high={} gpio13_blk_high={:?} gpio13_blk_pwm_pct={} gpio0_center_low={} gpio14_ctp_irq_low={} backlight_on={}",
            tca_reset_high,
            dc_high,
            bl_high,
            bl_pwm_pct,
            center_low,
            ctp_irq_low,
            self.backlight.is_on()
        );

        match self.read_touch_diag_snapshot().await {
            Ok(diag) => {
                let (mapped_x, mapped_y) = match diag.mapped_point {
                    Some((x, y)) => (Some(x), Some(y)),
                    None => (None, None),
                };
                defmt::info!(
                    "ui: display_diag cst816d probe=ok gesture=0x{=u8:02x} fingers={=u8} raw_x={=u16} raw_y={=u16} mapped_x={=?} mapped_y={=?}",
                    diag.gesture,
                    diag.finger_count,
                    diag.raw_x,
                    diag.raw_y,
                    mapped_x,
                    mapped_y
                );
                let (mapped_present, mapped_x, mapped_y) = match diag.mapped_point {
                    Some((x, y)) => (true, x, y),
                    None => (false, 0, 0),
                };
                esp_println::println!(
                    "ui: display_diag cst816d probe=ok gesture=0x{:02x} fingers={} raw_x={} raw_y={} mapped_present={} mapped_x={} mapped_y={}",
                    diag.gesture,
                    diag.finger_count,
                    diag.raw_x,
                    diag.raw_y,
                    mapped_present,
                    mapped_x,
                    mapped_y
                );
            }
            Err(e) => {
                defmt::error!(
                    "ui: display_diag cst816d probe=err err={}",
                    i2c_error_kind(e)
                );
                esp_println::println!(
                    "ui: display_diag cst816d probe=err err={}",
                    i2c_error_kind(e)
                );
            }
        }
    }

    #[cfg(not(feature = "panel-async"))]
    fn read_tca_diag_snapshot(&mut self) -> Result<TcaDiagSnapshot, esp_hal::i2c::master::Error> {
        Ok(TcaDiagSnapshot {
            input: self.read_tca_reg(TCA_REG_INPUT)?,
            output: self.read_tca_reg(TCA_REG_OUTPUT)?,
            polarity: self.read_tca_reg(TCA_REG_POLARITY)?,
            config: self.read_tca_reg(TCA_REG_CONFIG)?,
        })
    }

    #[cfg(feature = "panel-async")]
    async fn read_tca_diag_snapshot(
        &mut self,
    ) -> Result<TcaDiagSnapshot, esp_hal::i2c::master::Error> {
        Ok(TcaDiagSnapshot {
            input: self.read_tca_reg(TCA_REG_INPUT).await?,
            output: self.read_tca_reg(TCA_REG_OUTPUT).await?,
            polarity: self.read_tca_reg(TCA_REG_POLARITY).await?,
            config: self.read_tca_reg(TCA_REG_CONFIG).await?,
        })
    }

    #[cfg(not(feature = "panel-async"))]
    fn read_tca_reg(&mut self, reg: u8) -> Result<u8, esp_hal::i2c::master::Error> {
        let mut buf = [0u8; 1];
        self.i2c.write_read(TCA6408A_ADDR, &[reg], &mut buf)?;
        Ok(buf[0])
    }

    #[cfg(feature = "panel-async")]
    async fn read_tca_reg(&mut self, reg: u8) -> Result<u8, esp_hal::i2c::master::Error> {
        let mut buf = [0u8; 1];
        self.i2c.write_read(TCA6408A_ADDR, &[reg], &mut buf).await?;
        Ok(buf[0])
    }

    /// Write one TCA6408A register.
    ///
    /// Every TCA access goes through this pair so the rest of the module never
    /// names the I2C flavour directly.
    #[cfg(not(feature = "panel-async"))]
    fn write_tca_reg(&mut self, reg: u8, value: u8) -> Result<(), esp_hal::i2c::master::Error> {
        self.i2c.write(TCA6408A_ADDR, &[reg, value])
    }

    #[cfg(feature = "panel-async")]
    async fn write_tca_reg(
        &mut self,
        reg: u8,
        value: u8,
    ) -> Result<(), esp_hal::i2c::master::Error> {
        self.i2c.write(TCA6408A_ADDR, &[reg, value]).await
    }

    /// Read the CST816D touch header.
    #[cfg(not(feature = "panel-async"))]
    fn read_touch_header(
        &mut self,
        header: &mut [u8; CST816D_TOUCH_REG_LEN],
    ) -> Result<(), esp_hal::i2c::master::Error> {
        self.i2c
            .write_read(CST816D_ADDR, &[CST816D_REG_GESTURE], header)
    }

    #[cfg(feature = "panel-async")]
    async fn read_touch_header(
        &mut self,
        header: &mut [u8; CST816D_TOUCH_REG_LEN],
    ) -> Result<(), esp_hal::i2c::master::Error> {
        self.i2c
            .write_read(CST816D_ADDR, &[CST816D_REG_GESTURE], header)
            .await
    }

    /// Read the TCA6408A input port.
    #[cfg(not(feature = "panel-async"))]
    fn read_tca_input(&mut self, input: &mut [u8; 1]) -> Result<(), esp_hal::i2c::master::Error> {
        self.i2c.write_read(TCA6408A_ADDR, &[TCA_REG_INPUT], input)
    }

    #[cfg(feature = "panel-async")]
    async fn read_tca_input(
        &mut self,
        input: &mut [u8; 1],
    ) -> Result<(), esp_hal::i2c::master::Error> {
        self.i2c
            .write_read(TCA6408A_ADDR, &[TCA_REG_INPUT], input)
            .await
    }

    #[cfg(not(feature = "panel-async"))]
    fn read_touch_diag_snapshot(
        &mut self,
    ) -> Result<Cst816dDiagSnapshot, esp_hal::i2c::master::Error> {
        let mut header = [0u8; CST816D_TOUCH_REG_LEN];
        self.read_touch_header(&mut header)?;
        Ok(Cst816dDiagSnapshot::from_sample(
            Self::touch_sample_from_header(header),
        ))
    }

    #[cfg(feature = "panel-async")]
    async fn read_touch_diag_snapshot(
        &mut self,
    ) -> Result<Cst816dDiagSnapshot, esp_hal::i2c::master::Error> {
        let mut header = [0u8; CST816D_TOUCH_REG_LEN];
        self.read_touch_header(&mut header).await?;
        Ok(Cst816dDiagSnapshot::from_sample(
            Self::touch_sample_from_header(header),
        ))
    }

    pub fn set_attention_hold(&mut self, hold: bool) {
        if self.attention_hold == hold {
            return;
        }
        self.attention_hold = hold;
        defmt::info!("ui: display attention_hold={=bool}", hold);
    }

    pub fn is_showing_self_check(&self) -> bool {
        self.ui_variant == SELF_CHECK_VARIANT
    }

    fn display_power_now_ms(&self) -> u64 {
        self.display_power_epoch.elapsed().as_millis() as u64
    }

    fn display_accepts_scene_updates(&self) -> bool {
        self.state == InitState::Ready
            && matches!(
                self.display_power.mode(),
                DisplayPowerMode::Awake | DisplayPowerMode::Dimmed
            )
    }

    #[cfg(not(feature = "panel-async"))]
    fn apply_display_power_command(
        &mut self,
        previous_mode: DisplayPowerMode,
        command: DisplayPowerCommand,
    ) -> Result<(), esp_hal::spi::Error> {
        match command {
            DisplayPowerCommand::None => {}
            DisplayPowerCommand::FullBrightness => {
                if previous_mode == DisplayPowerMode::Sleeping {
                    self.panel_io.wake_display()?;
                }
                self.set_display_brightness(
                    DISPLAY_BRIGHTNESS_FULL,
                    DISPLAY_CTRL_BRIGHTNESS_ON_BACKLIGHT_ON,
                )?;
                self.set_backlight_pct(BACKLIGHT_PWM_FULL_PCT);
                self.needs_redraw = true;
                defmt::info!("ui: display_power mode=awake");
            }
            DisplayPowerCommand::Dim => {
                self.set_display_brightness(
                    DISPLAY_BRIGHTNESS_DIM,
                    DISPLAY_CTRL_BRIGHTNESS_DIM_BACKLIGHT_ON,
                )?;
                self.set_backlight_pct(BACKLIGHT_PWM_DIM_PCT);
                defmt::info!(
                    "ui: display_power mode=dimmed brightness={=u8} ctrl=0x{=u8:x} backlight_pwm_pct={=u8}",
                    DISPLAY_BRIGHTNESS_DIM,
                    DISPLAY_CTRL_BRIGHTNESS_DIM_BACKLIGHT_ON,
                    BACKLIGHT_PWM_DIM_PCT
                );
            }
            DisplayPowerCommand::BacklightOff => {
                self.set_backlight_pct(0);
                self.needs_redraw = true;
                defmt::info!("ui: display_power mode=backlight_off");
            }
            DisplayPowerCommand::Sleep => {
                self.set_backlight_pct(0);
                self.panel_io.sleep_display()?;
                self.needs_redraw = true;
                defmt::info!("ui: display_power mode=sleeping");
            }
        }
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn apply_display_power_command(
        &mut self,
        previous_mode: DisplayPowerMode,
        command: DisplayPowerCommand,
    ) -> Result<(), esp_hal::spi::Error> {
        match command {
            DisplayPowerCommand::None => {}
            DisplayPowerCommand::FullBrightness => {
                if previous_mode == DisplayPowerMode::Sleeping {
                    self.panel_io.wake_display().await?;
                }
                self.set_display_brightness(
                    DISPLAY_BRIGHTNESS_FULL,
                    DISPLAY_CTRL_BRIGHTNESS_ON_BACKLIGHT_ON,
                )
                .await?;
                self.set_backlight_pct(BACKLIGHT_PWM_FULL_PCT);
                self.needs_redraw = true;
                defmt::info!("ui: display_power mode=awake");
            }
            DisplayPowerCommand::Dim => {
                self.set_display_brightness(
                    DISPLAY_BRIGHTNESS_DIM,
                    DISPLAY_CTRL_BRIGHTNESS_DIM_BACKLIGHT_ON,
                )
                .await?;
                self.set_backlight_pct(BACKLIGHT_PWM_DIM_PCT);
                defmt::info!(
                    "ui: display_power mode=dimmed brightness={=u8} ctrl=0x{=u8:x} backlight_pwm_pct={=u8}",
                    DISPLAY_BRIGHTNESS_DIM,
                    DISPLAY_CTRL_BRIGHTNESS_DIM_BACKLIGHT_ON,
                    BACKLIGHT_PWM_DIM_PCT
                );
            }
            DisplayPowerCommand::BacklightOff => {
                self.set_backlight_pct(0);
                self.needs_redraw = true;
                defmt::info!("ui: display_power mode=backlight_off");
            }
            DisplayPowerCommand::Sleep => {
                self.set_backlight_pct(0);
                self.panel_io.sleep_display().await?;
                self.needs_redraw = true;
                defmt::info!("ui: display_power mode=sleeping");
            }
        }
        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn set_display_brightness(&mut self, value: u8, ctrl: u8) -> Result<(), esp_hal::spi::Error> {
        self.panel_io.write_cmd(CMD_WRITE_CTRL_DISPLAY)?;
        self.panel_io.write_data(&[ctrl])?;
        self.panel_io.write_cmd(CMD_WRITE_DISPLAY_BRIGHTNESS)?;
        self.panel_io.write_data(&[value])
    }

    #[cfg(feature = "panel-async")]
    async fn set_display_brightness(
        &mut self,
        value: u8,
        ctrl: u8,
    ) -> Result<(), esp_hal::spi::Error> {
        self.panel_io.write_cmd(CMD_WRITE_CTRL_DISPLAY).await?;
        self.panel_io.write_data(&[ctrl]).await?;
        self.panel_io
            .write_cmd(CMD_WRITE_DISPLAY_BRIGHTNESS)
            .await?;
        self.panel_io.write_data(&[value]).await
    }

    pub fn update_self_check_snapshot(&mut self, snapshot: SelfCheckUiSnapshot) {
        let previous = self.self_check_snapshot;
        if previous == snapshot {
            return;
        }
        log_self_check_snapshot_transition(&previous, &snapshot);
        self.self_check_snapshot = snapshot;
        if let Some(result) = self.self_check_snapshot.bq40z50_uv_precharge_result {
            if matches!(
                self.self_check_overlay,
                SelfCheckOverlay::BmsLowVoltagePrechargeProgress
            ) {
                self.self_check_overlay = SelfCheckOverlay::BmsLowVoltagePrechargeResult(result);
                self.needs_redraw = true;
            }
        }
        if matches!(
            self.self_check_overlay,
            SelfCheckOverlay::BmsActivateConfirm
                | SelfCheckOverlay::BmsDischargeAuthorizeConfirm
                | SelfCheckOverlay::BmsLowVoltagePrechargeConfirm
        ) && front_panel_scene::bq40_recovery_overlay(&self.self_check_snapshot).is_none()
        {
            defmt::info!(
                "ui: bms recovery dialog auto_close reason=recovery_not_needed bq40_state={} last_result={}",
                self_check_comm_state_name(self.self_check_snapshot.bq40z50),
                bms_result_option_name(self.self_check_snapshot.bq40z50_last_result)
            );
            self.self_check_overlay = SelfCheckOverlay::None;
        }
        if self.ui_variant == DASHBOARD_VARIANT && !dashboard_allowed(&self.self_check_snapshot) {
            let previous_variant = self.ui_variant;
            self.ui_variant = SELF_CHECK_VARIANT;
            self.dashboard_status_dirty = false;
            self.self_check_overlay = SelfCheckOverlay::None;
            self.needs_redraw = true;
            defmt::warn!(
                "ui: page switch old={} new={} reason=dashboard_not_allowed",
                variant_name(previous_variant),
                variant_name(self.ui_variant)
            );
            esp_println::println!(
                "ui: page switch old={} new={} reason=dashboard_not_allowed",
                variant_name(previous_variant),
                variant_name(self.ui_variant)
            );
        }
        if self.ui_variant != SELF_CHECK_VARIANT {
            self.dashboard_status_dirty = true;
            return;
        }
        // Rendering is deferred to `tick`: this setter is also called from
        // synchronous probe callbacks that cannot await the panel bus.
        self.needs_redraw = true;
    }

    pub fn update_bms_activation_state(&mut self, state: BmsActivationState) {
        let previous = self.bms_activation_state;
        if previous == state {
            return;
        }
        self.bms_activation_state = state;
        if self.self_check_overlay == SelfCheckOverlay::ManualChargeLoopbackConfirm {
            self.needs_redraw = self.ui_variant == DASHBOARD_VARIANT;
            return;
        }
        if matches!(
            self.self_check_overlay,
            SelfCheckOverlay::BmsLowVoltagePrechargeConfirm
                | SelfCheckOverlay::BmsLowVoltagePrechargeProgress
                | SelfCheckOverlay::BmsLowVoltagePrechargeResult(..)
        ) {
            self.needs_redraw = self.ui_variant == SELF_CHECK_VARIANT;
            return;
        }
        let recovery_overlay = front_panel_scene::bq40_recovery_overlay(&self.self_check_snapshot);
        let overlay_allowed = self.ui_variant == SELF_CHECK_VARIANT
            && (recovery_overlay.is_some()
                || matches!(
                    self.self_check_overlay,
                    SelfCheckOverlay::BmsActivateConfirm
                        | SelfCheckOverlay::BmsActivateProgress
                        | SelfCheckOverlay::BmsDischargeAuthorizeConfirm
                        | SelfCheckOverlay::BmsDischargeAuthorizeProgress
                        | SelfCheckOverlay::BmsLowVoltagePrechargeConfirm
                        | SelfCheckOverlay::BmsLowVoltagePrechargeProgress
                        | SelfCheckOverlay::BmsLowVoltagePrechargeResult(..)
                        | SelfCheckOverlay::BmsActivateResult(..)
                ));
        self.self_check_overlay = if overlay_allowed {
            match state {
                BmsActivationState::Idle => SelfCheckOverlay::None,
                BmsActivationState::Pending => {
                    match current_recovery_overlay_action(self.self_check_overlay, recovery_overlay)
                    {
                        Some(BmsRecoveryUiAction::Activation) => {
                            SelfCheckOverlay::BmsActivateProgress
                        }
                        Some(BmsRecoveryUiAction::DischargeAuthorization) => {
                            SelfCheckOverlay::BmsDischargeAuthorizeProgress
                        }
                        Some(BmsRecoveryUiAction::LowVoltagePrecharge) => {
                            SelfCheckOverlay::BmsLowVoltagePrechargeProgress
                        }
                        None => SelfCheckOverlay::None,
                    }
                }
                BmsActivationState::Result(BmsResultKind::Success) => SelfCheckOverlay::None,
                BmsActivationState::Result(result) => SelfCheckOverlay::BmsActivateResult(result),
            }
        } else {
            SelfCheckOverlay::None
        };
        defmt::info!(
            "ui: bms activation state old={} new={} overlay={}",
            bms_activation_state_name(previous),
            bms_activation_state_name(state),
            overlay_name(self.self_check_overlay)
        );
        self.needs_redraw = self.ui_variant == SELF_CHECK_VARIANT;
    }

    fn dashboard_shell_state(&self) -> DashboardShellState {
        DashboardShellState {
            page: self.dashboard_page,
            dashboard_route: self.dashboard_route,
            home_focus: self.dashboard_home_focus,
            menu_selected: self.dashboard_menu_selected,
            menu_style: DashboardMenuStyle::default_preview(),
            beeper_prefs: self.beeper_prefs,
            dashboard_menu_offset_y: self.dashboard_menu_offset_y,
        }
    }

    pub fn update_active_alerts(&mut self, alerts: &ActiveAlerts, system_silent: bool) {
        let previous_items = self.alert_items;
        let previous_count = self.alert_count;
        self.alert_count = 0;
        alerts.for_each_active(system_silent, |alert| {
            if self.alert_count < ALERT_COUNT {
                self.alert_items[self.alert_count] = alert_preview_item(alert);
                self.alert_count += 1;
            }
        });
        self.alert_selected = self.alert_selected.min(self.alert_count.saturating_sub(1));
        if let AlertScreen::Detail(kind) = self.alert_screen {
            let current = self.alert_items[..self.alert_count]
                .iter()
                .copied()
                .find(|item| item.kind == kind);
            self.alert_detail = match (self.alert_detail, current) {
                // Continue updating the open detail while it refers to the same instance.
                (Some(previous), Some(item)) if previous.instance_id == item.instance_id => {
                    Some(item)
                }
                // A recurrence is a new instance. Keep the detail bound to the original event
                // and show its CLEARED state until the user leaves the detail screen.
                (Some(mut previous), Some(_) | None) => {
                    previous.cleared = true;
                    Some(previous)
                }
                (None, Some(item)) => Some(item),
                (None, None) => None,
            };
        }
        if previous_count != self.alert_count || previous_items != self.alert_items {
            self.needs_redraw = true;
        }
    }

    fn alert_indicator(&self) -> Option<AlertPreviewItem> {
        front_panel_scene::select_alert_preview_indicator(&self.alert_items[..self.alert_count])
    }

    fn set_dashboard_page(&mut self, page: DashboardPrimaryPage) {
        if self.dashboard_page == page {
            return;
        }
        self.note_interaction_feedback();
        let previous = self.dashboard_page;
        let target_offset_y = dashboard_menu_target_offset_y(page);
        self.dashboard_page = page;
        if dashboard_page_transition_is_animated(previous, page) {
            self.dashboard_menu_animation = Some(DashboardMenuAnimation {
                from_offset_y: self.dashboard_menu_offset_y,
                target_offset_y,
                step_index: 0,
            });
        } else {
            self.dashboard_menu_animation = None;
            self.dashboard_menu_offset_y = target_offset_y;
        }
        self.needs_redraw = true;
        defmt::info!(
            "ui: dashboard page old={} new={}",
            dashboard_page_name(previous),
            dashboard_page_name(page)
        );
        esp_println::println!(
            "ui: dashboard page old={} new={}",
            dashboard_page_name(previous),
            dashboard_page_name(page)
        );
    }

    fn set_dashboard_route(&mut self, route: DashboardRoute, source: &'static str) {
        if self.dashboard_route == route {
            return;
        }
        self.note_interaction_feedback();
        let previous = self.dashboard_route;
        self.dashboard_route = route;
        self.needs_redraw = true;
        defmt::info!(
            "ui: dashboard route old={} new={} source={}",
            dashboard_route_name(previous),
            dashboard_route_name(route),
            source
        );
        esp_println::println!(
            "ui: dashboard route old={} new={} source={}",
            dashboard_route_name(previous),
            dashboard_route_name(route),
            source
        );
    }

    fn set_dashboard_home_focus(&mut self, focus: DashboardHomeFocus) {
        if self.dashboard_home_focus == focus {
            return;
        }
        self.note_interaction_feedback();
        let previous = self.dashboard_home_focus;
        self.dashboard_home_focus = focus;
        self.needs_redraw = true;
        defmt::info!(
            "ui: dashboard focus old={} new={}",
            dashboard_home_focus_name(previous),
            dashboard_home_focus_name(focus)
        );
        esp_println::println!(
            "ui: dashboard focus old={} new={}",
            dashboard_home_focus_name(previous),
            dashboard_home_focus_name(focus)
        );
    }

    fn set_dashboard_menu_selected(&mut self, item: MenuItem) {
        if self.dashboard_menu_selected == item {
            return;
        }
        self.note_interaction_feedback();
        let previous = self.dashboard_menu_selected;
        self.dashboard_menu_selected = item;
        self.needs_redraw = true;
        defmt::info!(
            "ui: menu item old={} new={}",
            menu_item_name(previous),
            menu_item_name(item)
        );
        esp_println::println!(
            "ui: menu item old={} new={}",
            menu_item_name(previous),
            menu_item_name(item)
        );
    }

    #[cfg(not(feature = "panel-async"))]
    pub fn enter_dashboard(&mut self) {
        if self.firmware_safe_mode.is_some() {
            return;
        }
        if !dashboard_allowed(&self.self_check_snapshot) {
            defmt::warn!(
                "ui: enter_dashboard denied reason=dashboard_not_allowed mode={}",
                ups_mode_name(self.self_check_snapshot.mode)
            );
            esp_println::println!(
                "ui: enter_dashboard denied reason=dashboard_not_allowed mode={}",
                ups_mode_name(self.self_check_snapshot.mode)
            );
            return;
        }

        if !dashboard_enter_requires_variant_switch(self.ui_variant) {
            return;
        }

        let previous_variant = self.ui_variant;
        self.ui_variant = DASHBOARD_VARIANT;
        self.dashboard_page = DashboardPrimaryPage::DashboardHome;
        self.dashboard_route = DashboardRoute::Home;
        self.dashboard_home_focus = DashboardHomeFocus::Output;
        self.dashboard_menu_selected = MenuItem::Dashboard;
        self.dashboard_menu_offset_y = 0;
        self.dashboard_menu_animation = None;
        self.dashboard_status_dirty = false;
        self.next_dashboard_status_redraw_deadline =
            Instant::now() + DASHBOARD_STATUS_REDRAW_INTERVAL;
        self.next_dashboard_ambient_frame_deadline =
            Instant::now() + DASHBOARD_AMBIENT_ANIMATION_FRAME_INTERVAL;
        self.self_check_overlay = SelfCheckOverlay::None;
        self.needs_redraw = true;
        defmt::info!(
            "ui: page switch old={} new={}",
            variant_name(previous_variant),
            variant_name(self.ui_variant)
        );
        esp_println::println!(
            "ui: page switch old={} new={}",
            variant_name(previous_variant),
            variant_name(self.ui_variant)
        );

        if !self.display_accepts_scene_updates() {
            return;
        }

        let current_inputs = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        if let Err(e) = self.render_with_log(current_inputs, UiLifecycleEvent::EnterDashboard) {
            defmt::error!("ui: render dashboard failed err={=?}", e);
            self.needs_redraw = true;
        } else {
            self.last_inputs = Some(current_inputs);
            self.needs_redraw = false;
        }
    }

    #[cfg(feature = "panel-async")]
    pub async fn enter_dashboard(&mut self) {
        if self.firmware_safe_mode.is_some() {
            return;
        }
        if !dashboard_allowed(&self.self_check_snapshot) {
            defmt::warn!(
                "ui: enter_dashboard denied reason=dashboard_not_allowed mode={}",
                ups_mode_name(self.self_check_snapshot.mode)
            );
            esp_println::println!(
                "ui: enter_dashboard denied reason=dashboard_not_allowed mode={}",
                ups_mode_name(self.self_check_snapshot.mode)
            );
            return;
        }

        if !dashboard_enter_requires_variant_switch(self.ui_variant) {
            return;
        }

        let previous_variant = self.ui_variant;
        self.ui_variant = DASHBOARD_VARIANT;
        self.dashboard_page = DashboardPrimaryPage::DashboardHome;
        self.dashboard_route = DashboardRoute::Home;
        self.dashboard_home_focus = DashboardHomeFocus::Output;
        self.dashboard_menu_selected = MenuItem::Dashboard;
        self.dashboard_menu_offset_y = 0;
        self.dashboard_menu_animation = None;
        self.dashboard_status_dirty = false;
        self.next_dashboard_status_redraw_deadline =
            Instant::now() + DASHBOARD_STATUS_REDRAW_INTERVAL;
        self.next_dashboard_ambient_frame_deadline =
            Instant::now() + DASHBOARD_AMBIENT_ANIMATION_FRAME_INTERVAL;
        self.self_check_overlay = SelfCheckOverlay::None;
        self.needs_redraw = true;
        defmt::info!(
            "ui: page switch old={} new={}",
            variant_name(previous_variant),
            variant_name(self.ui_variant)
        );
        esp_println::println!(
            "ui: page switch old={} new={}",
            variant_name(previous_variant),
            variant_name(self.ui_variant)
        );

        if !self.display_accepts_scene_updates() {
            return;
        }

        let current_inputs = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        if let Err(e) = self
            .render_with_log(current_inputs, UiLifecycleEvent::EnterDashboard)
            .await
        {
            defmt::error!("ui: render dashboard failed err={=?}", e);
            self.needs_redraw = true;
        } else {
            self.last_inputs = Some(current_inputs);
            self.needs_redraw = false;
        }
    }

    pub fn set_beeper_prefs(&mut self, prefs: BeeperPrefs) {
        if self.beeper_prefs == prefs {
            return;
        }
        self.beeper_prefs = prefs;
        self.needs_redraw = true;
    }

    pub fn note_interaction_feedback(&mut self) {
        self.pending_interaction_feedback = true;
    }

    pub fn take_interaction_feedback(&mut self) -> bool {
        let pending = self.pending_interaction_feedback;
        self.pending_interaction_feedback = false;
        pending
    }

    fn update_dashboard_menu_animation(&mut self) -> bool {
        let Some(animation) = self.dashboard_menu_animation.as_mut() else {
            return false;
        };
        animation.step_index = animation
            .step_index
            .saturating_add(1)
            .min(DASHBOARD_MENU_ANIMATION_STEPS);
        let from_offset_y = animation.from_offset_y;
        let target_offset_y = animation.target_offset_y;
        let step_index = animation.step_index;
        let delta = i32::from(target_offset_y - from_offset_y);
        let next_offset = i32::from(from_offset_y)
            + (delta * i32::from(step_index) / i32::from(DASHBOARD_MENU_ANIMATION_STEPS.max(1)));
        self.dashboard_menu_offset_y = next_offset as i16;
        if step_index >= DASHBOARD_MENU_ANIMATION_STEPS {
            self.dashboard_menu_offset_y = target_offset_y;
            self.dashboard_menu_animation = None;
        }
        true
    }

    #[cfg(not(feature = "panel-async"))]
    pub fn tick(&mut self) -> Option<UiAction> {
        let now = Instant::now();
        self.maybe_log_ui_liveness(now, "tick_entry");
        if self.state != InitState::Ready {
            if now >= self.next_reinit_retry_at {
                defmt::warn!("ui: display_reinit auto_retry");
                self.next_reinit_retry_at = now + DISPLAY_REINIT_RETRY_INTERVAL;
                if self.reinitialize_display_path("auto_retry").is_ok() {
                    let snapshot = match self.read_inputs() {
                        Ok(snapshot) => {
                            self.last_inputs = Some(snapshot);
                            snapshot
                        }
                        Err(e) => {
                            defmt::error!(
                                "ui: read input state failed after auto_retry err={}",
                                i2c_error_kind(e)
                            );
                            let idle = InputSnapshot::idle();
                            self.last_inputs = Some(idle);
                            idle
                        }
                    };
                    if let Err(e) = self.render_with_log(snapshot, UiLifecycleEvent::AutoRetry) {
                        defmt::error!("ui: render after auto_retry failed err={=?}", e);
                        self.needs_redraw = true;
                    } else {
                        self.needs_redraw = false;
                    }
                }
            }
            return None;
        }

        if now < self.next_frame_deadline {
            return None;
        }
        let frame_interval = if self.dashboard_menu_animation.is_some() {
            DASHBOARD_MENU_ANIMATION_FRAME_INTERVAL
        } else {
            FRAME_INTERVAL
        };
        self.next_frame_deadline = now + frame_interval;
        if let Some((reset_cause, abnormal_boots)) = self.firmware_safe_mode {
            let variant = self.ui_variant;
            if let Err(err) = self.render_scene(|painter| {
                front_panel_scene::render_firmware_safe_mode(
                    painter,
                    variant,
                    reset_cause,
                    abnormal_boots,
                )
            }) {
                defmt::error!("ui: safe-mode render failed err={=?}", err);
            }
            return None;
        }

        let mut ui_action = None;
        match self.read_inputs() {
            Ok(snapshot) => {
                let previous_inputs = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
                let previous_power_mode = self.display_power.mode();
                let power_command = self.display_power.step(
                    self.display_power_now_ms(),
                    front_panel_input_is_new_activity(previous_inputs, snapshot),
                    self.attention_hold,
                );
                self.publish_runtime_snapshot();
                if let Err(e) = self.apply_display_power_command(previous_power_mode, power_command)
                {
                    defmt::error!("ui: display_power apply failed err={=?}", e);
                    self.needs_redraw = true;
                }

                if power_command == DisplayPowerCommand::FullBrightness
                    && previous_power_mode != DisplayPowerMode::Awake
                {
                    if self.display_accepts_scene_updates() {
                        if let Err(e) = self.render_with_log(snapshot, UiLifecycleEvent::WakeRedraw)
                        {
                            defmt::error!("ui: wake redraw failed err={=?}", e);
                            self.needs_redraw = true;
                        } else {
                            self.needs_redraw = false;
                        }
                    }
                    self.last_inputs = Some(snapshot);
                    return None;
                }

                if !self.display_accepts_scene_updates() {
                    self.last_inputs = Some(snapshot);
                    return None;
                }

                if self.ui_variant == SELF_CHECK_VARIANT {
                    ui_action = self.process_bms_activation_button_action(snapshot);
                    if ui_action.is_none() {
                        ui_action = self.process_touch_action(snapshot);
                    }
                } else {
                    ui_action = self.process_dashboard_button_action(snapshot);
                    if ui_action.is_none() {
                        ui_action = self.process_dashboard_gesture_action(snapshot);
                    }
                    if ui_action.is_none() {
                        ui_action = self.process_dashboard_touch_action(snapshot);
                    }
                }
                if self.maybe_trigger_center_long_press(snapshot) {
                    self.last_inputs = Some(snapshot);
                    return ui_action;
                }
                let inputs_changed = self.last_inputs != Some(snapshot);
                if self.dashboard_menu_animation.is_some() {
                    self.next_frame_deadline = now + DASHBOARD_MENU_ANIMATION_FRAME_INTERVAL;
                }
                let menu_animation_active = self.update_dashboard_menu_animation();
                let dashboard_status_redraw_due = self.ui_variant == DASHBOARD_VARIANT
                    && self.dashboard_status_dirty
                    && now >= self.next_dashboard_status_redraw_deadline;
                let dashboard_ambient_frame_due = self.ui_variant == DASHBOARD_VARIANT
                    && self.dashboard_page == DashboardPrimaryPage::DashboardHome
                    && dashboard_uses_frame_animation(
                        self.ui_variant,
                        self.dashboard_route,
                        &self.self_check_snapshot,
                    )
                    && now >= self.next_dashboard_ambient_frame_deadline;
                let audible_alert_frame_due = self.ui_variant == DASHBOARD_VARIANT
                    && self.dashboard_page == DashboardPrimaryPage::DashboardHome
                    && self.dashboard_route == DashboardRoute::Home
                    && self
                        .alert_indicator()
                        .is_some_and(|alert| alert.sound == AlertPreviewSoundState::Audible)
                    && now >= self.next_dashboard_ambient_frame_deadline;
                let should_render = self.needs_redraw
                    || menu_animation_active
                    || dashboard_status_redraw_due
                    || dashboard_ambient_frame_due
                    || audible_alert_frame_due
                    || (self.ui_variant == SELF_CHECK_VARIANT && inputs_changed);
                if should_render {
                    self.last_render_reason = if self.needs_redraw {
                        "needs_redraw"
                    } else if menu_animation_active {
                        "menu_animation"
                    } else if dashboard_status_redraw_due {
                        "dashboard_status"
                    } else if dashboard_ambient_frame_due {
                        "dashboard_ambient"
                    } else if audible_alert_frame_due {
                        "alert_ambient"
                    } else {
                        "inputs_changed"
                    };
                    if let Err(e) = self.render_with_log(snapshot, UiLifecycleEvent::RuntimeTick) {
                        defmt::error!("ui: update input state failed err={=?}", e);
                        self.needs_redraw = true;
                    } else {
                        self.needs_redraw = false;
                        self.publish_runtime_snapshot();
                        if self.ui_variant == DASHBOARD_VARIANT && self.dashboard_status_dirty {
                            self.dashboard_status_dirty = false;
                            self.next_dashboard_status_redraw_deadline =
                                now + DASHBOARD_STATUS_REDRAW_INTERVAL;
                        }
                        if dashboard_ambient_frame_due || audible_alert_frame_due {
                            self.next_dashboard_ambient_frame_deadline =
                                now + DASHBOARD_AMBIENT_ANIMATION_FRAME_INTERVAL;
                        }
                    }
                }
                self.last_inputs = Some(snapshot);
            }
            Err(e) => {
                defmt::error!("ui: poll input state failed err={}", i2c_error_kind(e));
            }
        }

        ui_action
    }

    #[cfg(feature = "panel-async")]
    pub async fn tick(&mut self) -> Option<UiAction> {
        let now = Instant::now();
        self.maybe_log_ui_liveness(now, "tick_entry");
        if self.state != InitState::Ready {
            if now >= self.next_reinit_retry_at {
                defmt::warn!("ui: display_reinit auto_retry");
                self.next_reinit_retry_at = now + DISPLAY_REINIT_RETRY_INTERVAL;
                if self.reinitialize_display_path("auto_retry").await.is_ok() {
                    let snapshot = match self.read_inputs().await {
                        Ok(snapshot) => {
                            self.last_inputs = Some(snapshot);
                            snapshot
                        }
                        Err(e) => {
                            defmt::error!(
                                "ui: read input state failed after auto_retry err={}",
                                i2c_error_kind(e)
                            );
                            let idle = InputSnapshot::idle();
                            self.last_inputs = Some(idle);
                            idle
                        }
                    };
                    if let Err(e) = self
                        .render_with_log(snapshot, UiLifecycleEvent::AutoRetry)
                        .await
                    {
                        defmt::error!("ui: render after auto_retry failed err={=?}", e);
                        self.needs_redraw = true;
                    } else {
                        self.needs_redraw = false;
                    }
                }
            }
            return None;
        }

        if now < self.next_frame_deadline {
            return None;
        }
        let frame_interval = if self.dashboard_menu_animation.is_some() {
            DASHBOARD_MENU_ANIMATION_FRAME_INTERVAL
        } else {
            FRAME_INTERVAL
        };
        self.next_frame_deadline = now + frame_interval;
        if let Some((reset_cause, abnormal_boots)) = self.firmware_safe_mode {
            let variant = self.ui_variant;
            if let Err(err) = self
                .render_scene(|painter| {
                    front_panel_scene::render_firmware_safe_mode(
                        painter,
                        variant,
                        reset_cause,
                        abnormal_boots,
                    )
                })
                .await
            {
                defmt::error!("ui: safe-mode render failed err={=?}", err);
            }
            return None;
        }

        let mut ui_action = None;
        match self.read_inputs().await {
            Ok(snapshot) => {
                let previous_inputs = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
                let previous_power_mode = self.display_power.mode();
                let power_command = self.display_power.step(
                    self.display_power_now_ms(),
                    front_panel_input_is_new_activity(previous_inputs, snapshot),
                    self.attention_hold,
                );
                self.publish_runtime_snapshot();
                if let Err(e) = self
                    .apply_display_power_command(previous_power_mode, power_command)
                    .await
                {
                    defmt::error!("ui: display_power apply failed err={=?}", e);
                    self.needs_redraw = true;
                }

                if power_command == DisplayPowerCommand::FullBrightness
                    && previous_power_mode != DisplayPowerMode::Awake
                {
                    if self.display_accepts_scene_updates() {
                        if let Err(e) = self
                            .render_with_log(snapshot, UiLifecycleEvent::WakeRedraw)
                            .await
                        {
                            defmt::error!("ui: wake redraw failed err={=?}", e);
                            self.needs_redraw = true;
                        } else {
                            self.needs_redraw = false;
                        }
                    }
                    self.last_inputs = Some(snapshot);
                    return None;
                }

                if !self.display_accepts_scene_updates() {
                    self.last_inputs = Some(snapshot);
                    return None;
                }

                if self.ui_variant == SELF_CHECK_VARIANT {
                    ui_action = self.process_bms_activation_button_action(snapshot);
                    if ui_action.is_none() {
                        ui_action = self.process_touch_action(snapshot);
                    }
                } else {
                    ui_action = self.process_dashboard_button_action(snapshot);
                    if ui_action.is_none() {
                        ui_action = self.process_dashboard_gesture_action(snapshot);
                    }
                    if ui_action.is_none() {
                        ui_action = self.process_dashboard_touch_action(snapshot);
                    }
                }
                if self.maybe_trigger_center_long_press(snapshot).await {
                    self.last_inputs = Some(snapshot);
                    return ui_action;
                }
                let inputs_changed = self.last_inputs != Some(snapshot);
                if self.dashboard_menu_animation.is_some() {
                    self.next_frame_deadline = now + DASHBOARD_MENU_ANIMATION_FRAME_INTERVAL;
                }
                let menu_animation_active = self.update_dashboard_menu_animation();
                let dashboard_status_redraw_due = self.ui_variant == DASHBOARD_VARIANT
                    && self.dashboard_status_dirty
                    && now >= self.next_dashboard_status_redraw_deadline;
                let dashboard_ambient_frame_due = self.ui_variant == DASHBOARD_VARIANT
                    && self.dashboard_page == DashboardPrimaryPage::DashboardHome
                    && dashboard_uses_frame_animation(
                        self.ui_variant,
                        self.dashboard_route,
                        &self.self_check_snapshot,
                    )
                    && now >= self.next_dashboard_ambient_frame_deadline;
                let audible_alert_frame_due = self.ui_variant == DASHBOARD_VARIANT
                    && self.dashboard_page == DashboardPrimaryPage::DashboardHome
                    && self.dashboard_route == DashboardRoute::Home
                    && self
                        .alert_indicator()
                        .is_some_and(|alert| alert.sound == AlertPreviewSoundState::Audible)
                    && now >= self.next_dashboard_ambient_frame_deadline;
                let should_render = self.needs_redraw
                    || menu_animation_active
                    || dashboard_status_redraw_due
                    || dashboard_ambient_frame_due
                    || audible_alert_frame_due
                    || (self.ui_variant == SELF_CHECK_VARIANT && inputs_changed);
                if should_render {
                    self.last_render_reason = if self.needs_redraw {
                        "needs_redraw"
                    } else if menu_animation_active {
                        "menu_animation"
                    } else if dashboard_status_redraw_due {
                        "dashboard_status"
                    } else if dashboard_ambient_frame_due {
                        "dashboard_ambient"
                    } else if audible_alert_frame_due {
                        "alert_ambient"
                    } else {
                        "inputs_changed"
                    };
                    if let Err(e) = self
                        .render_with_log(snapshot, UiLifecycleEvent::RuntimeTick)
                        .await
                    {
                        defmt::error!("ui: update input state failed err={=?}", e);
                        self.needs_redraw = true;
                    } else {
                        self.needs_redraw = false;
                        self.publish_runtime_snapshot();
                        if self.ui_variant == DASHBOARD_VARIANT && self.dashboard_status_dirty {
                            self.dashboard_status_dirty = false;
                            self.next_dashboard_status_redraw_deadline =
                                now + DASHBOARD_STATUS_REDRAW_INTERVAL;
                        }
                        if dashboard_ambient_frame_due || audible_alert_frame_due {
                            self.next_dashboard_ambient_frame_deadline =
                                now + DASHBOARD_AMBIENT_ANIMATION_FRAME_INTERVAL;
                        }
                    }
                }
                self.last_inputs = Some(snapshot);
            }
            Err(e) => {
                defmt::error!("ui: poll input state failed err={}", i2c_error_kind(e));
            }
        }

        ui_action
    }

    fn process_bms_activation_button_action(
        &mut self,
        snapshot: InputSnapshot,
    ) -> Option<UiAction> {
        let prev = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        let left_edge = snapshot.left && !prev.left;
        let right_edge = snapshot.right && !prev.right;
        let center_edge = snapshot.center && !prev.center;

        if matches!(
            self.self_check_overlay,
            SelfCheckOverlay::BmsActivateResult(..)
                | SelfCheckOverlay::BmsLowVoltagePrechargeResult(..)
                | SelfCheckOverlay::HardwareIssue(..)
        ) {
            if left_edge || right_edge || center_edge {
                let was_result = matches!(
                    self.self_check_overlay,
                    SelfCheckOverlay::BmsActivateResult(..)
                );
                self.self_check_overlay = SelfCheckOverlay::None;
                self.note_interaction_feedback();
                self.needs_redraw = true;
                defmt::info!("ui: self-check dialog close via key");
                if was_result {
                    return Some(UiAction::ClearBmsActivationResult);
                }
            }
            return None;
        }

        match self.self_check_overlay {
            SelfCheckOverlay::None => {
                if (left_edge || center_edge)
                    && self.bms_activation_state != BmsActivationState::Pending
                {
                    if let Some(recovery_overlay) =
                        front_panel_scene::bq40_recovery_overlay(&self.self_check_snapshot)
                    {
                        self.self_check_overlay = recovery_overlay;
                        self.note_interaction_feedback();
                        self.needs_redraw = true;
                        defmt::info!("ui: bms recovery dialog open via key");
                    } else if let Some(result_overlay) =
                        front_panel_scene::bq40_result_overlay(&self.self_check_snapshot)
                    {
                        self.self_check_overlay = result_overlay;
                        self.note_interaction_feedback();
                        self.needs_redraw = true;
                        defmt::info!("ui: bms result dialog reopen via key");
                    } else if let Some(result_overlay) =
                        front_panel_scene::bq40_uv_precharge_result_overlay(
                            &self.self_check_snapshot,
                        )
                    {
                        self.self_check_overlay = result_overlay;
                        self.note_interaction_feedback();
                        self.needs_redraw = true;
                        defmt::info!("ui: uv precharge result dialog reopen via key");
                    }
                }
            }
            SelfCheckOverlay::ManualChargeLoopbackConfirm => {}
            SelfCheckOverlay::BmsActivateConfirm
            | SelfCheckOverlay::BmsDischargeAuthorizeConfirm
            | SelfCheckOverlay::BmsLowVoltagePrechargeConfirm => {
                if right_edge {
                    self.self_check_overlay = SelfCheckOverlay::None;
                    self.note_interaction_feedback();
                    self.needs_redraw = true;
                    defmt::info!("ui: bms recovery dialog cancel via key");
                } else if left_edge || center_edge {
                    let action = match self.self_check_overlay {
                        SelfCheckOverlay::BmsActivateConfirm => BmsRecoveryUiAction::Activation,
                        SelfCheckOverlay::BmsDischargeAuthorizeConfirm => {
                            BmsRecoveryUiAction::DischargeAuthorization
                        }
                        SelfCheckOverlay::BmsLowVoltagePrechargeConfirm => {
                            BmsRecoveryUiAction::LowVoltagePrecharge
                        }
                        _ => unreachable!(),
                    };
                    self.self_check_overlay = match action {
                        BmsRecoveryUiAction::Activation => SelfCheckOverlay::BmsActivateProgress,
                        BmsRecoveryUiAction::DischargeAuthorization => {
                            SelfCheckOverlay::BmsDischargeAuthorizeProgress
                        }
                        BmsRecoveryUiAction::LowVoltagePrecharge => {
                            SelfCheckOverlay::BmsLowVoltagePrechargeProgress
                        }
                    };
                    self.note_interaction_feedback();
                    self.needs_redraw = true;
                    defmt::info!(
                        "ui: bms recovery request via key action={}",
                        bms_recovery_ui_action_name(action)
                    );
                    return Some(UiAction::RequestBmsRecovery(action));
                }
            }
            SelfCheckOverlay::BmsActivateProgress
            | SelfCheckOverlay::BmsDischargeAuthorizeProgress
            | SelfCheckOverlay::BmsLowVoltagePrechargeProgress => {}
            SelfCheckOverlay::BmsActivateResult(..)
            | SelfCheckOverlay::BmsLowVoltagePrechargeResult(..)
            | SelfCheckOverlay::HardwareIssue(..) => {}
        }

        None
    }

    #[allow(dead_code)]
    pub fn is_ready(&self) -> bool {
        self.state == InitState::Ready
    }

    #[cfg(not(feature = "panel-async"))]
    #[allow(dead_code)]
    pub fn render_display_diagnostic(&mut self, heartbeat_on: bool) {
        if self.state != InitState::Ready {
            return;
        }
        let meta = front_panel_scene::DisplayDiagnosticMeta {
            orientation_label: orientation_label(PANEL_ORIENTATION),
            color_order_label: if PANEL_RGB_ORDER {
                "COLOR ORDER: RGB565"
            } else {
                "COLOR ORDER: BGR565"
            },
            heartbeat_on,
        };
        self.last_render_reason = "display_diagnostic";
        if let Err(e) = self
            .render_scene(|painter| front_panel_scene::render_display_diagnostic(painter, &meta))
        {
            defmt::error!("ui: render display diag failed err={=?}", e);
        }
    }

    #[cfg(feature = "panel-async")]
    #[allow(dead_code)]
    pub async fn render_display_diagnostic(&mut self, heartbeat_on: bool) {
        if self.state != InitState::Ready {
            return;
        }
        let meta = front_panel_scene::DisplayDiagnosticMeta {
            orientation_label: orientation_label(PANEL_ORIENTATION),
            color_order_label: if PANEL_RGB_ORDER {
                "COLOR ORDER: RGB565"
            } else {
                "COLOR ORDER: BGR565"
            },
            heartbeat_on,
        };
        self.last_render_reason = "display_diagnostic";
        if let Err(e) = self
            .render_scene(|painter| front_panel_scene::render_display_diagnostic(painter, &meta))
            .await
        {
            defmt::error!("ui: render display diag failed err={=?}", e);
        }
    }

    #[cfg(not(feature = "panel-async"))]
    fn render_boot_confirmation_splash(&mut self) {
        let meta = front_panel_scene::DisplayDiagnosticMeta {
            orientation_label: "BOOT CHECK 320x172",
            color_order_label: "BACKLIGHT + SPI + TCA",
            heartbeat_on: true,
        };
        if let Err(e) = self
            .render_scene(|painter| front_panel_scene::render_display_diagnostic(painter, &meta))
        {
            defmt::error!("ui: render boot splash failed err={=?}", e);
        } else {
            esp_println::println!("ui: boot splash rendered");
        }
    }

    #[cfg(feature = "panel-async")]
    async fn render_boot_confirmation_splash(&mut self) {
        let meta = front_panel_scene::DisplayDiagnosticMeta {
            orientation_label: "BOOT CHECK 320x172",
            color_order_label: "BACKLIGHT + SPI + TCA",
            heartbeat_on: true,
        };
        if let Err(e) = self
            .render_scene(|painter| front_panel_scene::render_display_diagnostic(painter, &meta))
            .await
        {
            defmt::error!("ui: render boot splash failed err={=?}", e);
        } else {
            esp_println::println!("ui: boot splash rendered");
        }
    }

    #[allow(dead_code)]
    #[cfg(not(feature = "panel-async"))]
    pub fn render_test_navigation(
        &mut self,
        selected: TestFunctionUi,
        default_test: Option<TestFunctionUi>,
    ) {
        if self.state != InitState::Ready {
            return;
        }
        if let Err(e) = self.render_scene(|painter| {
            front_panel_scene::render_test_navigation(painter, selected, default_test)
        }) {
            defmt::error!("ui: render test navigation failed err={=?}", e);
        }
    }

    #[allow(dead_code)]
    #[cfg(not(feature = "panel-async"))]
    pub fn render_test_screen_static(&mut self, back_enabled: bool) {
        if self.state != InitState::Ready {
            return;
        }
        let color_order_label = if PANEL_RGB_ORDER {
            "COLOR ORDER: RGB565"
        } else {
            "COLOR ORDER: BGR565"
        };
        if let Err(e) = self.render_scene(|painter| {
            front_panel_scene::render_test_screen_static(painter, back_enabled, color_order_label)
        }) {
            defmt::error!("ui: render screen static test failed err={=?}", e);
        }
    }

    #[allow(dead_code)]
    #[cfg(not(feature = "panel-async"))]
    pub fn render_test_audio_playback(&mut self, back_enabled: bool, state: AudioTestUiState) {
        if self.state != InitState::Ready {
            return;
        }
        if let Err(e) = self.render_scene(|painter| {
            front_panel_scene::render_test_audio_playback(painter, back_enabled, state)
        }) {
            defmt::error!("ui: render audio playback test failed err={=?}", e);
        }
    }

    #[allow(dead_code)]
    #[cfg(not(feature = "panel-async"))]
    pub fn render_tps_test_status(&mut self, snapshot: TpsTestUiSnapshot) {
        if self.state != InitState::Ready {
            return;
        }

        let model = UiModel {
            mode: UpsMode::Standby,
            focus: UiFocus::Idle,
            touch_irq: false,
            frame_no: self.frame_no,
        };
        if let Err(e) = self.render_scene(|painter| {
            front_panel_scene::render_tps_test_status(painter, &model, DASHBOARD_VARIANT, &snapshot)
        }) {
            defmt::error!("ui: render tps test status failed err={=?}", e);
        }
    }

    #[allow(dead_code)]
    #[cfg(not(feature = "panel-async"))]
    pub fn poll_test_input_event(&mut self) -> Option<TestInputEvent> {
        if self.state != InitState::Ready {
            return None;
        }

        let snapshot = match self.read_inputs() {
            Ok(v) => v,
            Err(e) => {
                defmt::error!("ui: test input read failed err={}", i2c_error_kind(e));
                return None;
            }
        };
        let prev = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        let mut event = None;
        let mut next_snapshot = snapshot;

        if snapshot.center && !prev.center {
            event = Some(TestInputEvent::Center);
        } else if snapshot.up && !prev.up {
            event = Some(TestInputEvent::Up);
        } else if snapshot.down && !prev.down {
            event = Some(TestInputEvent::Down);
        } else if snapshot.left && !prev.left {
            event = Some(TestInputEvent::Left);
        } else if snapshot.right && !prev.right {
            event = Some(TestInputEvent::Right);
        } else if let Some((x, y)) = snapshot.touch_point {
            let mut emitted = false;
            if let Some((_, prev_y)) = self.last_test_touch_point {
                let dy = y as i16 - prev_y as i16;
                if dy != 0 {
                    event = Some(TestInputEvent::TouchDrag { x, y, dy });
                    emitted = true;
                }
            }
            if !emitted && snapshot.touch && !prev.touch {
                event = Some(TestInputEvent::Touch { x, y });
            }
            self.last_test_touch_point = Some((x, y));
        } else {
            if !snapshot.touch && prev.touch {
                if let Some((x, y)) = self.last_test_touch_point.or(prev.touch_point) {
                    event = Some(TestInputEvent::TouchRelease { x, y });
                }
            } else if snapshot.touch && !prev.touch {
                // Keep touch edge pending until we have a usable coordinate sample.
                next_snapshot.touch = false;
                next_snapshot.touch_point = None;
            }
            self.last_test_touch_point = None;
        }

        self.last_inputs = Some(next_snapshot);
        event
    }

    #[cfg(feature = "panel-async")]
    pub async fn poll_test_input_event(&mut self) -> Option<TestInputEvent> {
        if self.state != InitState::Ready {
            return None;
        }

        let snapshot = match self.read_inputs().await {
            Ok(v) => v,
            Err(e) => {
                defmt::error!("ui: test input read failed err={}", i2c_error_kind(e));
                return None;
            }
        };
        let prev = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        let mut event = None;
        let mut next_snapshot = snapshot;

        if snapshot.center && !prev.center {
            event = Some(TestInputEvent::Center);
        } else if snapshot.up && !prev.up {
            event = Some(TestInputEvent::Up);
        } else if snapshot.down && !prev.down {
            event = Some(TestInputEvent::Down);
        } else if snapshot.left && !prev.left {
            event = Some(TestInputEvent::Left);
        } else if snapshot.right && !prev.right {
            event = Some(TestInputEvent::Right);
        } else if let Some((x, y)) = snapshot.touch_point {
            let mut emitted = false;
            if let Some((_, prev_y)) = self.last_test_touch_point {
                let dy = y as i16 - prev_y as i16;
                if dy != 0 {
                    event = Some(TestInputEvent::TouchDrag { x, y, dy });
                    emitted = true;
                }
            }
            if !emitted && snapshot.touch && !prev.touch {
                event = Some(TestInputEvent::Touch { x, y });
            }
            self.last_test_touch_point = Some((x, y));
        } else {
            if !snapshot.touch && prev.touch {
                if let Some((x, y)) = self.last_test_touch_point.or(prev.touch_point) {
                    event = Some(TestInputEvent::TouchRelease { x, y });
                }
            } else if snapshot.touch && !prev.touch {
                // Keep touch edge pending until we have a usable coordinate sample.
                next_snapshot.touch = false;
                next_snapshot.touch_point = None;
            }
            self.last_test_touch_point = None;
        }

        self.last_inputs = Some(next_snapshot);
        event
    }

    fn configure_backlight(&mut self) {
        self.backlight.configure();
        self.set_backlight_pct(0);
    }

    fn configure_tca_reset(&mut self) {
        self.tca_reset_n.apply_output_config(
            &OutputConfig::default()
                .with_drive_mode(DriveMode::PushPull)
                .with_pull(Pull::Up),
        );
        self.tca_reset_n.set_input_enable(true);
        self.tca_reset_n.set_high();
        self.tca_reset_n.set_output_enable(true);
    }

    #[cfg(not(feature = "panel-async"))]
    fn pulse_tca_reset(&mut self, hold: Duration) {
        self.tca_reset_n.set_low();
        busy_wait(hold);
        self.tca_reset_n.set_high();
        busy_wait(Duration::from_millis(2));
    }

    #[cfg(feature = "panel-async")]
    async fn pulse_tca_reset(&mut self, hold: Duration) {
        self.tca_reset_n.set_low();
        delay_for(hold).await;
        self.tca_reset_n.set_high();
        delay_for(Duration::from_millis(2)).await;
    }

    fn set_backlight(&mut self, on: bool) {
        self.set_backlight_pct(if on { BACKLIGHT_PWM_FULL_PCT } else { 0 });
    }

    fn set_backlight_pct(&mut self, pct: u8) {
        self.backlight.set_brightness_pct(pct);
    }

    #[cfg(not(feature = "panel-async"))]
    fn tca_init(&mut self) -> Result<(), esp_hal::i2c::master::Error> {
        self.write_tca_reg(TCA_REG_POLARITY, 0x00)?;

        self.tca_output = 0;
        self.tca_output |= 1 << TCA_BIT_CS;
        self.tca_output &= !(1 << TCA_BIT_RES);
        self.tca_output &= !(1 << TCA_BIT_TP_RESET);
        self.write_tca_reg(TCA_REG_OUTPUT, self.tca_output)?;

        // P0..P4 inputs; P5..P7 outputs.
        self.write_tca_reg(TCA_REG_CONFIG, 0x1F)?;

        let mut inb = [0u8; 1];
        let _ = self.read_tca_input(&mut inb);

        self.log_tca_state("init");
        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn tca_set_cs_enabled(&mut self, enabled: bool) -> Result<(), esp_hal::i2c::master::Error> {
        if enabled {
            self.tca_output &= !(1 << TCA_BIT_CS);
        } else {
            self.tca_output |= 1 << TCA_BIT_CS;
        }
        self.write_tca_reg(TCA_REG_OUTPUT, self.tca_output)?;
        self.log_tca_state("set-cs");
        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn tca_set_res_released(&mut self, released: bool) -> Result<(), esp_hal::i2c::master::Error> {
        if released {
            self.tca_output |= 1 << TCA_BIT_RES;
        } else {
            self.tca_output &= !(1 << TCA_BIT_RES);
        }
        self.write_tca_reg(TCA_REG_OUTPUT, self.tca_output)?;
        self.log_tca_state("set-res");
        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn tca_set_tp_reset_released(
        &mut self,
        released: bool,
    ) -> Result<(), esp_hal::i2c::master::Error> {
        if released {
            self.tca_output |= 1 << TCA_BIT_TP_RESET;
        } else {
            self.tca_output &= !(1 << TCA_BIT_TP_RESET);
        }
        self.write_tca_reg(TCA_REG_OUTPUT, self.tca_output)?;
        self.log_tca_state("set-tp-reset");
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn tca_init(&mut self) -> Result<(), esp_hal::i2c::master::Error> {
        self.write_tca_reg(TCA_REG_POLARITY, 0x00).await?;

        self.tca_output = 0;
        self.tca_output |= 1 << TCA_BIT_CS;
        self.tca_output &= !(1 << TCA_BIT_RES);
        self.tca_output &= !(1 << TCA_BIT_TP_RESET);
        self.write_tca_reg(TCA_REG_OUTPUT, self.tca_output).await?;

        // P0..P4 inputs; P5..P7 outputs.
        self.write_tca_reg(TCA_REG_CONFIG, 0x1F).await?;

        let mut inb = [0u8; 1];
        let _ = self.read_tca_input(&mut inb).await;

        self.log_tca_state("init");
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn tca_set_cs_enabled(
        &mut self,
        enabled: bool,
    ) -> Result<(), esp_hal::i2c::master::Error> {
        if enabled {
            self.tca_output &= !(1 << TCA_BIT_CS);
        } else {
            self.tca_output |= 1 << TCA_BIT_CS;
        }
        self.write_tca_reg(TCA_REG_OUTPUT, self.tca_output).await?;
        self.log_tca_state("set-cs");
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn tca_set_res_released(
        &mut self,
        released: bool,
    ) -> Result<(), esp_hal::i2c::master::Error> {
        if released {
            self.tca_output |= 1 << TCA_BIT_RES;
        } else {
            self.tca_output &= !(1 << TCA_BIT_RES);
        }
        self.write_tca_reg(TCA_REG_OUTPUT, self.tca_output).await?;
        self.log_tca_state("set-res");
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn tca_set_tp_reset_released(
        &mut self,
        released: bool,
    ) -> Result<(), esp_hal::i2c::master::Error> {
        if released {
            self.tca_output |= 1 << TCA_BIT_TP_RESET;
        } else {
            self.tca_output &= !(1 << TCA_BIT_TP_RESET);
        }
        self.write_tca_reg(TCA_REG_OUTPUT, self.tca_output).await?;
        self.log_tca_state("set-tp-reset");
        Ok(())
    }

    fn log_tca_state(&self, stage: &str) {
        let cs_enabled = (self.tca_output & (1 << TCA_BIT_CS)) == 0;
        let res_released = (self.tca_output & (1 << TCA_BIT_RES)) != 0;
        let tp_released = (self.tca_output & (1 << TCA_BIT_TP_RESET)) != 0;
        defmt::info!(
            "ui: tca stage={} out=0x{=u8:02x} cs_en={=bool} res_rel={=bool} tp_rel={=bool}",
            stage,
            self.tca_output,
            cs_enabled,
            res_released,
            tp_released
        );
    }

    #[cfg(not(feature = "panel-async"))]
    fn gc9307_driver_init(&mut self) -> Result<(), gc9307_async::Error<esp_hal::spi::Error>> {
        let cfg = esp_hal::spi::master::Config::default()
            .with_frequency(Rate::from_mhz(PANEL_INIT_SPI_FREQ_MHZ))
            .with_mode(Mode::_0);
        let _ = self.panel_io.spi.apply_config(&cfg);
        defmt::info!(
            "ui: gc9307 driver=gc9307-async source=crates.io init_freq_mhz={} mode=0",
            PANEL_INIT_SPI_FREQ_MHZ
        );

        let mut display_buf = [0u8; 1536];

        let panel_cfg = GcConfig {
            orientation: PANEL_ORIENTATION,
            width: LCD_W,
            height: LCD_H,
            dx: OFFSET_X,
            dy: OFFSET_Y,
            rgb: PANEL_RGB_ORDER,
            ..GcConfig::default()
        };

        let spi_dev = NoCsSpiDevice {
            bus: &mut self.panel_io.spi,
        };
        let dc_pin = DcPin {
            pin: &mut self.panel_io.dc,
        };
        let rst_pin = NullRstPin;

        let mut drv = GC9307C::<_, _, _, LocalDelayTimer>::new(
            panel_cfg,
            spi_dev,
            dc_pin,
            rst_pin,
            &mut display_buf,
        );
        drv.init()?;
        // Keep orientation control on the driver API path.
        drv.set_orientation(PANEL_ORIENTATION)?;

        self.panel_io.apply_runtime_config();

        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn gc9307_driver_init(&mut self) -> Result<(), gc9307_async::Error<esp_hal::spi::Error>> {
        let cfg = esp_hal::spi::master::Config::default()
            .with_frequency(Rate::from_mhz(PANEL_INIT_SPI_FREQ_MHZ))
            .with_mode(Mode::_0);
        let _ = self.panel_io.spi.apply_config(&cfg);
        defmt::info!(
            "ui: gc9307 driver=gc9307-async source=crates.io init_freq_mhz={} mode=0",
            PANEL_INIT_SPI_FREQ_MHZ
        );

        let mut display_buf = [0u8; 1536];

        let panel_cfg = GcConfig {
            orientation: PANEL_ORIENTATION,
            width: LCD_W,
            height: LCD_H,
            dx: OFFSET_X,
            dy: OFFSET_Y,
            rgb: PANEL_RGB_ORDER,
            ..GcConfig::default()
        };

        let spi_dev = NoCsSpiDevice {
            bus: &mut self.panel_io.spi,
        };
        let dc_pin = DcPin {
            pin: &mut self.panel_io.dc,
        };
        let rst_pin = NullRstPin;

        let mut drv = GC9307C::<_, _, _, LocalDelayTimer>::new(
            panel_cfg,
            spi_dev,
            dc_pin,
            rst_pin,
            &mut display_buf,
        );
        drv.init().await?;
        // Keep orientation control on the driver API path.
        drv.set_orientation(PANEL_ORIENTATION).await?;

        self.panel_io.apply_runtime_config();

        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn read_inputs(&mut self) -> Result<InputSnapshot, esp_hal::i2c::master::Error> {
        let mut input = [0u8; 1];
        self.read_tca_input(&mut input)?;
        let bits = input[0];

        // Front-panel buttons are externally pulled up and shorted to GND when pressed.
        // Current board wiring swaps both vertical and horizontal pairs against silk-screen labels.
        let up = (bits & (1 << 3)) == 0;
        let left = (bits & (1 << 2)) == 0;
        let right = (bits & (1 << 1)) == 0;
        let down = (bits & (1 << 0)) == 0;

        let center = self.btn_center.is_low();
        let touch_irq_active = self.ctp_irq.is_low();
        let touch_sample = self.read_touch_sample();
        let touch_point = touch_sample.point;
        let touch = touch_point.is_some();
        let touch_contact = touch_sample.finger_count != 0;

        if touch_irq_active && touch_point.is_none() && touch_sample.gesture_raw == 0 {
            if !self.touch_irq_stuck_hint_logged {
                defmt::warn!(
                    "ui: ctp_irq active without coordinates; ignore irq-only touch to avoid stuck edge"
                );
                esp_println::println!(
                    "ui: ctp_irq active_without_coordinates action=ignore_irq_only_touch"
                );
                self.touch_irq_stuck_hint_logged = true;
            }
        } else if !touch_irq_active {
            self.touch_irq_stuck_hint_logged = false;
        }

        let snapshot = InputSnapshot {
            up,
            down,
            left,
            right,
            center,
            touch,
            touch_contact,
            touch_point,
            touch_gesture_raw: touch_sample.gesture_raw,
        };
        self.latest_input_diag = Some(FrontPanelInputDiagnosticSnapshot {
            tca_input_raw: bits,
            up,
            down,
            left,
            right,
            center,
            touch,
            touch_contact,
            ctp_irq_low: touch_irq_active,
            cst816d_gesture_raw: touch_sample.gesture_raw,
            cst816d_finger_count: touch_sample.finger_count,
            cst816d_raw_x: touch_sample.raw_x,
            cst816d_raw_y: touch_sample.raw_y,
            mapped_point: touch_point,
        });
        if self.last_logged_input_snapshot != Some(snapshot) {
            snapshot.log_summary("changed");
            self.last_logged_input_snapshot = Some(snapshot);
        }
        Ok(snapshot)
    }

    #[cfg(feature = "panel-async")]
    async fn read_inputs(&mut self) -> Result<InputSnapshot, esp_hal::i2c::master::Error> {
        let mut input = [0u8; 1];
        self.read_tca_input(&mut input).await?;
        let bits = input[0];

        // Front-panel buttons are externally pulled up and shorted to GND when pressed.
        // Current board wiring swaps both vertical and horizontal pairs against silk-screen labels.
        let up = (bits & (1 << 3)) == 0;
        let left = (bits & (1 << 2)) == 0;
        let right = (bits & (1 << 1)) == 0;
        let down = (bits & (1 << 0)) == 0;

        let center = self.btn_center.is_low();
        let touch_irq_active = self.ctp_irq.is_low();
        let touch_sample = self.read_touch_sample().await;
        let touch_point = touch_sample.point;
        let touch = touch_point.is_some();
        let touch_contact = touch_sample.finger_count != 0;

        if touch_irq_active && touch_point.is_none() && touch_sample.gesture_raw == 0 {
            if !self.touch_irq_stuck_hint_logged {
                defmt::warn!(
                    "ui: ctp_irq active without coordinates; ignore irq-only touch to avoid stuck edge"
                );
                esp_println::println!(
                    "ui: ctp_irq active_without_coordinates action=ignore_irq_only_touch"
                );
                self.touch_irq_stuck_hint_logged = true;
            }
        } else if !touch_irq_active {
            self.touch_irq_stuck_hint_logged = false;
        }

        let snapshot = InputSnapshot {
            up,
            down,
            left,
            right,
            center,
            touch,
            touch_contact,
            touch_point,
            touch_gesture_raw: touch_sample.gesture_raw,
        };
        self.latest_input_diag = Some(FrontPanelInputDiagnosticSnapshot {
            tca_input_raw: bits,
            up,
            down,
            left,
            right,
            center,
            touch,
            touch_contact,
            ctp_irq_low: touch_irq_active,
            cst816d_gesture_raw: touch_sample.gesture_raw,
            cst816d_finger_count: touch_sample.finger_count,
            cst816d_raw_x: touch_sample.raw_x,
            cst816d_raw_y: touch_sample.raw_y,
            mapped_point: touch_point,
        });
        if self.last_logged_input_snapshot != Some(snapshot) {
            snapshot.log_summary("changed");
            self.last_logged_input_snapshot = Some(snapshot);
        }
        Ok(snapshot)
    }

    #[cfg(not(feature = "panel-async"))]
    fn read_touch_sample(&mut self) -> TouchSample {
        let mut header = [0u8; CST816D_TOUCH_REG_LEN];
        if self.read_touch_header(&mut header).is_err() {
            return TouchSample::default();
        }
        Self::touch_sample_from_header(header)
    }

    #[cfg(feature = "panel-async")]
    async fn read_touch_sample(&mut self) -> TouchSample {
        let mut header = [0u8; CST816D_TOUCH_REG_LEN];
        if self.read_touch_header(&mut header).await.is_err() {
            return TouchSample::default();
        }
        Self::touch_sample_from_header(header)
    }

    /// Decode a touch header into a sample, mapping the point for the current panel.
    fn touch_sample_from_header(header: [u8; CST816D_TOUCH_REG_LEN]) -> TouchSample {
        let snapshot = cst816d::TouchSnapshot::from_header_bytes(header);
        TouchSample {
            gesture_raw: snapshot.gesture_raw,
            finger_count: snapshot.finger_count,
            raw_x: snapshot.raw_x,
            raw_y: snapshot.raw_y,
            point: snapshot
                .has_contact()
                .then(|| Self::map_touch_to_ui(snapshot.raw_x, snapshot.raw_y))
                .flatten(),
        }
    }

    fn map_touch_to_ui(x_raw: u16, y_raw: u16) -> Option<(u16, u16)> {
        map_touch(
            x_raw,
            y_raw,
            panel_orientation(),
            front_panel_scene::UI_W,
            front_panel_scene::UI_H,
        )
    }

    fn process_touch_action(&mut self, snapshot: InputSnapshot) -> Option<UiAction> {
        let prev = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        if !snapshot.touch || prev.touch {
            return None;
        }

        if matches!(
            self.self_check_overlay,
            SelfCheckOverlay::BmsActivateResult(..)
                | SelfCheckOverlay::BmsLowVoltagePrechargeResult(..)
                | SelfCheckOverlay::HardwareIssue(..)
        ) {
            let was_result = matches!(
                self.self_check_overlay,
                SelfCheckOverlay::BmsActivateResult(..)
            );
            self.self_check_overlay = SelfCheckOverlay::None;
            self.note_interaction_feedback();
            self.needs_redraw = true;
            defmt::info!("ui: self-check dialog close via touch");
            esp_println::println!("ui: self-check dialog close via touch");
            return was_result.then_some(UiAction::ClearBmsActivationResult);
        }

        let (x, y) = snapshot.touch_point?;

        defmt::info!(
            "ui: touch edge x={=u16} y={=u16} overlay={}",
            x,
            y,
            overlay_name(self.self_check_overlay)
        );
        esp_println::println!(
            "ui: touch edge page=self_check x={} y={} overlay={}",
            x,
            y,
            overlay_name(self.self_check_overlay)
        );

        match front_panel_scene::self_check_hit_test(x, y, self.self_check_overlay) {
            Some(SelfCheckTouchTarget::ActivateCancel) => {
                self.self_check_overlay = SelfCheckOverlay::None;
                self.note_interaction_feedback();
                self.needs_redraw = true;
                defmt::info!("ui: touch target=activate_cancel action=close_dialog");
                esp_println::println!("ui: touch target=activate_cancel action=close_dialog");
                None
            }
            Some(SelfCheckTouchTarget::ActivateConfirm) => {
                let action = match self.self_check_overlay {
                    SelfCheckOverlay::BmsActivateConfirm => BmsRecoveryUiAction::Activation,
                    SelfCheckOverlay::BmsDischargeAuthorizeConfirm => {
                        BmsRecoveryUiAction::DischargeAuthorization
                    }
                    SelfCheckOverlay::BmsLowVoltagePrechargeConfirm => {
                        BmsRecoveryUiAction::LowVoltagePrecharge
                    }
                    _ => return None,
                };
                self.self_check_overlay = match action {
                    BmsRecoveryUiAction::Activation => SelfCheckOverlay::BmsActivateProgress,
                    BmsRecoveryUiAction::DischargeAuthorization => {
                        SelfCheckOverlay::BmsDischargeAuthorizeProgress
                    }
                    BmsRecoveryUiAction::LowVoltagePrecharge => {
                        SelfCheckOverlay::BmsLowVoltagePrechargeProgress
                    }
                };
                self.note_interaction_feedback();
                self.needs_redraw = true;
                defmt::info!(
                    "ui: touch target=activate_confirm action={}",
                    bms_recovery_ui_action_name(action)
                );
                esp_println::println!(
                    "ui: touch target=activate_confirm action={}",
                    bms_recovery_ui_action_name(action)
                );
                Some(UiAction::RequestBmsRecovery(action))
            }
            Some(SelfCheckTouchTarget::HardwareCard(target)) => {
                defmt::info!(
                    "ui: touch target=hardware_card card={}",
                    self_check_hardware_target_name(target)
                );
                esp_println::println!(
                    "ui: touch target=hardware_card card={}",
                    self_check_hardware_target_name(target)
                );
                self.open_self_check_hardware_overlay(target);
                None
            }
            None => {
                defmt::info!(
                    "ui: touch target none x={=u16} y={=u16} overlay={}",
                    x,
                    y,
                    overlay_name(self.self_check_overlay)
                );
                esp_println::println!(
                    "ui: touch target=none page=self_check x={} y={} overlay={}",
                    x,
                    y,
                    overlay_name(self.self_check_overlay)
                );
                None
            }
        }
    }

    fn open_self_check_hardware_overlay(&mut self, target: SelfCheckHardwareTarget) {
        if self.self_check_overlay != SelfCheckOverlay::None {
            defmt::info!(
                "ui: self-check hardware touch ignored overlay={}",
                overlay_name(self.self_check_overlay)
            );
            return;
        }

        let recovery_overlay = if target == SelfCheckHardwareTarget::Bq40z50
            && self.bms_activation_state != BmsActivationState::Pending
        {
            front_panel_scene::bq40_recovery_overlay(&self.self_check_snapshot)
        } else {
            None
        };
        if let Some(recovery_overlay) = recovery_overlay {
            self.self_check_overlay = recovery_overlay;
            self.note_interaction_feedback();
            self.needs_redraw = true;
            defmt::info!("ui: bms recovery dialog open via touch");
            esp_println::println!(
                "ui: bms recovery dialog open via touch overlay={}",
                overlay_name(self.self_check_overlay)
            );
            return;
        }

        if target == SelfCheckHardwareTarget::Bq40z50 {
            if let Some(result_overlay) =
                front_panel_scene::bq40_result_overlay(&self.self_check_snapshot)
            {
                self.self_check_overlay = result_overlay;
                self.note_interaction_feedback();
                self.needs_redraw = true;
                defmt::info!("ui: bms result dialog reopen via touch");
                esp_println::println!(
                    "ui: bms result dialog reopen via touch overlay={}",
                    overlay_name(self.self_check_overlay)
                );
                return;
            }
        }

        if let Some(issue_overlay) =
            front_panel_scene::self_check_hardware_issue_overlay(&self.self_check_snapshot, target)
        {
            self.self_check_overlay = issue_overlay;
            self.note_interaction_feedback();
            self.needs_redraw = true;
            defmt::info!(
                "ui: self-check hardware issue open target={}",
                self_check_hardware_target_name(target)
            );
            esp_println::println!(
                "ui: self-check hardware issue open target={}",
                self_check_hardware_target_name(target)
            );
        } else {
            defmt::info!(
                "ui: self-check hardware touch ignored target={} reason=no_issue",
                self_check_hardware_target_name(target)
            );
            esp_println::println!(
                "ui: self-check hardware touch ignored target={} reason=no_issue",
                self_check_hardware_target_name(target)
            );
        }
    }

    fn process_dashboard_button_action(&mut self, snapshot: InputSnapshot) -> Option<UiAction> {
        let prev = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        let up_edge = snapshot.up && !prev.up;
        let down_edge = snapshot.down && !prev.down;
        let left_edge = snapshot.left && !prev.left;
        let right_edge = snapshot.right && !prev.right;
        let center_edge = snapshot.center && !prev.center;

        if self.alert_screen != AlertScreen::Closed {
            return self.process_alert_button_action(
                up_edge,
                down_edge,
                left_edge,
                right_edge,
                center_edge,
            );
        }

        if up_edge || down_edge || left_edge || right_edge || center_edge {
            defmt::info!(
                "ui: dashboard key page={} route={} left={} right={} up={} down={} center={}",
                dashboard_page_name(self.dashboard_page),
                dashboard_route_name(self.dashboard_route),
                left_edge,
                right_edge,
                up_edge,
                down_edge,
                center_edge
            );
            esp_println::println!(
                "ui: dashboard key page={} route={} left={} right={} up={} down={} center={}",
                dashboard_page_name(self.dashboard_page),
                dashboard_route_name(self.dashboard_route),
                left_edge,
                right_edge,
                up_edge,
                down_edge,
                center_edge
            );
        }

        if self.self_check_overlay == SelfCheckOverlay::ManualChargeLoopbackConfirm {
            match front_panel_scene::manual_charge_loopback_confirm_key_target(
                left_edge,
                right_edge,
                center_edge,
            ) {
                Some(ManualChargeLoopbackConfirmTarget::Cancel) => {
                    self.self_check_overlay = SelfCheckOverlay::None;
                    self.note_interaction_feedback();
                    self.needs_redraw = true;
                    defmt::info!("ui: manual_charge loopback confirm cancel via key");
                    esp_println::println!("ui: manual_charge loopback confirm cancel via key");
                }
                Some(ManualChargeLoopbackConfirmTarget::Confirm) => {
                    self.self_check_overlay = SelfCheckOverlay::None;
                    self.note_interaction_feedback();
                    self.needs_redraw = true;
                    defmt::info!("ui: manual_charge loopback confirm accept via key");
                    esp_println::println!("ui: manual_charge loopback confirm accept via key");
                    return Some(UiAction::ManualCharge(
                        ManualChargeUiAction::StartConfirmedLoopback,
                    ));
                }
                None => {}
            }
            return None;
        }

        match self.dashboard_page {
            DashboardPrimaryPage::Menu => {
                if up_edge {
                    self.set_dashboard_page(DashboardPrimaryPage::DashboardHome);
                } else if left_edge {
                    self.set_dashboard_menu_selected(self.dashboard_menu_selected.previous());
                } else if right_edge {
                    self.set_dashboard_menu_selected(self.dashboard_menu_selected.next());
                } else if center_edge {
                    match self.dashboard_menu_selected {
                        MenuItem::Dashboard => {
                            self.set_dashboard_page(DashboardPrimaryPage::DashboardHome);
                        }
                        MenuItem::Beeper => {
                            self.set_dashboard_page(DashboardPrimaryPage::BeeperSettings);
                        }
                    }
                }
                return None;
            }
            DashboardPrimaryPage::BeeperSettings => {
                if center_edge {
                    self.set_dashboard_page(DashboardPrimaryPage::Menu);
                    return None;
                }

                let mut next_prefs = self.beeper_prefs;
                let mut preview_target = None;
                if up_edge {
                    next_prefs = next_prefs.with_selected_target(BeeperSettingTarget::Action);
                } else if down_edge {
                    next_prefs = next_prefs.with_selected_target(BeeperSettingTarget::System);
                } else if left_edge {
                    let level = next_prefs.selected_volume().decrease();
                    preview_target = Some(next_prefs.selected_target);
                    next_prefs = next_prefs.with_selected_volume(level);
                } else if right_edge {
                    let level = next_prefs.selected_volume().increase();
                    preview_target = Some(next_prefs.selected_target);
                    next_prefs = next_prefs.with_selected_volume(level);
                }

                let prefs_changed = next_prefs != self.beeper_prefs;
                if prefs_changed {
                    let previous = self.beeper_prefs;
                    self.beeper_prefs = next_prefs;
                    self.needs_redraw = true;
                    defmt::info!(
                        "ui: beeper prefs action {}->{} system {}->{} selected {}->{}",
                        previous.action_volume.badge_label(),
                        next_prefs.action_volume.badge_label(),
                        previous.system_volume.badge_label(),
                        next_prefs.system_volume.badge_label(),
                        beeper_target_name(previous.selected_target),
                        beeper_target_name(next_prefs.selected_target)
                    );
                    esp_println::println!(
                        "ui: beeper prefs action {}->{} system {}->{} selected {}->{}",
                        previous.action_volume.badge_label(),
                        next_prefs.action_volume.badge_label(),
                        previous.system_volume.badge_label(),
                        next_prefs.system_volume.badge_label(),
                        beeper_target_name(previous.selected_target),
                        beeper_target_name(next_prefs.selected_target)
                    );
                }

                if let Some(target) = preview_target {
                    defmt::info!(
                        "ui: beeper preview target={} action={} system={}",
                        beeper_target_name(target),
                        self.beeper_prefs.action_volume.badge_label(),
                        self.beeper_prefs.system_volume.badge_label()
                    );
                    esp_println::println!(
                        "ui: beeper preview target={} action={} system={}",
                        beeper_target_name(target),
                        self.beeper_prefs.action_volume.badge_label(),
                        self.beeper_prefs.system_volume.badge_label()
                    );
                    return Some(UiAction::BeeperPreview {
                        prefs: self.beeper_prefs,
                        target,
                    });
                }
                if prefs_changed {
                    self.note_interaction_feedback();
                    return Some(UiAction::BeeperPrefsChanged {
                        prefs: self.beeper_prefs,
                    });
                }
                return None;
            }
            DashboardPrimaryPage::DashboardHome => {}
        }

        if self.dashboard_route == DashboardRoute::Home {
            if up_edge {
                self.set_dashboard_home_focus(self.dashboard_home_focus.up());
            } else if left_edge {
                self.set_dashboard_home_focus(self.dashboard_home_focus.left());
            } else if right_edge {
                self.set_dashboard_home_focus(self.dashboard_home_focus.right());
            } else if down_edge {
                let next_focus = self.dashboard_home_focus.down();
                if next_focus != self.dashboard_home_focus {
                    self.set_dashboard_home_focus(next_focus);
                } else {
                    self.set_dashboard_page(DashboardPrimaryPage::Menu);
                }
            } else if center_edge {
                self.set_dashboard_route(
                    front_panel_scene::dashboard_route_for_home_focus(self.dashboard_home_focus),
                    "key",
                );
            }
            return None;
        }

        if left_edge || center_edge {
            let next_route = match self.dashboard_route {
                DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::BmsDetail) => Some(
                    DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::Cells),
                ),
                DashboardRoute::Detail(_) => Some(DashboardRoute::Home),
                DashboardRoute::ManualCharge => Some(DashboardRoute::Detail(
                    front_panel_scene::DashboardDetailPage::Charger,
                )),
                DashboardRoute::Home => None,
            };
            if let Some(next_route) = next_route {
                self.set_dashboard_route(next_route, "key");
            }
        }

        None
    }

    fn process_alert_button_action(
        &mut self,
        up: bool,
        down: bool,
        left: bool,
        right: bool,
        center: bool,
    ) -> Option<UiAction> {
        if !any_alert_button_edge(up, down, left, right, center) {
            return None;
        }
        match self.alert_screen {
            AlertScreen::Closed => None,
            AlertScreen::List => {
                if left {
                    self.alert_screen = AlertScreen::Closed;
                } else if up {
                    self.alert_selected = self.alert_selected.saturating_sub(1);
                } else if down && self.alert_selected + 1 < self.alert_count {
                    self.alert_selected += 1;
                } else if center {
                    if let Some(item) = self.alert_items.get(self.alert_selected).copied() {
                        self.alert_screen = AlertScreen::Detail(item.kind);
                        self.alert_detail = Some(item);
                    }
                } else if right {
                    return self.alert_mute_action(self.alert_selected);
                }
                self.note_interaction_feedback();
                self.needs_redraw = true;
                None
            }
            AlertScreen::Detail(_) => {
                if left {
                    self.alert_screen = AlertScreen::List;
                    self.note_interaction_feedback();
                    self.needs_redraw = true;
                } else if right {
                    if let Some(item) = self.alert_detail {
                        return (!item.cleared).then_some(UiAction::MuteAlert {
                            alert_id: alert_id_for_preview(item.kind),
                            instance_id: item.instance_id,
                        });
                    }
                }
                None
            }
        }
    }

    fn process_alert_touch_action(&mut self, x: u16, y: u16) -> Option<UiAction> {
        match self.alert_screen {
            AlertScreen::Closed => None,
            AlertScreen::List => {
                let top = alert_list_top(self.alert_selected, self.alert_count);
                match front_panel_scene::alert_list_hit_test(x, y, top) {
                    Some(front_panel_scene::AlertPreviewTouchTarget::Back) => {
                        self.alert_screen = AlertScreen::Closed;
                    }
                    Some(front_panel_scene::AlertPreviewTouchTarget::Row(index))
                        if index < self.alert_count =>
                    {
                        self.alert_selected = index;
                        let item = self.alert_items[index];
                        self.alert_screen = AlertScreen::Detail(item.kind);
                        self.alert_detail = Some(item);
                    }
                    Some(front_panel_scene::AlertPreviewTouchTarget::Mute(index))
                        if index < self.alert_count =>
                    {
                        self.alert_selected = index;
                        return self.alert_mute_action(index);
                    }
                    _ => return None,
                }
                self.note_interaction_feedback();
                self.needs_redraw = true;
                None
            }
            AlertScreen::Detail(_) => {
                match front_panel_scene::alert_detail_hit_test(x, y) {
                    Some(AlertDetailTouchTarget::Back) => {
                        self.alert_screen = AlertScreen::List;
                        self.note_interaction_feedback();
                        self.needs_redraw = true;
                    }
                    Some(AlertDetailTouchTarget::Mute) => {
                        if let Some(item) = self.alert_detail {
                            return (!item.cleared).then_some(UiAction::MuteAlert {
                                alert_id: alert_id_for_preview(item.kind),
                                instance_id: item.instance_id,
                            });
                        }
                    }
                    None => {}
                }
                None
            }
        }
    }

    fn alert_mute_action(&self, index: usize) -> Option<UiAction> {
        let item = self.alert_items.get(index)?;
        (!item.cleared).then_some(UiAction::MuteAlert {
            alert_id: alert_id_for_preview(item.kind),
            instance_id: item.instance_id,
        })
    }

    fn process_dashboard_gesture_action(&mut self, snapshot: InputSnapshot) -> Option<UiAction> {
        if self.alert_screen != AlertScreen::Closed {
            return None;
        }
        if self.self_check_overlay == SelfCheckOverlay::ManualChargeLoopbackConfirm {
            return None;
        }
        let prev = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        if !snapshot.touch {
            self.dashboard_touch_gesture_consumed = false;
        }

        let raw_gesture_direction = if snapshot.touch_gesture_raw != 0
            && snapshot.touch_gesture_raw != prev.touch_gesture_raw
        {
            vertical_gesture_direction(snapshot.touch_gesture_raw)
        } else {
            None
        };
        let drag_delta = if !self.dashboard_touch_gesture_consumed && snapshot.touch && prev.touch {
            match (prev.touch_point, snapshot.touch_point) {
                (Some((_, prev_y)), Some((_, y))) => {
                    let dy = y as i16 - prev_y as i16;
                    if dy.unsigned_abs() >= DASHBOARD_MENU_DRAG_THRESHOLD_PX as u16 {
                        Some(dy)
                    } else {
                        None
                    }
                }
                _ => None,
            }
        } else {
            None
        };

        let drag_gesture_direction = drag_delta.map(|dy| {
            if dy < 0 {
                VerticalGestureDirection::Up
            } else {
                VerticalGestureDirection::Down
            }
        });
        let Some(gesture_direction) = drag_gesture_direction.or(raw_gesture_direction) else {
            return None;
        };
        if drag_delta.is_some() {
            self.dashboard_touch_gesture_consumed = true;
        }

        let Some(next_page) =
            dashboard_page_for_vertical_menu_gesture(self.dashboard_page, gesture_direction)
        else {
            return None;
        };
        let previous_page = self.dashboard_page;
        self.set_dashboard_page(next_page);
        defmt::info!(
            "ui: dashboard menu gesture page={} new={} direction={} raw=0x{=u8:02x} drag_dy={=i16}",
            dashboard_page_name(previous_page),
            dashboard_page_name(next_page),
            vertical_gesture_direction_name(gesture_direction),
            snapshot.touch_gesture_raw,
            drag_delta.unwrap_or(0)
        );
        esp_println::println!(
            "ui: dashboard menu gesture page={} new={} direction={} raw=0x{:02x} drag_dy={}",
            dashboard_page_name(previous_page),
            dashboard_page_name(next_page),
            vertical_gesture_direction_name(gesture_direction),
            snapshot.touch_gesture_raw,
            drag_delta.unwrap_or(0)
        );
        None
    }

    fn process_dashboard_touch_action(&mut self, snapshot: InputSnapshot) -> Option<UiAction> {
        let prev = self.last_inputs.unwrap_or_else(InputSnapshot::idle);
        if self.dashboard_page == DashboardPrimaryPage::BeeperSettings {
            if !snapshot.touch {
                return None;
            }
            let (x, y) = snapshot.touch_point?;
            let touch_edge = !prev.touch;
            let touch_moved = prev.touch && prev.touch_point != snapshot.touch_point;
            if !touch_edge && !touch_moved {
                return None;
            }
            return self.process_beeper_settings_touch_action(x, y, touch_edge);
        }

        if !snapshot.touch {
            return None;
        }

        let (x, y) = match snapshot.touch_point {
            Some(point) => point,
            None => return None,
        };
        let touch_edge = !prev.touch;
        let touch_moved = prev.touch && prev.touch_point != snapshot.touch_point;
        if !touch_edge && !touch_moved {
            return None;
        }

        let header_entry = dashboard_header_entry_target(true, prev.touch_point, (x, y));

        if self.alert_screen != AlertScreen::Closed {
            return touch_edge
                .then(|| self.process_alert_touch_action(x, y))
                .flatten();
        }

        if self.dashboard_page == DashboardPrimaryPage::DashboardHome
            && self.dashboard_route == DashboardRoute::Home
            && self.alert_count > 0
            && header_entry == Some(DashboardHomeTouchTarget::Alerts)
        {
            self.alert_screen = AlertScreen::List;
            self.alert_selected = 0;
            self.note_interaction_feedback();
            self.needs_redraw = true;
            return None;
        }

        if self.self_check_overlay == SelfCheckOverlay::ManualChargeLoopbackConfirm {
            if !touch_edge {
                return None;
            }
            return match front_panel_scene::manual_charge_loopback_confirm_hit_test(x, y) {
                Some(ManualChargeLoopbackConfirmTarget::Cancel) => {
                    self.self_check_overlay = SelfCheckOverlay::None;
                    self.note_interaction_feedback();
                    self.needs_redraw = true;
                    defmt::info!("ui: manual_charge loopback confirm cancel via touch");
                    esp_println::println!("ui: manual_charge loopback confirm cancel via touch");
                    None
                }
                Some(ManualChargeLoopbackConfirmTarget::Confirm) => {
                    self.self_check_overlay = SelfCheckOverlay::None;
                    self.note_interaction_feedback();
                    self.needs_redraw = true;
                    defmt::info!("ui: manual_charge loopback confirm accept via touch");
                    esp_println::println!("ui: manual_charge loopback confirm accept via touch");
                    Some(UiAction::ManualCharge(
                        ManualChargeUiAction::StartConfirmedLoopback,
                    ))
                }
                None => None,
            };
        }

        if self.dashboard_page == DashboardPrimaryPage::Menu {
            return touch_edge
                .then(|| self.process_dashboard_menu_touch_action(x, y))
                .flatten();
        }
        if self.dashboard_page != DashboardPrimaryPage::DashboardHome {
            return None;
        }

        if touch_moved {
            if self.dashboard_route != DashboardRoute::Home {
                return None;
            }
            let entered_wifi = header_entry
                == Some(DashboardHomeTouchTarget::Dashboard(
                    DashboardTouchTarget::HomeWifi,
                ));
            if !entered_wifi {
                return None;
            }
        }

        defmt::info!(
            "ui: touch edge page=dashboard route={} x={=u16} y={=u16}",
            dashboard_route_name(self.dashboard_route),
            x,
            y
        );
        esp_println::println!(
            "ui: touch edge page=dashboard route={} x={} y={}",
            dashboard_route_name(self.dashboard_route),
            x,
            y
        );

        if let Some(target) = front_panel_scene::dashboard_hit_test(self.dashboard_route, x, y) {
            let resolved_target = if matches!(target, DashboardTouchTarget::ManualStart)
                && dashboard_manual_action_uses_stop(&self.self_check_snapshot)
            {
                DashboardTouchTarget::ManualStop
            } else {
                target
            };
            let next_route = front_panel_scene::dashboard_route_for_target(resolved_target);
            if next_route != self.dashboard_route {
                if let Some(focus) = dashboard_home_focus_for_touch_target(resolved_target) {
                    self.set_dashboard_home_focus(focus);
                }
                self.set_dashboard_route(next_route, "touch");
                defmt::info!(
                    "ui: dashboard touch target={}",
                    dashboard_touch_target_name(resolved_target)
                );
                esp_println::println!(
                    "ui: dashboard touch target={} source=touch",
                    dashboard_touch_target_name(resolved_target)
                );
            } else {
                defmt::info!(
                    "ui: dashboard route keep={} target={}",
                    dashboard_route_name(self.dashboard_route),
                    dashboard_touch_target_name(resolved_target)
                );
                esp_println::println!(
                    "ui: dashboard route keep={} target={} source=touch",
                    dashboard_route_name(self.dashboard_route),
                    dashboard_touch_target_name(resolved_target)
                );
            }

            if matches!(resolved_target, DashboardTouchTarget::ManualStart)
                && self
                    .self_check_snapshot
                    .dashboard_detail
                    .manual_charge
                    .runtime
                    .loop_confirmation_required
            {
                self.self_check_overlay = SelfCheckOverlay::ManualChargeLoopbackConfirm;
                self.note_interaction_feedback();
                self.needs_redraw = true;
                defmt::info!("ui: manual_charge loopback confirm open via touch");
                esp_println::println!("ui: manual_charge loopback confirm open via touch");
                return None;
            }

            if let Some(action) =
                front_panel_scene::dashboard_manual_charge_action_for_target(resolved_target)
            {
                defmt::info!(
                    "ui: manual_charge action={}",
                    manual_charge_ui_action_name(action)
                );
                esp_println::println!(
                    "ui: manual_charge action={}",
                    manual_charge_ui_action_name(action)
                );
                return Some(UiAction::ManualCharge(action));
            }
        } else {
            defmt::info!(
                "ui: touch target=none page=dashboard route={} x={=u16} y={=u16}",
                dashboard_route_name(self.dashboard_route),
                x,
                y
            );
            esp_println::println!(
                "ui: touch target=none page=dashboard route={} x={} y={}",
                dashboard_route_name(self.dashboard_route),
                x,
                y
            );
        }
        None
    }

    fn process_beeper_settings_touch_action(
        &mut self,
        x: u16,
        y: u16,
        touch_edge: bool,
    ) -> Option<UiAction> {
        defmt::info!(
            "ui: touch {} page=audio selected={} x={=u16} y={=u16}",
            if touch_edge { "edge" } else { "drag" },
            beeper_target_name(self.beeper_prefs.selected_target),
            x,
            y
        );
        esp_println::println!(
            "ui: touch {} page=audio selected={} x={} y={}",
            if touch_edge { "edge" } else { "drag" },
            beeper_target_name(self.beeper_prefs.selected_target),
            x,
            y
        );

        let Some(target) = front_panel_scene::beeper_settings_hit_test(x, y) else {
            defmt::info!(
                "ui: touch target=none page=audio selected={} x={=u16} y={=u16}",
                beeper_target_name(self.beeper_prefs.selected_target),
                x,
                y
            );
            esp_println::println!(
                "ui: touch target=none page=audio selected={} x={} y={}",
                beeper_target_name(self.beeper_prefs.selected_target),
                x,
                y
            );
            return None;
        };

        let mut next_prefs = self.beeper_prefs;
        let mut preview_target = None;
        match target {
            BeeperSettingsTouchTarget::Back => {
                if touch_edge {
                    self.set_dashboard_page(DashboardPrimaryPage::Menu);
                    defmt::info!("ui: beeper touch target=back");
                    esp_println::println!("ui: beeper touch target=back");
                }
                return None;
            }
            BeeperSettingsTouchTarget::Target(target) => {
                next_prefs = next_prefs.with_selected_target(target);
            }
            BeeperSettingsTouchTarget::Volume { target, level } => {
                next_prefs = next_prefs
                    .with_selected_target(target)
                    .with_volume(target, level);
                if touch_edge || next_prefs != self.beeper_prefs {
                    preview_target = Some(target);
                }
            }
        }

        let prefs_changed = next_prefs != self.beeper_prefs;
        if prefs_changed {
            let previous = self.beeper_prefs;
            self.beeper_prefs = next_prefs;
            self.needs_redraw = true;
            defmt::info!(
                "ui: beeper prefs action {}->{} system {}->{} selected {}->{}",
                previous.action_volume.badge_label(),
                next_prefs.action_volume.badge_label(),
                previous.system_volume.badge_label(),
                next_prefs.system_volume.badge_label(),
                beeper_target_name(previous.selected_target),
                beeper_target_name(next_prefs.selected_target)
            );
            esp_println::println!(
                "ui: beeper prefs action {}->{} system {}->{} selected {}->{}",
                previous.action_volume.badge_label(),
                next_prefs.action_volume.badge_label(),
                previous.system_volume.badge_label(),
                next_prefs.system_volume.badge_label(),
                beeper_target_name(previous.selected_target),
                beeper_target_name(next_prefs.selected_target)
            );
        }

        defmt::info!(
            "ui: beeper touch target={}",
            beeper_settings_touch_target_name(target)
        );
        esp_println::println!(
            "ui: beeper touch target={} selected={}",
            beeper_settings_touch_target_name(target),
            beeper_target_name(self.beeper_prefs.selected_target)
        );

        if let Some(target) = preview_target {
            defmt::info!(
                "ui: beeper preview target={} action={} system={}",
                beeper_target_name(target),
                self.beeper_prefs.action_volume.badge_label(),
                self.beeper_prefs.system_volume.badge_label()
            );
            esp_println::println!(
                "ui: beeper preview target={} action={} system={}",
                beeper_target_name(target),
                self.beeper_prefs.action_volume.badge_label(),
                self.beeper_prefs.system_volume.badge_label()
            );
            return Some(UiAction::BeeperPreview {
                prefs: self.beeper_prefs,
                target,
            });
        }
        if prefs_changed {
            if preview_target.is_none() {
                self.note_interaction_feedback();
            }
            return Some(UiAction::BeeperPrefsChanged {
                prefs: self.beeper_prefs,
            });
        }
        None
    }

    fn process_dashboard_menu_touch_action(&mut self, x: u16, y: u16) -> Option<UiAction> {
        if self.dashboard_menu_animation.is_some() {
            return None;
        }

        defmt::info!(
            "ui: touch edge page=menu selected={} x={=u16} y={=u16}",
            menu_item_name(self.dashboard_menu_selected),
            x,
            y
        );
        esp_println::println!(
            "ui: touch edge page=menu selected={} x={} y={}",
            menu_item_name(self.dashboard_menu_selected),
            x,
            y
        );

        let Some(target) =
            front_panel_scene::dashboard_menu_hit_test(self.dashboard_menu_selected, x, y)
        else {
            defmt::info!(
                "ui: touch target=none page=menu selected={} x={=u16} y={=u16}",
                menu_item_name(self.dashboard_menu_selected),
                x,
                y
            );
            esp_println::println!(
                "ui: touch target=none page=menu selected={} x={} y={}",
                menu_item_name(self.dashboard_menu_selected),
                x,
                y
            );
            return None;
        };

        match target {
            DashboardMenuTouchTarget::Previous => {
                self.set_dashboard_menu_selected(self.dashboard_menu_selected.previous());
            }
            DashboardMenuTouchTarget::Next => {
                self.set_dashboard_menu_selected(self.dashboard_menu_selected.next());
            }
            DashboardMenuTouchTarget::Dashboard => {
                self.set_dashboard_menu_selected(MenuItem::Dashboard);
                self.set_dashboard_page(DashboardPrimaryPage::DashboardHome);
            }
            DashboardMenuTouchTarget::Beeper => {
                self.set_dashboard_menu_selected(MenuItem::Beeper);
                self.set_dashboard_page(DashboardPrimaryPage::BeeperSettings);
            }
        }

        defmt::info!("ui: menu touch target={}", menu_touch_target_name(target));
        esp_println::println!(
            "ui: menu touch target={} selected={}",
            menu_touch_target_name(target),
            menu_item_name(self.dashboard_menu_selected)
        );
        None
    }

    fn snapshot_to_model(&self, _snapshot: InputSnapshot) -> UiModel {
        UiModel {
            mode: self.self_check_snapshot.mode,
            // Runtime pages remain data-driven, but D-pad focus/menu state is tracked separately.
            focus: UiFocus::Idle,
            touch_irq: false,
            frame_no: self.frame_no,
        }
    }

    /// Paint into the RAM frame buffer and present the dirty rows.
    ///
    /// The closure only touches RAM, so both builds share it; only the panel
    /// transfer is awaited.
    fn paint_scene<F>(&mut self, draw: F) -> Result<(), esp_hal::spi::Error>
    where
        F: FnOnce(&mut FrameBufferPainter<'_>) -> Result<(), esp_hal::spi::Error>,
    {
        self.display_buffers.copy_displayed_to_render();
        self.dirty_rows.clear();
        {
            let mut painter =
                FrameBufferPainter::new(self.display_buffers.render_mut(), &mut self.dirty_rows);
            draw(&mut painter)?;
        }
        self.dirty_rows.retain_differences(
            self.display_buffers.displayed(),
            self.display_buffers.render(),
        );
        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn render_scene<F>(&mut self, draw: F) -> Result<(), esp_hal::spi::Error>
    where
        F: FnOnce(&mut FrameBufferPainter<'_>) -> Result<(), esp_hal::spi::Error>,
    {
        self.paint_scene(draw)?;
        self.panel_io
            .present(&mut self.display_buffers, &mut self.dirty_rows)?;
        self.frame_no = self.frame_no.wrapping_add(1);
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn render_scene<F>(&mut self, draw: F) -> Result<(), esp_hal::spi::Error>
    where
        F: FnOnce(&mut FrameBufferPainter<'_>) -> Result<(), esp_hal::spi::Error>,
    {
        self.paint_scene(draw)?;
        self.panel_io
            .present(&mut self.display_buffers, &mut self.dirty_rows)
            .await?;
        self.frame_no = self.frame_no.wrapping_add(1);
        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn render_inputs(&mut self, snapshot: InputSnapshot) -> Result<(), esp_hal::spi::Error> {
        if let Some((reset_cause, abnormal_boots)) = self.firmware_safe_mode {
            let variant = self.ui_variant;
            return self.render_scene(|painter| {
                front_panel_scene::render_firmware_safe_mode(
                    painter,
                    variant,
                    reset_cause,
                    abnormal_boots,
                )
            });
        }
        let model = self.snapshot_to_model(snapshot);
        let variant = self.ui_variant;
        let dashboard_shell = self.dashboard_shell_state();
        let dashboard_route = self.dashboard_route;
        let self_check_snapshot = self.self_check_snapshot;
        let self_check_overlay = self.self_check_overlay;
        let alert_screen = self.alert_screen;
        let alert_items = self.alert_items;
        let alert_count = self.alert_count;
        let alert_selected = self.alert_selected;
        let alert_detail = self.alert_detail;
        let alert_indicator = self.alert_indicator();
        let frame_no = self.frame_no;
        self.render_scene(|painter| {
            if variant == DASHBOARD_VARIANT && alert_screen == AlertScreen::List {
                front_panel_scene::render_alert_list_preview(
                    painter,
                    variant,
                    &alert_items[..alert_count],
                    alert_selected,
                    alert_list_top(alert_selected, alert_count),
                    false,
                )
            } else if variant == DASHBOARD_VARIANT && matches!(alert_screen, AlertScreen::Detail(_))
            {
                front_panel_scene::render_alert_detail_preview(
                    painter,
                    variant,
                    alert_detail.unwrap_or_else(|| {
                        AlertPreviewItem::cleared(AlertPreviewKind::MainsAbsentDc)
                    }),
                    false,
                )
            } else if variant == DASHBOARD_VARIANT
                && self_check_overlay == SelfCheckOverlay::ManualChargeLoopbackConfirm
            {
                front_panel_scene::render_frame_with_dashboard_route_overlay(
                    painter,
                    &model,
                    variant,
                    dashboard_route,
                    Some(&self_check_snapshot),
                    self_check_overlay,
                )
            } else if variant == DASHBOARD_VARIANT {
                front_panel_scene::render_dashboard_shell(
                    painter,
                    &model,
                    variant,
                    dashboard_shell,
                    Some(&self_check_snapshot),
                )?;
                if dashboard_shell.page == DashboardPrimaryPage::DashboardHome
                    && dashboard_shell.dashboard_route == DashboardRoute::Home
                {
                    if let Some(alert) = alert_indicator {
                        front_panel_scene::draw_dashboard_alert_preview_indicator(
                            painter,
                            variant,
                            alert.severity,
                            alert.sound,
                            frame_no,
                        )?;
                    }
                }
                Ok(())
            } else {
                front_panel_scene::render_frame_with_dashboard_route_overlay(
                    painter,
                    &model,
                    variant,
                    dashboard_route,
                    Some(&self_check_snapshot),
                    self_check_overlay,
                )
            }
        })
    }

    #[cfg(feature = "panel-async")]
    async fn render_inputs(&mut self, snapshot: InputSnapshot) -> Result<(), esp_hal::spi::Error> {
        if let Some((reset_cause, abnormal_boots)) = self.firmware_safe_mode {
            let variant = self.ui_variant;
            return self
                .render_scene(|painter| {
                    front_panel_scene::render_firmware_safe_mode(
                        painter,
                        variant,
                        reset_cause,
                        abnormal_boots,
                    )
                })
                .await;
        }
        let model = self.snapshot_to_model(snapshot);
        let variant = self.ui_variant;
        let dashboard_shell = self.dashboard_shell_state();
        let dashboard_route = self.dashboard_route;
        let self_check_snapshot = self.self_check_snapshot;
        let self_check_overlay = self.self_check_overlay;
        let alert_screen = self.alert_screen;
        let alert_items = self.alert_items;
        let alert_count = self.alert_count;
        let alert_selected = self.alert_selected;
        let alert_detail = self.alert_detail;
        let alert_indicator = self.alert_indicator();
        let frame_no = self.frame_no;
        self.render_scene(|painter| {
            if variant == DASHBOARD_VARIANT && alert_screen == AlertScreen::List {
                front_panel_scene::render_alert_list_preview(
                    painter,
                    variant,
                    &alert_items[..alert_count],
                    alert_selected,
                    alert_list_top(alert_selected, alert_count),
                    false,
                )
            } else if variant == DASHBOARD_VARIANT && matches!(alert_screen, AlertScreen::Detail(_))
            {
                front_panel_scene::render_alert_detail_preview(
                    painter,
                    variant,
                    alert_detail.unwrap_or_else(|| {
                        AlertPreviewItem::cleared(AlertPreviewKind::MainsAbsentDc)
                    }),
                    false,
                )
            } else if variant == DASHBOARD_VARIANT
                && self_check_overlay == SelfCheckOverlay::ManualChargeLoopbackConfirm
            {
                front_panel_scene::render_frame_with_dashboard_route_overlay(
                    painter,
                    &model,
                    variant,
                    dashboard_route,
                    Some(&self_check_snapshot),
                    self_check_overlay,
                )
            } else if variant == DASHBOARD_VARIANT {
                front_panel_scene::render_dashboard_shell(
                    painter,
                    &model,
                    variant,
                    dashboard_shell,
                    Some(&self_check_snapshot),
                )?;
                if dashboard_shell.page == DashboardPrimaryPage::DashboardHome
                    && dashboard_shell.dashboard_route == DashboardRoute::Home
                {
                    if let Some(alert) = alert_indicator {
                        front_panel_scene::draw_dashboard_alert_preview_indicator(
                            painter,
                            variant,
                            alert.severity,
                            alert.sound,
                            frame_no,
                        )?;
                    }
                }
                Ok(())
            } else {
                front_panel_scene::render_frame_with_dashboard_route_overlay(
                    painter,
                    &model,
                    variant,
                    dashboard_route,
                    Some(&self_check_snapshot),
                    self_check_overlay,
                )
            }
        })
        .await
    }
}

fn alert_preview_item(alert: mains_aegis_firmware::active_alerts::ActiveAlert) -> AlertPreviewItem {
    AlertPreviewItem::active_with_instance_id(
        preview_kind_for_alert(alert.alert_id),
        alert.instance_id,
        match alert.severity {
            AlertSeverity::Warning => AlertPreviewSeverity::Warning,
            AlertSeverity::Critical => AlertPreviewSeverity::Critical,
        },
        match alert.sound {
            AlertSoundState::Audible => AlertPreviewSoundState::Audible,
            AlertSoundState::Muted => AlertPreviewSoundState::Muted,
            AlertSoundState::SystemSilent => AlertPreviewSoundState::SystemSilent,
            AlertSoundState::PolicySilent => AlertPreviewSoundState::PolicySilent,
        },
    )
}

const fn preview_kind_for_alert(id: AlertId) -> AlertPreviewKind {
    match id {
        AlertId::MainsAbsentDc => AlertPreviewKind::MainsAbsentDc,
        AlertId::HighStress => AlertPreviewKind::HighStress,
        AlertId::BatteryLowNoMains => AlertPreviewKind::BatteryLowNoMains,
        AlertId::BatteryLowWithMains => AlertPreviewKind::BatteryLowWithMains,
        AlertId::ShutdownProtection => AlertPreviewKind::ShutdownProtection,
        AlertId::IoOverVoltage => AlertPreviewKind::IoOverVoltage,
        AlertId::IoOverCurrent => AlertPreviewKind::IoOverCurrent,
        AlertId::ModuleFault => AlertPreviewKind::ModuleFault,
        AlertId::BatteryProtection => AlertPreviewKind::BatteryProtection,
    }
}

const fn alert_id_for_preview(kind: AlertPreviewKind) -> AlertId {
    match kind {
        AlertPreviewKind::MainsAbsentDc => AlertId::MainsAbsentDc,
        AlertPreviewKind::HighStress => AlertId::HighStress,
        AlertPreviewKind::BatteryLowNoMains => AlertId::BatteryLowNoMains,
        AlertPreviewKind::BatteryLowWithMains => AlertId::BatteryLowWithMains,
        AlertPreviewKind::ShutdownProtection => AlertId::ShutdownProtection,
        AlertPreviewKind::IoOverVoltage => AlertId::IoOverVoltage,
        AlertPreviewKind::IoOverCurrent => AlertId::IoOverCurrent,
        AlertPreviewKind::ModuleFault => AlertId::ModuleFault,
        AlertPreviewKind::BatteryProtection => AlertId::BatteryProtection,
    }
}

fn alert_list_top(selected: usize, count: usize) -> usize {
    selected.saturating_sub(1).min(count.saturating_sub(3))
}

fn variant_name(variant: UiVariant) -> &'static str {
    match variant {
        UiVariant::InstrumentA => "A",
        UiVariant::InstrumentB => "B",
        UiVariant::RetroC => "C",
        UiVariant::InstrumentD => "D",
    }
}

fn dashboard_route_name(route: DashboardRoute) -> &'static str {
    match route {
        DashboardRoute::Home => "home",
        DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::Cells) => "detail_cells",
        DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::BmsDetail) => "detail_bms",
        DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::BatteryFlow) => {
            "detail_battery_flow"
        }
        DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::Output) => "detail_output",
        DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::Charger) => "detail_charger",
        DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::Thermal) => "detail_thermal",
        DashboardRoute::Detail(front_panel_scene::DashboardDetailPage::Wifi) => "detail_wifi",
        DashboardRoute::ManualCharge => "manual_charge",
    }
}

fn dashboard_page_name(page: DashboardPrimaryPage) -> &'static str {
    match page {
        DashboardPrimaryPage::DashboardHome => "dashboard_home",
        DashboardPrimaryPage::Menu => "menu",
        DashboardPrimaryPage::BeeperSettings => "audio",
    }
}

fn dashboard_menu_target_offset_y(page: DashboardPrimaryPage) -> i16 {
    match page {
        DashboardPrimaryPage::DashboardHome => 0,
        DashboardPrimaryPage::Menu | DashboardPrimaryPage::BeeperSettings => {
            front_panel_scene::UI_H as i16
        }
    }
}

fn dashboard_page_transition_is_animated(
    from: DashboardPrimaryPage,
    to: DashboardPrimaryPage,
) -> bool {
    matches!(
        (from, to),
        (
            DashboardPrimaryPage::DashboardHome,
            DashboardPrimaryPage::Menu
        ) | (
            DashboardPrimaryPage::Menu,
            DashboardPrimaryPage::DashboardHome
        )
    )
}

fn vertical_gesture_direction_name(direction: VerticalGestureDirection) -> &'static str {
    match direction {
        VerticalGestureDirection::Up => "up",
        VerticalGestureDirection::Down => "down",
    }
}

fn dashboard_home_focus_name(focus: DashboardHomeFocus) -> &'static str {
    match focus {
        DashboardHomeFocus::Output => "output",
        DashboardHomeFocus::Thermal => "thermal",
        DashboardHomeFocus::Cells => "cells",
        DashboardHomeFocus::Charger => "charger",
        DashboardHomeFocus::BatteryFlow => "battery_flow",
    }
}

fn menu_item_name(item: MenuItem) -> &'static str {
    match item {
        MenuItem::Dashboard => "dashboard",
        MenuItem::Beeper => "audio",
    }
}

fn menu_touch_target_name(target: DashboardMenuTouchTarget) -> &'static str {
    match target {
        DashboardMenuTouchTarget::Previous => "previous",
        DashboardMenuTouchTarget::Next => "next",
        DashboardMenuTouchTarget::Dashboard => "dashboard",
        DashboardMenuTouchTarget::Beeper => "audio",
    }
}

fn beeper_settings_touch_target_name(target: BeeperSettingsTouchTarget) -> &'static str {
    match target {
        BeeperSettingsTouchTarget::Back => "back",
        BeeperSettingsTouchTarget::Target(BeeperSettingTarget::Action) => "target_action",
        BeeperSettingsTouchTarget::Target(BeeperSettingTarget::System) => "target_system",
        BeeperSettingsTouchTarget::Volume {
            target: BeeperSettingTarget::Action,
            ..
        } => "volume_action",
        BeeperSettingsTouchTarget::Volume {
            target: BeeperSettingTarget::System,
            ..
        } => "volume_system",
    }
}

fn beeper_target_name(target: BeeperSettingTarget) -> &'static str {
    match target {
        BeeperSettingTarget::Action => "action",
        BeeperSettingTarget::System => "system",
    }
}

fn dashboard_home_focus_for_touch_target(
    target: DashboardTouchTarget,
) -> Option<DashboardHomeFocus> {
    match target {
        DashboardTouchTarget::HomeOutput => Some(DashboardHomeFocus::Output),
        DashboardTouchTarget::HomeThermal => Some(DashboardHomeFocus::Thermal),
        DashboardTouchTarget::HomeCells => Some(DashboardHomeFocus::Cells),
        DashboardTouchTarget::HomeCharger => Some(DashboardHomeFocus::Charger),
        DashboardTouchTarget::HomeBatteryFlow => Some(DashboardHomeFocus::BatteryFlow),
        _ => None,
    }
}

fn dashboard_touch_target_name(target: DashboardTouchTarget) -> &'static str {
    match target {
        DashboardTouchTarget::HomeWifi => "home_wifi",
        DashboardTouchTarget::HomeOutput => "home_output",
        DashboardTouchTarget::HomeThermal => "home_thermal",
        DashboardTouchTarget::HomeCells => "home_cells",
        DashboardTouchTarget::HomeCharger => "home_charger",
        DashboardTouchTarget::HomeBatteryFlow => "home_battery_flow",
        DashboardTouchTarget::DetailBack => "detail_back",
        DashboardTouchTarget::CellsAdvancedEntry => "cells_advanced_entry",
        DashboardTouchTarget::CellsAdvancedBack => "cells_advanced_back",
        DashboardTouchTarget::ChargerManualEntry => "charger_manual_entry",
        DashboardTouchTarget::ManualBack => "manual_back",
        DashboardTouchTarget::ManualTarget3V7 => "manual_target_3v7",
        DashboardTouchTarget::ManualTarget80 => "manual_target_80",
        DashboardTouchTarget::ManualTarget100 => "manual_target_100",
        DashboardTouchTarget::ManualSpeed100 => "manual_speed_100",
        DashboardTouchTarget::ManualSpeed500 => "manual_speed_500",
        DashboardTouchTarget::ManualTimer1h => "manual_timer_1h",
        DashboardTouchTarget::ManualTimer2h => "manual_timer_2h",
        DashboardTouchTarget::ManualTimer6h => "manual_timer_6h",
        DashboardTouchTarget::ManualStart => "manual_start",
        DashboardTouchTarget::ManualStop => "manual_stop",
    }
}

fn dashboard_manual_action_uses_stop(snapshot: &SelfCheckUiSnapshot) -> bool {
    snapshot.dashboard_detail.manual_charge.runtime.active
}

fn manual_charge_ui_action_name(action: ManualChargeUiAction) -> &'static str {
    match action {
        ManualChargeUiAction::SetTarget(front_panel_scene::ManualChargeTarget::Pack3V7) => {
            "set_target_3v7"
        }
        ManualChargeUiAction::SetTarget(front_panel_scene::ManualChargeTarget::Rsoc80) => {
            "set_target_80"
        }
        ManualChargeUiAction::SetTarget(front_panel_scene::ManualChargeTarget::Full100) => {
            "set_target_100"
        }
        ManualChargeUiAction::SetSpeed(front_panel_scene::ManualChargeSpeed::Ma100) => {
            "set_speed_100"
        }
        ManualChargeUiAction::SetSpeed(front_panel_scene::ManualChargeSpeed::Ma500) => {
            "set_speed_500"
        }
        ManualChargeUiAction::SetTimerLimit(front_panel_scene::ManualChargeTimerLimit::H1) => {
            "set_timer_1h"
        }
        ManualChargeUiAction::SetTimerLimit(front_panel_scene::ManualChargeTimerLimit::H2) => {
            "set_timer_2h"
        }
        ManualChargeUiAction::SetTimerLimit(front_panel_scene::ManualChargeTimerLimit::H6) => {
            "set_timer_6h"
        }
        ManualChargeUiAction::SetPowerPath(front_panel_scene::ManualChargePowerPath::Auto) => {
            "set_power_path_auto"
        }
        ManualChargeUiAction::SetPowerPath(front_panel_scene::ManualChargePowerPath::DcIn) => {
            "set_power_path_dcin"
        }
        ManualChargeUiAction::SetPowerPath(front_panel_scene::ManualChargePowerPath::UsbC) => {
            "set_power_path_usbc"
        }
        ManualChargeUiAction::Start => "start",
        ManualChargeUiAction::StartConfirmedLoopback => "start_confirmed_loopback",
        ManualChargeUiAction::Stop => "stop",
    }
}

fn log_self_check_snapshot_transition(previous: &SelfCheckUiSnapshot, next: &SelfCheckUiSnapshot) {
    let summary_changed = previous.mode != next.mode
        || previous.gc9307 != next.gc9307
        || previous.tca6408a != next.tca6408a
        || previous.fusb302 != next.fusb302
        || previous.ina3221 != next.ina3221
        || previous.bq25792 != next.bq25792
        || previous.bq40z50 != next.bq40z50
        || previous.tps_a != next.tps_a
        || previous.tps_b != next.tps_b
        || previous.tmp_a != next.tmp_a
        || previous.tmp_b != next.tmp_b;
    if summary_changed {
        defmt::info!(
            "ui: self_check summary mode={} gc9307={} tca6408a={} fusb302={} ina3221={} bq25792={} bq40z50={} tps_a={} tps_b={} tmp_a={} tmp_b={}",
            ups_mode_name(next.mode),
            self_check_comm_state_name(next.gc9307),
            self_check_comm_state_name(next.tca6408a),
            self_check_comm_state_name(next.fusb302),
            self_check_comm_state_name(next.ina3221),
            self_check_comm_state_name(next.bq25792),
            self_check_comm_state_name(next.bq40z50),
            front_panel_scene::self_check_tps_a_summary_name(next),
            front_panel_scene::self_check_tps_b_summary_name(next),
            self_check_comm_state_name(next.tmp_a),
            self_check_comm_state_name(next.tmp_b)
        );
    }

    let power_detail_changed = previous.fusb302_vbus_present != next.fusb302_vbus_present
        || previous.bq25792_allow_charge != next.bq25792_allow_charge
        || previous.bq25792_ichg_ma != next.bq25792_ichg_ma
        || previous.bq25792_vbat_present != next.bq25792_vbat_present
        || previous.bq40z50_soc_pct != next.bq40z50_soc_pct
        || previous.bq40z50_rca_alarm != next.bq40z50_rca_alarm
        || previous.bq40z50_no_battery != next.bq40z50_no_battery
        || previous.bq40z50_discharge_ready != next.bq40z50_discharge_ready
        || previous.bq40z50_issue_detail != next.bq40z50_issue_detail
        || previous.bq40z50_recovery_action != next.bq40z50_recovery_action
        || previous.bq40z50_last_result != next.bq40z50_last_result;
    if power_detail_changed {
        defmt::info!(
            "ui: self_check power_detail vbus_present={=?} chg_allow={=?} chg_ichg_ma={=?} vbat_present={=?} bq40_soc_pct={=?} bq40_rca_alarm={=?} bq40_no_battery={=?} bq40_dsg_ready={=?} bq40_issue_detail={=?} bq40_recovery_action={} bq40_last_result={}",
            next.fusb302_vbus_present,
            next.bq25792_allow_charge,
            next.bq25792_ichg_ma,
            next.bq25792_vbat_present,
            next.bq40z50_soc_pct,
            next.bq40z50_rca_alarm,
            next.bq40z50_no_battery,
            next.bq40z50_discharge_ready,
            next.bq40z50_issue_detail,
            bms_recovery_ui_action_option_name(next.bq40z50_recovery_action),
            bms_result_option_name(next.bq40z50_last_result)
        );
    }
}

fn overlay_name(overlay: SelfCheckOverlay) -> &'static str {
    match overlay {
        SelfCheckOverlay::None => "none",
        SelfCheckOverlay::ManualChargeLoopbackConfirm => "manual_loopback_confirm",
        SelfCheckOverlay::BmsActivateConfirm => "confirm_activation",
        SelfCheckOverlay::BmsActivateProgress => "progress_activation",
        SelfCheckOverlay::BmsDischargeAuthorizeConfirm => "confirm_discharge",
        SelfCheckOverlay::BmsDischargeAuthorizeProgress => "progress_discharge",
        SelfCheckOverlay::BmsLowVoltagePrechargeConfirm => "confirm_uv_precharge",
        SelfCheckOverlay::BmsLowVoltagePrechargeProgress => "progress_uv_precharge",
        SelfCheckOverlay::BmsLowVoltagePrechargeResult(..) => "result_uv_precharge",
        SelfCheckOverlay::BmsActivateResult(front_panel_scene::BmsResultKind::Success) => {
            "result_success"
        }
        SelfCheckOverlay::BmsActivateResult(front_panel_scene::BmsResultKind::NoBattery) => {
            "result_no_battery"
        }
        SelfCheckOverlay::BmsActivateResult(front_panel_scene::BmsResultKind::RomMode) => {
            "result_rom_mode"
        }
        SelfCheckOverlay::BmsActivateResult(front_panel_scene::BmsResultKind::Abnormal) => {
            "result_abnormal"
        }
        SelfCheckOverlay::BmsActivateResult(front_panel_scene::BmsResultKind::NotDetected) => {
            "result_not_detected"
        }
        SelfCheckOverlay::HardwareIssue(target) => self_check_hardware_target_name(target),
    }
}

fn self_check_hardware_target_name(target: SelfCheckHardwareTarget) -> &'static str {
    match target {
        SelfCheckHardwareTarget::Gc9307 => "gc9307",
        SelfCheckHardwareTarget::Tca6408a => "tca6408a",
        SelfCheckHardwareTarget::Fusb302 => "fusb302",
        SelfCheckHardwareTarget::Ina3221 => "ina3221",
        SelfCheckHardwareTarget::Bq25792 => "bq25792",
        SelfCheckHardwareTarget::Bq40z50 => "bq40z50",
        SelfCheckHardwareTarget::TpsA => "tps_a",
        SelfCheckHardwareTarget::TpsB => "tps_b",
        SelfCheckHardwareTarget::TmpA => "tmp_a",
        SelfCheckHardwareTarget::TmpB => "tmp_b",
    }
}

fn ups_mode_name(mode: UpsMode) -> &'static str {
    match mode {
        UpsMode::Off => "off",
        UpsMode::Standby => "standby",
        UpsMode::Supplement => "supplement",
        UpsMode::Backup => "backup",
        UpsMode::Blocked => "blocked",
    }
}

fn self_check_comm_state_name(state: SelfCheckCommState) -> &'static str {
    match state {
        SelfCheckCommState::Pending => "pending",
        SelfCheckCommState::Ok => "ok",
        SelfCheckCommState::Warn => "warn",
        SelfCheckCommState::Err => "err",
        SelfCheckCommState::NotAvailable => "na",
    }
}

fn bms_result_name(result: BmsResultKind) -> &'static str {
    match result {
        BmsResultKind::Success => "success",
        BmsResultKind::NoBattery => "no_battery",
        BmsResultKind::RomMode => "rom_mode",
        BmsResultKind::Abnormal => "abnormal",
        BmsResultKind::NotDetected => "not_detected",
    }
}

fn bms_result_option_name(result: Option<BmsResultKind>) -> &'static str {
    result.map_or("none", bms_result_name)
}

fn bms_recovery_ui_action_name(action: BmsRecoveryUiAction) -> &'static str {
    match action {
        BmsRecoveryUiAction::Activation => "activation",
        BmsRecoveryUiAction::DischargeAuthorization => "discharge_authorization",
        BmsRecoveryUiAction::LowVoltagePrecharge => "low_voltage_precharge",
    }
}

fn bms_recovery_ui_action_option_name(action: Option<BmsRecoveryUiAction>) -> &'static str {
    action.map_or("none", bms_recovery_ui_action_name)
}

fn current_recovery_overlay_action(
    overlay: SelfCheckOverlay,
    recovery_overlay: Option<SelfCheckOverlay>,
) -> Option<BmsRecoveryUiAction> {
    match overlay {
        SelfCheckOverlay::BmsActivateConfirm | SelfCheckOverlay::BmsActivateProgress => {
            Some(BmsRecoveryUiAction::Activation)
        }
        SelfCheckOverlay::BmsDischargeAuthorizeConfirm
        | SelfCheckOverlay::BmsDischargeAuthorizeProgress => {
            Some(BmsRecoveryUiAction::DischargeAuthorization)
        }
        SelfCheckOverlay::BmsLowVoltagePrechargeConfirm
        | SelfCheckOverlay::BmsLowVoltagePrechargeProgress => {
            Some(BmsRecoveryUiAction::LowVoltagePrecharge)
        }
        SelfCheckOverlay::BmsActivateResult(..)
        | SelfCheckOverlay::BmsLowVoltagePrechargeResult(..)
        | SelfCheckOverlay::HardwareIssue(..)
        | SelfCheckOverlay::ManualChargeLoopbackConfirm
        | SelfCheckOverlay::None => match recovery_overlay {
            Some(SelfCheckOverlay::BmsActivateConfirm) => Some(BmsRecoveryUiAction::Activation),
            Some(SelfCheckOverlay::BmsDischargeAuthorizeConfirm) => {
                Some(BmsRecoveryUiAction::DischargeAuthorization)
            }
            Some(SelfCheckOverlay::BmsLowVoltagePrechargeConfirm) => {
                Some(BmsRecoveryUiAction::LowVoltagePrecharge)
            }
            _ => None,
        },
    }
}

fn bms_activation_state_name(state: BmsActivationState) -> &'static str {
    match state {
        BmsActivationState::Idle => "idle",
        BmsActivationState::Pending => "pending",
        BmsActivationState::Result(result) => match result {
            BmsResultKind::Success => "result_success",
            BmsResultKind::NoBattery => "result_no_battery",
            BmsResultKind::RomMode => "result_rom_mode",
            BmsResultKind::Abnormal => "result_abnormal",
            BmsResultKind::NotDetected => "result_not_detected",
        },
    }
}

fn init_state_name(state: InitState) -> &'static str {
    match state {
        InitState::Disabled => "disabled",
        InitState::Ready => "ready",
    }
}

fn display_power_mode_name(mode: DisplayPowerMode) -> &'static str {
    match mode {
        DisplayPowerMode::Awake => "awake",
        DisplayPowerMode::Dimmed => "dimmed",
        DisplayPowerMode::Sleeping => "sleeping",
        DisplayPowerMode::BacklightOff => "backlight_off",
    }
}

#[allow(dead_code)]
fn orientation_label(orientation: Orientation) -> &'static str {
    match orientation {
        Orientation::Portrait => "ORI: PORTRAIT (MADCTL=0x40)",
        Orientation::Landscape => "ORI: LANDSCAPE (MADCTL=0x20)",
        Orientation::PortraitSwapped => "ORI: PORTRAIT_SWAP (MADCTL=0x80)",
        Orientation::LandscapeSwapped => "ORI: LANDSCAPE_SWAP (MADCTL=0xE0)",
    }
}

/// SPI driver mode of the panel bus: blocking by default, DMA-interrupt driven
/// under `panel-async`.
#[cfg(not(feature = "panel-async"))]
type PanelSpiMode = Blocking;
#[cfg(feature = "panel-async")]
type PanelSpiMode = Async;

struct PanelIo {
    spi: SpiDma<'static, PanelSpiMode>,
    dc: Flex<'static>,
}

impl PanelIo {
    fn configure_dc(&mut self) {
        self.dc.apply_output_config(
            &OutputConfig::default()
                .with_drive_mode(DriveMode::PushPull)
                .with_pull(Pull::None),
        );
        self.dc.set_input_enable(true);
        self.dc.set_low();
        self.dc.set_output_enable(true);
    }

    fn apply_runtime_config(&mut self) {
        let cfg = esp_hal::spi::master::Config::default()
            .with_frequency(Rate::from_mhz(PANEL_RUNTIME_SPI_FREQ_MHZ))
            .with_mode(Mode::_0);
        self.spi
            .apply_config(&cfg)
            .expect("display runtime spi config should be valid");
        defmt::info!(
            "ui: display runtime path mode=dma freq_mhz={} staging_bytes={}",
            PANEL_RUNTIME_SPI_FREQ_MHZ,
            DMA_STAGING_BYTES
        );
    }

    /// Push bytes over SPI. The only place that names the bus flavour.
    #[cfg(not(feature = "panel-async"))]
    fn write_bytes(&mut self, bytes: &[u8]) -> Result<(), esp_hal::spi::Error> {
        self.spi.write(bytes)
    }

    #[cfg(feature = "panel-async")]
    async fn write_bytes(&mut self, bytes: &[u8]) -> Result<(), esp_hal::spi::Error> {
        self.spi.write_async(bytes).await
    }

    #[cfg(not(feature = "panel-async"))]
    fn write_cmd(&mut self, cmd: u8) -> Result<(), esp_hal::spi::Error> {
        self.dc.set_low();
        self.write_bytes(&[cmd])
    }

    #[cfg(not(feature = "panel-async"))]
    fn write_data(&mut self, data: &[u8]) -> Result<(), esp_hal::spi::Error> {
        self.dc.set_high();
        self.write_bytes(data)
    }

    #[cfg(feature = "panel-async")]
    async fn write_cmd(&mut self, cmd: u8) -> Result<(), esp_hal::spi::Error> {
        self.dc.set_low();
        self.write_bytes(&[cmd]).await
    }

    #[cfg(feature = "panel-async")]
    async fn write_data(&mut self, data: &[u8]) -> Result<(), esp_hal::spi::Error> {
        self.dc.set_high();
        self.write_bytes(data).await
    }

    #[cfg(not(feature = "panel-async"))]
    fn sleep_display(&mut self) -> Result<(), esp_hal::spi::Error> {
        self.write_cmd(CMD_DISPLAY_OFF)?;
        self.write_cmd(CMD_SLEEP_IN)
    }

    #[cfg(not(feature = "panel-async"))]
    fn wake_display(&mut self) -> Result<(), esp_hal::spi::Error> {
        self.write_cmd(CMD_SLEEP_OUT)?;
        busy_wait(Duration::from_millis(120));
        self.write_cmd(CMD_DISPLAY_ON)
    }

    #[cfg(feature = "panel-async")]
    async fn sleep_display(&mut self) -> Result<(), esp_hal::spi::Error> {
        self.write_cmd(CMD_DISPLAY_OFF).await?;
        self.write_cmd(CMD_SLEEP_IN).await
    }

    #[cfg(feature = "panel-async")]
    async fn wake_display(&mut self) -> Result<(), esp_hal::spi::Error> {
        self.write_cmd(CMD_SLEEP_OUT).await?;
        delay_for(Duration::from_millis(120)).await;
        self.write_cmd(CMD_DISPLAY_ON).await
    }

    #[cfg(not(feature = "panel-async"))]
    fn set_window(
        &mut self,
        x0: u16,
        y0: u16,
        x1: u16,
        y1: u16,
    ) -> Result<(), esp_hal::spi::Error> {
        let sx = x0.saturating_add(OFFSET_X);
        let sy = y0.saturating_add(OFFSET_Y);
        let ex = x1.saturating_add(OFFSET_X);
        let ey = y1.saturating_add(OFFSET_Y);

        self.write_cmd(CMD_CASET)?;
        self.write_data(&u16_be_pair(sx, ex))?;
        self.write_cmd(CMD_RASET)?;
        self.write_data(&u16_be_pair(sy, ey))?;
        Ok(())
    }

    #[cfg(not(feature = "panel-async"))]
    fn present(
        &mut self,
        display_buffers: &mut DisplayBuffers,
        dirty_rows: &mut DirtyRows,
    ) -> Result<(), esp_hal::spi::Error> {
        if dirty_rows.any() {
            let source = display_buffers.render();
            for band in dirty_rows.bands() {
                let start = band.start_row * FRAME_WIDTH;
                let pixels = band.row_count * FRAME_WIDTH;
                let byte_len = pixels * core::mem::size_of::<u16>();
                let band_bytes = unsafe {
                    core::slice::from_raw_parts(
                        source[start..start + pixels].as_ptr().cast(),
                        byte_len,
                    )
                };
                self.set_window(
                    0,
                    band.start_row as u16,
                    (FRAME_WIDTH - 1) as u16,
                    (band.start_row + band.row_count - 1) as u16,
                )?;
                self.write_cmd(CMD_RAMWR)?;
                self.write_data(band_bytes)?;
            }
        }

        display_buffers.commit_present();
        dirty_rows.clear();
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn set_window(
        &mut self,
        x0: u16,
        y0: u16,
        x1: u16,
        y1: u16,
    ) -> Result<(), esp_hal::spi::Error> {
        let sx = x0.saturating_add(OFFSET_X);
        let sy = y0.saturating_add(OFFSET_Y);
        let ex = x1.saturating_add(OFFSET_X);
        let ey = y1.saturating_add(OFFSET_Y);

        self.write_cmd(CMD_CASET).await?;
        self.write_data(&u16_be_pair(sx, ex)).await?;
        self.write_cmd(CMD_RASET).await?;
        self.write_data(&u16_be_pair(sy, ey)).await?;
        Ok(())
    }

    #[cfg(feature = "panel-async")]
    async fn present(
        &mut self,
        display_buffers: &mut DisplayBuffers,
        dirty_rows: &mut DirtyRows,
    ) -> Result<(), esp_hal::spi::Error> {
        if dirty_rows.any() {
            let source = display_buffers.render();
            for band in dirty_rows.bands() {
                let start = band.start_row * FRAME_WIDTH;
                let pixels = band.row_count * FRAME_WIDTH;
                let byte_len = pixels * core::mem::size_of::<u16>();
                let band_bytes = unsafe {
                    core::slice::from_raw_parts(
                        source[start..start + pixels].as_ptr().cast(),
                        byte_len,
                    )
                };
                self.set_window(
                    0,
                    band.start_row as u16,
                    (FRAME_WIDTH - 1) as u16,
                    (band.start_row + band.row_count - 1) as u16,
                )
                .await?;
                self.write_cmd(CMD_RAMWR).await?;
                self.write_data(band_bytes).await?;
            }
        }

        display_buffers.commit_present();
        dirty_rows.clear();
        Ok(())
    }
}

struct FrameBufferPainter<'a> {
    frame: &'a mut [u16],
    dirty_rows: &'a mut DirtyRows,
}

impl<'a> FrameBufferPainter<'a> {
    fn new(frame: &'a mut [u16], dirty_rows: &'a mut DirtyRows) -> Self {
        Self { frame, dirty_rows }
    }
}

impl UiPainter for FrameBufferPainter<'_> {
    type Error = esp_hal::spi::Error;

    fn fill_rect(
        &mut self,
        x: u16,
        y: u16,
        w: u16,
        h: u16,
        rgb565: u16,
    ) -> Result<(), Self::Error> {
        if w == 0 || h == 0 {
            return Ok(());
        }

        let x0 = x as usize;
        let y0 = y as usize;
        if x0 >= FRAME_WIDTH || y0 >= FRAME_HEIGHT {
            return Ok(());
        }

        let x1 = x0.saturating_add(w as usize).min(FRAME_WIDTH);
        let y1 = y0.saturating_add(h as usize).min(FRAME_HEIGHT);
        if x1 <= x0 || y1 <= y0 {
            return Ok(());
        }

        let stored_color = rgb565.to_be();
        self.dirty_rows.mark_range(y0, y1 - y0);
        for row in y0..y1 {
            let start = row * FRAME_WIDTH + x0;
            let end = row * FRAME_WIDTH + x1;
            self.frame[start..end].fill(stored_color);
        }

        Ok(())
    }
}

struct LocalDelayTimer;

#[cfg(not(feature = "panel-async"))]
impl GcTimer for LocalDelayTimer {
    fn after_millis(milliseconds: u64) -> impl core::future::Future<Output = ()> {
        busy_wait(Duration::from_millis(milliseconds));
        core::future::ready(())
    }
}

#[cfg(feature = "panel-async")]
impl GcTimer for LocalDelayTimer {
    fn after_millis(milliseconds: u64) -> impl core::future::Future<Output = ()> {
        embassy_time::Timer::after(embassy_time::Duration::from_millis(milliseconds))
    }
}

struct NullRstPin;

impl embedded_hal::digital::ErrorType for NullRstPin {
    type Error = Infallible;
}

impl OutputPin for NullRstPin {
    fn set_low(&mut self) -> Result<(), Self::Error> {
        Ok(())
    }

    fn set_high(&mut self) -> Result<(), Self::Error> {
        Ok(())
    }
}

struct DcPin<'a> {
    pin: &'a mut Flex<'static>,
}

impl embedded_hal::digital::ErrorType for DcPin<'_> {
    type Error = Infallible;
}

impl OutputPin for DcPin<'_> {
    fn set_low(&mut self) -> Result<(), Self::Error> {
        self.pin.set_low();
        Ok(())
    }

    fn set_high(&mut self) -> Result<(), Self::Error> {
        self.pin.set_high();
        Ok(())
    }
}

struct NoCsSpiDevice<'a, BUS> {
    bus: &'a mut BUS,
}

#[cfg(not(feature = "panel-async"))]
impl<BUS> embedded_hal::spi::ErrorType for NoCsSpiDevice<'_, BUS>
where
    BUS: SpiBus<Error = esp_hal::spi::Error>,
{
    type Error = esp_hal::spi::Error;
}

#[cfg(not(feature = "panel-async"))]
impl<BUS> SpiDevice for NoCsSpiDevice<'_, BUS>
where
    BUS: SpiBus<Error = esp_hal::spi::Error>,
{
    fn transaction(&mut self, operations: &mut [Operation<'_, u8>]) -> Result<(), Self::Error> {
        for op in operations {
            match op {
                Operation::Read(buf) => self.bus.read(buf)?,
                Operation::Write(buf) => self.bus.write(buf)?,
                Operation::Transfer(read, write) => {
                    let count = core::cmp::min(read.len(), write.len());
                    self.bus.transfer(&mut read[..count], &write[..count])?;
                }
                Operation::TransferInPlace(buf) => self.bus.transfer_in_place(buf)?,
                Operation::DelayNs(ns) => {
                    let micros = (*ns as u64).saturating_add(999) / 1000;
                    if micros > 0 {
                        busy_wait(Duration::from_micros(micros));
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(feature = "panel-async")]
impl<BUS> embedded_hal_async::spi::ErrorType for NoCsSpiDevice<'_, BUS>
where
    BUS: AsyncSpiBus<Error = esp_hal::spi::Error>,
{
    type Error = esp_hal::spi::Error;
}

#[cfg(feature = "panel-async")]
impl<BUS> AsyncSpiDevice for NoCsSpiDevice<'_, BUS>
where
    BUS: AsyncSpiBus<Error = esp_hal::spi::Error>,
{
    async fn transaction(
        &mut self,
        operations: &mut [AsyncOperation<'_, u8>],
    ) -> Result<(), Self::Error> {
        for op in operations {
            match op {
                AsyncOperation::Read(buf) => self.bus.read(buf).await?,
                AsyncOperation::Write(buf) => self.bus.write(buf).await?,
                AsyncOperation::Transfer(read, write) => {
                    let count = core::cmp::min(read.len(), write.len());
                    self.bus
                        .transfer(&mut read[..count], &write[..count])
                        .await?;
                }
                AsyncOperation::TransferInPlace(buf) => self.bus.transfer_in_place(buf).await?,
                AsyncOperation::DelayNs(ns) => {
                    let micros = (*ns as u64).saturating_add(999) / 1000;
                    if micros > 0 {
                        delay_for(Duration::from_micros(micros)).await;
                    }
                }
            }
        }
        Ok(())
    }
}

/// Spin-wait for `duration` on the current core.
///
/// Only the blocking build may call this directly; the async build spins from
/// short DCS delays inside `NoCsSpiDevice`, where yielding is impossible.
#[cfg_attr(feature = "panel-async", allow(dead_code))]
fn busy_wait(duration: Duration) {
    let start = Instant::now();
    while start.elapsed() < duration {}
}

/// Wait for `duration` without blocking the executor.
///
/// The async panel path yields instead of spinning: a spin would starve every
/// other task while the panel powers up or wakes from sleep.
async fn delay_for(duration: Duration) {
    #[cfg(feature = "panel-async")]
    {
        embassy_time::Timer::after(embassy_time::Duration::from_micros(
            duration.as_micros() as u64
        ))
        .await;
    }
    #[cfg(not(feature = "panel-async"))]
    {
        busy_wait(duration);
    }
}

fn u16_be_pair(a: u16, b: u16) -> [u8; 4] {
    let [a0, a1] = a.to_be_bytes();
    let [b0, b1] = b.to_be_bytes();
    [a0, a1, b0, b1]
}

fn i2c_error_kind(e: esp_hal::i2c::master::Error) -> &'static str {
    use esp_hal::i2c::master::Error;

    match e {
        Error::FifoExceeded => "i2c_fifo_exceeded",
        Error::AcknowledgeCheckFailed(_) => "i2c_nack",
        Error::Timeout => "i2c_timeout",
        Error::ArbitrationLost => "i2c_arb_lost",
        Error::ExecutionIncomplete => "i2c_exec_incomplete",
        _ => "i2c_other",
    }
}
