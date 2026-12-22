import { wifiStage, type WifiSetup } from '@core/wifi-setup'

const eosService = 'urn:schemas-canon-com:service:ICPO-WFTEOSSystemService:1'
const multicast = '239.255.255.250'
const port = 1900

/** A host announcing the EOS Utility service. This is neither identity nor control evidence. */
export interface CanonWifiAdvertisement {
    host: string
    port: 15740
    controlVerified: false
}

/** SSDP LOCATION is an untrusted HTTP URL. Use only the datagram sender and the fixed PTP/IP port. */
export class CanonWifiDiscoveryRecords {
    private readonly hosts = new Map<string, { usn: string; until: number }>()

    accept(packet: Uint8Array, host: string, now = Date.now()) {
        if (packet.length > 8192) return
        const [status, ...lines] = new TextDecoder().decode(packet).split(/\r?\n/)
        const headers = new Map<string, string>()
        for (const line of lines) {
            if (!line) break
            const colon = line.indexOf(':')
            if (colon < 1) return
            const key = line.slice(0, colon).trim().toLowerCase()
            if (headers.has(key)) return
            headers.set(key, line.slice(colon + 1).trim())
        }

        const usn = headers.get('usn')
        if (!usn?.endsWith('::' + eosService)) return
        if (status === 'NOTIFY * HTTP/1.1' && headers.get('nt') === eosService) {
            if (headers.get('nts') === 'ssdp:byebye' && this.hosts.get(host)?.usn === usn)
                return void this.hosts.delete(host)
            if (headers.get('nts') !== 'ssdp:alive') return
        } else if (status !== 'HTTP/1.1 200 OK' || headers.get('st') !== eosService) return

        const age = /^max-age\s*=\s*(\d+)$/i.exec(headers.get('cache-control') ?? '')
        if (!age) return
        const until = now + Number(age[1]) * 1000
        if (!Number.isSafeInteger(until)) return
        if (this.hosts.size >= 64 && !this.hosts.has(host)) {
            for (const [address, record] of this.hosts) if (record.until <= now) this.hosts.delete(address)
            if (this.hosts.size >= 64) return
        }
        this.hosts.set(host, { usn, until })
    }

    cameras(now = Date.now()): CanonWifiAdvertisement[] {
        return [...this.hosts]
            .filter(([, record]) => record.until > now)
            .map(([host]) => ({ host, port: 15740, controlVerified: false }))
    }
}

/** Browse the selected LAN without fetching device descriptions or starting pairing. */
export function discoverCanonWifiCameras(options: { localAddress: string; timeoutMilliseconds?: number; setup?: WifiSetup }) {
    return wifiStage(options.setup, 'discovery', () => discover(options))
}

async function discover(options: { localAddress: string; timeoutMilliseconds?: number }) {
    const { localAddress, timeoutMilliseconds: timeout = 3000 } = options
    if (!Number.isInteger(timeout) || timeout < 100 || timeout > 10000)
        throw new Error('Use a discovery timeout between 100 and 10000 ms')
    const { networkInterfaces } = await import('node:os')
    const adapter = Object.values(networkInterfaces())
        .flat()
        .find(entry => entry?.family === 'IPv4' && entry.address === localAddress && !entry.internal)
    if (!adapter) throw new Error('Select an active local IPv4 interface for Canon discovery')
    const { createSocket } = await import('node:dgram')
    // Announcements are multicast on 1900. Give search replies their own ephemeral port:
    // another SSDP listener sharing 1900 can otherwise receive our unicast replies.
    const announcements = createSocket({ type: 'udp4', reuseAddr: true })
    const search = createSocket('udp4')
    const records = new CanonWifiDiscoveryRecords()
    const mask = adapter.netmask.split('.').map(Number)
    const local = localAddress.split('.').map(Number)
    const query = [
        'M-SEARCH * HTTP/1.1',
        'HOST: ' + multicast + ':' + port,
        'MAN: "ssdp:discover"',
        'MX: 1',
        'ST: ' + eosService,
        '',
        '',
    ].join('\r\n')
    return new Promise<CanonWifiAdvertisement[]>((resolve, reject) => {
        const timer = setTimeout(() => finish(), timeout)
        let closed = false
        function finish(error?: Error) {
            if (closed) return
            closed = true
            clearTimeout(timer)
            for (const socket of [announcements, search]) {
                try {
                    socket.close()
                } catch {
                    /* Bind may have failed. */
                }
            }
            if (error) reject(error)
            else resolve(records.cameras())
        }
        for (const socket of [announcements, search]) {
            socket.on('error', finish)
            socket.on('message', (packet, { address }) => {
                const remote = address.split('.').map(Number)
                if (address === localAddress || !mask.every((bits, i) => (remote[i] & bits) === (local[i] & bits))) return
                records.accept(packet, address)
            })
        }
        announcements.bind(port, '0.0.0.0', () => {
            if (closed) return
            try {
                announcements.addMembership(multicast, localAddress)
            } catch (error) {
                finish(error instanceof Error ? error : new Error(String(error)))
            }
        })
        search.bind(0, localAddress, () => {
            if (closed) return
            try {
                search.setMulticastInterface(localAddress)
                search.setMulticastTTL(1)
                search.send(query, port, multicast, error => {
                    if (error) finish(error)
                })
            } catch (error) {
                finish(error instanceof Error ? error : new Error(String(error)))
            }
        })
    })
}
