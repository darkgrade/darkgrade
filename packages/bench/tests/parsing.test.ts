import { describe, expect, test } from 'vitest'
import { normalizeMac, parseCaptureAdapters, parseUsbDevices, portPath, portStatus } from '../src/parsing.ts'

describe('USB registry', () => {
    const registry = `
+-o Root  <class IORegistryEntry, id 0x100000100, retain 30>
  +-o USB3.1 Hub@00240000  <class IOUSBHostDevice, id 0x100020001, registered, matched, active, busy 0 (1 ms), retain 30>
  | |   "idVendor" = 8457
  | |   "idProduct" = 2082
  | |   "bDeviceClass" = 9
  | |   "locationID" = 2359296
  | |   "USB Product Name" = "USB3.1 Hub"
  | +-o NIKON DSC Z6_3@00243400  <class IOUSBHostDevice, id 0x100020231, registered, matched, active, busy 0 (317 ms), retain 138>
  |       "UsbLinkSpeed" = 10000000000
  |       "idProduct" = 1108
  |       "bDeviceClass" = 0
  |       "USB Product Name" = "NIKON DSC Z6_3"
  |       "locationID" = 2372608
  |       "idVendor" = 1200
  |       "USB Serial Number" = "0000001234567"
  +-o Canon Digital Camera@01100000  <class IOUSBHostDevice, id 0x100020f6e, registered, matched, active, busy 0 (17 ms), retain 31>
        "idVendor" = 1193
        "idProduct" = 13091
        "bDeviceClass" = 0
        "locationID" = 17825792
        "USB Product Name" = "Canon Digital Camera"
`
    const devices = parseUsbDevices(registry)

    test('reads identity, place and speed, and skips entries that are not devices', () => {
        expect(devices.map(device => device.name)).toEqual(['USB3.1 Hub', 'NIKON DSC Z6_3', 'Canon Digital Camera'])
        expect(devices[1]).toEqual({
            entry: '0x100020231',
            vendorId: 0x04b0,
            productId: 0x0454,
            serial: '0000001234567',
            name: 'NIKON DSC Z6_3',
            bus: 0,
            path: [2, 4, 3, 4],
            isHub: false,
            linkSpeedBitsPerSecond: 10_000_000_000,
        })
    })
    test('a hub is a hub, and a camera without a serial has none', () => {
        expect(devices[0].isHub).toBe(true)
        expect(devices[2].serial).toBeUndefined()
        expect([devices[2].bus, devices[2].path]).toEqual([1, [1]])
    })
    test('a location id gives the port path', () => {
        expect(portPath(0x00243400)).toEqual([2, 4, 3, 4])
        expect(portPath(0x10100000)).toEqual([1])
    })
})

describe('capture adapters', () => {
    const listing = `[AVFoundation indev @ 0x1] AVFoundation video devices:
[AVFoundation indev @ 0x1] [0] Cam Link 4K  [uid:0x2410000fd900a1] [serial:A00AA00000AA0A]
[AVFoundation indev @ 0x1] [1] FaceTime HD Camera  [uid:47B4B64B-7067-4B9C-AD2B-AE273A71F4B5]
[AVFoundation indev @ 0x1] [2] Capture screen 0
[AVFoundation indev @ 0x1] AVFoundation audio devices:
[AVFoundation indev @ 0x1] [0] Cam Link 4K  [uid:AppleUSBAudioEngine:Elgato:Cam Link 4K:A00AA00000AA0A:3] [serial:A00AA00000AA0A]
`
    test('opens by serial, or by unique id without one, and ignores audio and screens', () => {
        expect(parseCaptureAdapters(listing)).toEqual([
            { serial: 'A00AA00000AA0A', name: 'Cam Link 4K', selector: 'serial:A00AA00000AA0A' },
            {
                serial: '47B4B64B-7067-4B9C-AD2B-AE273A71F4B5',
                name: 'FaceTime HD Camera',
                selector: 'uid:47B4B64B-7067-4B9C-AD2B-AE273A71F4B5',
            },
        ])
    })
})

test('a MAC address reads the same however it is written', () => {
    expect(normalizeMac('a1:b2:c3:d4:e5:f6')).toBe('A1B2C3D4E5F6')
    expect(normalizeMac('A1-B2-C3-D4-E5-F6')).toBe('A1B2C3D4E5F6')
})

test('a stale capture entry on a disconnected or unpowered socket is not connected', () => {
    expect(portStatus(0x203, 0x320).connected).toBe(true)
    expect(portStatus(0x103, 0x200).connected).toBe(true)
    expect(portStatus(0x100, 0x200)).toEqual({ powered: true, connected: false })
    expect(portStatus(0xa0, 0x320)).toEqual({ powered: false, connected: false })
    expect(portStatus(0x101, 0x320).connected).toBe(false)
})
