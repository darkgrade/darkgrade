/**
 * Fujifilm remote-shooting state, against what an X100VI (firmware 1.32) sent over its Wi-Fi on
 * 2026-12-10: the FujiGetDeviceInfo (0x902B) answer in aperture priority, and 0xD212 change lists.
 */
import { describe, expect, it } from 'vitest'
import {
    fujifilmApertureLabel,
    fujifilmCompensationSteps,
    fujifilmIsoIsAuto,
    fujifilmIsoLabel,
    fujifilmShutterLabel,
    fujifilmSigned16,
    parseFujifilmChanges,
    parseFujifilmRemoteDescriptors,
} from '@vendors/fujifilm/remote-state'
import { X100VI_REMOTE_DESCRIPTORS } from '@tests/fixtures/fujifilm-wifi-body'

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map(pair => parseInt(pair, 16)))

/** The whole 485-byte answer, as captured. */
const x100viDescriptors = bytes(X100VI_REMOTE_DESCRIPTORS)

describe('Fujifilm remote descriptors', () => {
    const descriptors = parseFujifilmRemoteDescriptors(x100viDescriptors)
    const byCode = (code: number) => descriptors.find(descriptor => descriptor.code === code)!

    it('reads each of the eleven settings the body lists as remote', () => {
        expect(descriptors.map(descriptor => descriptor.code)).toEqual([
            0x5012, 0x500c, 0x5005, 0x5010, 0xd001, 0xd02a, 0xd17c, 0xd245, 0x5007, 0xd019, 0xd246,
        ])
        expect(descriptors.every(descriptor => descriptor.writable)).toBe(true)
    })

    it('reads the sensitivities with their Auto and extended bits', () => {
        const iso = byCode(0xd02a).values!.map(value => value >>> 0)
        expect(iso.filter(fujifilmIsoIsAuto)).toHaveLength(6)
        expect(iso.filter(value => !fujifilmIsoIsAuto(value)).map(fujifilmIsoLabel)).toEqual([
            'ISO 64 (extended)', 'ISO 80 (extended)', 'ISO 100 (extended)',
            ...[125, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1250, 1600, 2000, 2500, 3200, 4000, 5000, 6400, 8000, 10000, 12800].map(
                value => `ISO ${value}`
            ),
            'ISO 25600 (extended)', 'ISO 51200 (extended)',
        ])
        expect(fujifilmIsoLabel(0x80003200)).toBe('Auto')
    })

    it('keeps only the rising thirds of a stop from the padded exposure-compensation list', () => {
        expect(byCode(0x5010).values).toHaveLength(31)
        const steps = fujifilmCompensationSteps(byCode(0x5010).values)
        expect(steps).toHaveLength(19)
        expect([steps[0], steps[9], steps[10], steps[18]]).toEqual([-3000, 0, 333, 3000])
    })

    it('stops at a truncated entry instead of reading past the answer', () => {
        expect(parseFujifilmRemoteDescriptors(x100viDescriptors.slice(0, 40)).map(descriptor => descriptor.code)).toEqual([0x5012])
        expect(parseFujifilmRemoteDescriptors(new Uint8Array())).toEqual([])
    })
})

describe('Fujifilm changed values', () => {
    it('reads a property code and 32-bit value per entry', () => {
        const changes = parseFujifilmChanges(bytes('0300' + '0750' + 'dc000000' + '40d2' + '30750080' + '1050' + '4d010000'))
        expect([...changes]).toEqual([[0x5007, 220], [0xd240, 0x80007530], [0x5010, 333]])
        expect(parseFujifilmChanges(bytes('0000')).size).toBe(0)
        expect(parseFujifilmChanges(bytes('0200' + '0750' + 'dc000000' + '40d2')).size).toBe(1)
    })

    it('spells the values the way Slate names them', () => {
        expect(fujifilmApertureLabel(220)).toBe('f/2.2')
        expect(fujifilmApertureLabel(0xffff)).toBe('Auto')
        expect(fujifilmShutterLabel(0x80007530)).toBe('1/30')
        expect(fujifilmShutterLabel(2000)).toBe('2"')
        // 1/1.3 s and 1/1.6 s are named by their nearest tenth, not by sixteen decimals.
        expect(fujifilmShutterLabel(0x80000514)).toBe('0.8"')
        expect(fujifilmShutterLabel(0x80000640)).toBe('0.6"')
        expect(fujifilmShutterLabel(0x80000000)).toBeUndefined()
        expect(fujifilmSigned16(0xfeb3)).toBe(-333)
        expect(fujifilmSigned16(0xfffffeb3)).toBe(-333)
    })
})
