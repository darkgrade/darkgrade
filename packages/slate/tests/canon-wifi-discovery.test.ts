import { CanonWifiDiscoveryRecords, discoverCanonWifiCameras } from '@vendors/canon/wifi-discovery'
import { expect, it } from 'vitest'

const host = '192.0.2.8'
const service = 'urn:schemas-canon-com:service:ICPO-WFTEOSSystemService:1'
const alive = ['NOTIFY * HTTP/1.1', 'NT: ' + service, 'NTS: ssdp:alive']
const response = ['HTTP/1.1 200 OK', 'ST: ' + service]
function packet(lines: string[]) {
    return Buffer.from(
        [
            ...lines,
            'CACHE-CONTROL: max-age=2',
            'USN: uuid:example::' + service,
            'Location: http://192.0.2.99:8888/',
            '',
            '',
        ].join('\r\n')
    )
}

it('combines EOS search replies and announcements by sender and expires them without opening a session', () => {
    const records = new CanonWifiDiscoveryRecords()
    const camera = { host, port: 15740, controlVerified: false }
    records.accept(packet(response), host, 0)
    expect(records.cameras(10)).toEqual([camera])
    records.accept(packet(alive), host, 500)
    expect(records.cameras(2001)).toEqual([camera])
    expect(records.cameras(2500)).toEqual([])
    records.accept(packet(alive), host, 3000)
    records.accept(packet(['NOTIFY * HTTP/1.1', 'NT: ' + service, 'NTS: ssdp:byebye']), host, 3100)
    expect(records.cameras(3200)).toEqual([])
})

it('ignores unrelated or ambiguous SSDP traffic', () => {
    const records = new CanonWifiDiscoveryRecords()
    for (const lines of [
        [...alive, 'nt: other'],
        ['NOTIFY * HTTP/1.1', 'NT: upnp:rootdevice', 'NTS: ssdp:alive'],
        [...response, 'Cache-Control: max-age=200'],
        ['HTTP/1.1 500 ERROR', 'ST: ' + service],
        [...alive, 'X: ' + 'a'.repeat(8200)],
    ]) {
        records.accept(packet(lines), host)
    }
    expect(records.cameras()).toEqual([])
})

it('requires a bounded browse on an explicitly chosen local network', async () => {
    await expect(discoverCanonWifiCameras({ localAddress: '0.0.0.0' })).rejects.toThrow('interface')
    await expect(discoverCanonWifiCameras({ localAddress: host, timeoutMilliseconds: Infinity })).rejects.toThrow(
        'timeout'
    )
})
