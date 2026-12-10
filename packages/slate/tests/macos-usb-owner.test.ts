import { appNameFromPath, parseUsbOwner } from '@transport/usb/macos-usb-owner'
import { describe, expect, it } from 'vitest'

// As `ioreg -r -c IOUSBHostDevice -l -w0` prints a Nikon held by Studio next to a HID (Everest, Dec 2026).
const ioreg = `+-o USB Bus-powered Device@00100000  <class IOUSBHostDevice, id 0x100002d26>
  |   "idProduct" = 3432
  |   "idVendor" = 1356
  +-o IOUSBHostInterface@0  <class IOUSBHostInterface, id 0x100002d2f>
  | |   "UsbExclusiveOwner" = "AppleUserUSBHostHIDDevice"
+-o NIKON DSC Z6_3@01100000  <class IOUSBHostDevice, id 0x1000023b6>
  |   "USB Serial Number" = "0000003023406"
  |   "idVendor" = 1200
  |   "idProduct" = 1108
  |   "UsbExclusiveOwner" = "pid 15988, Electron"
  +-o IOUSBHostInterface@0  <class IOUSBHostInterface, id 0x1000023bc>
  | |   "UsbExclusiveOwner" = "pid 15988, Electron"
`

describe('macOS USB owner', () => {
    it('reads the pid and process holding the matching camera only', () => {
        expect(parseUsbOwner(ioreg, { vendorId: 1200, productId: 1108 })).toEqual({ pid: 15988, process: 'Electron' })
        expect(parseUsbOwner(ioreg, { vendorId: 1200, productId: 1108, serialNumber: '0000003023406' })).toBeDefined()
        expect(parseUsbOwner(ioreg, { vendorId: 1200, productId: 1108, serialNumber: '999' })).toBeUndefined()
        expect(parseUsbOwner(ioreg, { vendorId: 1356, productId: 3432 })).toBeUndefined()
    })

    it('names the app bundle, else the process', () => {
        expect(appNameFromPath('/Applications/Darkgrade Studio.app/Contents/MacOS/Electron', 'Electron')).toBe('Darkgrade Studio')
        expect(appNameFromPath('/usr/local/bin/gphoto2', 'gphoto2')).toBe('gphoto2')
    })
})
