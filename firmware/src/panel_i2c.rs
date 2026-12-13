//! Single-owner I2C device wrapper for the async front-panel build.
//!
//! `embedded-hal-bus` 0.3 ships [`RefCellDevice`](embedded_hal_bus::i2c::RefCellDevice)
//! for the blocking [`embedded_hal::i2c::I2c`] trait only. The front panel shares
//! one bus between the TCA6408A expander, the CST816D touch controller, and the
//! FUSB302B PD controller, so the async build needs the same device-shaped
//! handle over a [`RefCell`].
//!
//! # Invariant
//!
//! The returned device borrows the bus for its whole lifetime and hands it out
//! one transaction at a time, so every I2C transaction is issued atomically with
//! respect to other holders of the same `RefCell`. A borrow is taken immediately
//! before the single awaited call on the inner bus and released immediately
//! after it, so no borrow is ever held across an await point that another future
//! on the same executor could run inside. Holders must not call back into this
//! device (or the same bus) from within one of its own operations; that would
//! re-enter the `RefCell` borrow and panic exactly as `RefCellDevice` does.

use core::cell::RefCell;

use embedded_hal_async::i2c::Operation;

/// `embedded-hal-async` I2C device over a shared, interior-mutable bus.
pub struct AsyncRefCellDevice<'a, T> {
    bus: &'a RefCell<T>,
}

impl<'a, T> AsyncRefCellDevice<'a, T> {
    /// Wrap a shared bus.
    pub const fn new(bus: &'a RefCell<T>) -> Self {
        Self { bus }
    }
}

impl<T> embedded_hal::i2c::ErrorType for AsyncRefCellDevice<'_, T>
where
    T: embedded_hal_async::i2c::I2c,
{
    type Error = T::Error;
}

impl<T> embedded_hal_async::i2c::I2c for AsyncRefCellDevice<'_, T>
where
    T: embedded_hal_async::i2c::I2c,
{
    async fn read(&mut self, address: u8, read: &mut [u8]) -> Result<(), Self::Error> {
        self.bus.borrow_mut().read(address, read).await
    }

    async fn write(&mut self, address: u8, write: &[u8]) -> Result<(), Self::Error> {
        self.bus.borrow_mut().write(address, write).await
    }

    async fn write_read(
        &mut self,
        address: u8,
        write: &[u8],
        read: &mut [u8],
    ) -> Result<(), Self::Error> {
        self.bus.borrow_mut().write_read(address, write, read).await
    }

    async fn transaction(
        &mut self,
        address: u8,
        operations: &mut [Operation<'_>],
    ) -> Result<(), Self::Error> {
        self.bus.borrow_mut().transaction(address, operations).await
    }
}
