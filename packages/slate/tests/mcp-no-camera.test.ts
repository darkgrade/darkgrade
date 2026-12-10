import { describe, expect, it, vi } from 'vitest'

vi.mock('@camera/index', () => ({ Camera: { discover: async () => [] } }))
const { heldCameraProvider } = await import('@cli/mcp')
const { cameraMakes } = await import('@vendors/vendors')

describe('an AI app asking for the camera with none attached', () => {
    it('is told what to set on every make, not only to connect one', async () => {
        const provider = heldCameraProvider({ folder: '/tmp/slate-mcp-test' })
        const error = await Promise.resolve(provider.camera('camera')).then(
            () => null,
            (e: Error) => e
        )
        expect(error?.message).toMatch(/^No camera is attached over USB\./)
        for (const { make } of cameraMakes) expect(error?.message).toMatch(new RegExp(make))
        await provider.close()
    })
})

describe('an AI app naming one of several cameras', () => {
    const sony = { vendorId: 0x054c, productId: 0x0f4a, manufacturer: 'Sony', model: 'ILME-FX2' }
    const nikon = { vendorId: 0x04b0, productId: 0x0454, manufacturer: 'Nikon', model: 'NIKON DSC Z6_3' }
    it('matches by USB id or by words of the name', async () => {
        const { cameraMatches } = await import('@cli/mcp')
        expect(cameraMatches(sony, '054c:0f4a')).toBe(true)
        expect(cameraMatches(nikon, '054c:0f4a')).toBe(false)
        expect(cameraMatches(nikon, 'nikon z6')).toBe(true)
        expect(cameraMatches(sony, 'Sony FX2')).toBe(true)
        expect(cameraMatches(sony, 'nikon')).toBe(false)
        expect(cameraMatches(sony, '  ')).toBe(false)
    })
    it('is told the attached cameras when the name matches none', async () => {
        const provider = heldCameraProvider({ folder: '/tmp/slate-mcp-test' })
        await expect(provider.choose('canon')).rejects.toThrow(/No attached camera matches "canon"\. Attached: none\./)
        await provider.close()
    })
})
