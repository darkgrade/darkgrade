import { canonTestCamera } from '@tests/fixtures/canon-camera'
import { expect, it } from 'vitest'
function fixture() {
    const { camera, cache } = canonTestCamera({}, [0x9088])
    camera.sessionId = 7
    const { CanonModelId: model, CanonAeModeDial: dial, CanonAutoExposureMode: ae } = camera.registry.properties
    cache.set(model, { current: 0x80000518 })
    cache.set(dial, { current: 3, allowed: [3] })
    cache.set(ae, { current: 3 })
    camera.listUnknownPropertyStates = () => [{ code: 0xd1c2, codeHex: '0xd1c2', name: 'FixedMovie', rawValue: 0 }]
    camera.refreshEventProperties = async () => {}
    const actions: number[] = [],
        response = { release: 0x2001, enable: 0x2001, write: 0x2001 }
    camera.send = (async (op, params, data) => {
        if (op.code === 0x9088) {
            const setting = (params as { Disabled: number }).Disabled
            actions.push(setting)
            const value = cache.get(dial)!.current
            cache.set(dial, { current: value, allowed: setting ? [3, 2] : [value] })
            return { code: setting ? response.enable : response.release }
        }
        if (op.code !== 0x9110 || !data) throw Error('Unexpected ' + op.name)
        const view = new DataView(data.buffer, data.byteOffset, data.length)
        expect(view.getUint32(4, true)).toBe(dial.code)
        const value = view.getUint32(8, true)
        actions.push(10 + value)
        if (response.write === 0x2001) {
            cache.set(ae, { current: value })
            cache.set(dial, { ...cache.get(dial), current: value })
        }
        return { code: response.write }
    }) as typeof camera.send
    return { camera, cache, model, actions, ae, dial, response }
}
it('discovers without locking, and changes the attached R6 III photo dial only for the duration of an explicit write', async () => {
    const { camera, actions } = fixture()
    expect(camera.releasedSoftwareDial()).toBe(3)
    expect(actions).toEqual([])
    await camera.setSoftwareDial(3, 3)
    expect(actions).toEqual([])
    await camera.setSoftwareDial(2, 3)
    expect(actions).toEqual([1, 12, 0])
    expect(camera.releasedSoftwareDial()).toBe(2)
})
it('does not offer changes on movie, unknown model, missing opcode, inconsistent exposure, or already overridden dial', () => {
    for (const kind of ['movie', 'unknown', 'operation', 'disagree', 'owned']) {
        const { camera, cache, model, ae, dial } = fixture()
        if (kind === 'movie') camera.listUnknownPropertyStates = () => []
        if (kind === 'unknown') cache.delete(model)
        if (kind === 'operation') camera.advertisesOperation = () => false
        if (kind === 'disagree') cache.set(ae, { current: 2 })
        if (kind === 'owned') cache.set(dial, { current: 3, allowed: [2, 3] })
        expect(camera.releasedSoftwareDial()).toBeUndefined()
    }
})
it('releases after refusal and does not report success when release itself fails', async () => {
    for (const step of ['enable', 'write', 'release'] as const) {
        const { camera, actions, response } = fixture()
        response[step] = 0x200f
        await expect(camera.setSoftwareDial(2, 3)).rejects.toThrow(
            step === 'release' ? /release of the physical/ : undefined
        )
        expect(actions).toEqual(step === 'enable' ? [1, 0] : [1, 12, 0])
    }
})
it('does not send an out-of-scope request or a stale write', async () => {
    const { camera, actions } = fixture()
    await expect(camera.setSoftwareDial(0, 3)).rejects.toThrow()
    await expect(camera.setSoftwareDial(2, 2)).rejects.toThrow()
    expect(actions).toEqual([])
})
