import { wifiStage, type WifiSetup } from '@core/wifi-setup'
import type { Duplex } from 'node:stream'
import type { Client } from 'ssh2'
import type { IPTunnel } from '@transport/ip/ip-transport'

export interface AccessAuthentication {
    username: string
    password: string
    /** SHA256 fingerprint shown by the camera, obtained independently of this connection. */
    fingerprint: string
    port?: number
}

/** @internal Keep credentials in the closure. PTP/IP's two channels go to the camera's own loopback. */
export function sshTunnel(host: string, localAddress: string | undefined, authentication: AccessAuthentication, timeout: number, setup?: WifiSetup): IPTunnel {
    const { username, password, fingerprint, port = 22 } = authentication
    if (!username?.trim() || !password || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint))
        throw new Error('Use the username, password and SHA256 fingerprint shown in Access Authentication Info')
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid camera SSH port')

    let client: Client | undefined

    async function connect(): Promise<Client> {
        const { Client } = await import('ssh2')
        const { createHash } = await import('node:crypto')
        const connection = new Client()
        client = connection
        return new Promise((resolve, reject) => {
            connection.once('ready', () => resolve(connection))
            connection.on('error', error => {
                if ('code' in error && error.code === 'ECONNREFUSED')
                    return reject(new Error('Camera refused SSH before authentication. Check Remote Shooting and disconnect USB.'))
                reject(new Error('Camera SSH connection or authentication failed'))
            })
            connection.once('close', () => reject(new Error('Camera SSH connection closed')))
            // The camera requests its password via SSH keyboard-interactive authentication.
            connection.on('keyboard-interactive', (_name, _instructions, _language, prompts, answer) => {
                answer(prompts.map(() => password))
            })
            connection.connect({
                host, localAddress, port, username, tryKeyboard: true, readyTimeout: timeout,
                hostVerifier(key: Buffer) {
                    const actual = createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
                    if (fingerprint === 'SHA256:' + actual) return true
                    reject(new Error('Camera SSH fingerprint mismatch'))
                    return false
                },
            })
        })
    }

    return {
        async open(destination): Promise<Duplex> {
            const connection = client ?? await wifiStage(setup, 'authentication', connect)
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Camera SSH forwarding timed out')), timeout)
                // The camera distinguishes the literal "localhost" from 127.0.0.1.
                connection.forwardOut('127.0.0.1', 0, 'localhost', destination, (error, channel) => {
                    clearTimeout(timer)
                    if (error) reject(new Error('Camera rejected PTP/IP forwarding'))
                    else resolve(channel)
                })
            })
        },
        close() {
            client?.destroy()
            client = undefined
        },
    }
}
