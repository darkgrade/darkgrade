export enum TransportType {
    USB = 'usb',
    IP = 'ip',
}

/** @internal Normalize numeric loopback spellings without resolving a host or opening a socket. */
export function networkEvidence(address: string): 'hardware' | 'synthetic' {
    const host = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address
    try {
        const normalized = new URL(`http://${host}`).hostname
        return /^(?:(?:.*\.)?localhost\.?|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\])$/.test(normalized)
            ? 'synthetic'
            : 'hardware'
    } catch {
        return 'synthetic'
    }
}
