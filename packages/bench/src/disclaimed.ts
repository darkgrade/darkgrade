import { dlopen, ptr } from 'bun:ffi'

/*
 * macOS decides camera access by the "responsible" process, normally whatever started the chain: here the Bun
 * runtime, which cannot hold the camera permission, so ffmpeg under it is refused without a prompt. Starting ffmpeg
 * with responsibility disclaimed makes ffmpeg answer for itself: macOS asks once for "ffmpeg" and remembers.
 */
const system = dlopen('/usr/lib/libSystem.B.dylib', {
    posix_spawnattr_init: { args: ['ptr'], returns: 'i32' },
    posix_spawnattr_destroy: { args: ['ptr'], returns: 'i32' },
    responsibility_spawnattrs_setdisclaim: { args: ['ptr', 'i32'], returns: 'i32' },
    posix_spawnp: { args: ['ptr', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'i32' },
    waitpid: { args: ['i32', 'ptr', 'i32'], returns: 'i32' },
}).symbols

const WAIT_WITHOUT_BLOCKING = 1
const sleep = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds))

/** A null-terminated array of C strings; the buffers are returned so they outlive the call. */
function stringArray(values: string[]) {
    const strings = values.map(value => Buffer.from(`${value}\0`))
    const pointers = new BigUint64Array([...strings.map(string => BigInt(ptr(string))), 0n])
    return { strings, pointers }
}

export interface DisclaimedProcess {
    /** Whether it has exited; reaps it when it has. */
    exited(): boolean
    /** Asks it to stop, and kills it if it has not a second later. */
    stop(): Promise<void>
}

/** Starts `command` as its own responsible process. Its output goes wherever this process's does. */
export function spawnDisclaimed(command: string[]): DisclaimedProcess {
    const attributes = new Uint8Array(512)
    const processId = new Int32Array(1)
    const argumentList = stringArray(command)
    const environment = stringArray(Object.entries(process.env).map(([name, value]) => `${name}=${value}`))
    system.posix_spawnattr_init(ptr(attributes))
    system.responsibility_spawnattrs_setdisclaim(ptr(attributes), 1)
    const failure = system.posix_spawnp(
        ptr(processId),
        ptr(argumentList.strings[0]),
        null,
        ptr(attributes),
        ptr(argumentList.pointers),
        ptr(environment.pointers)
    )
    system.posix_spawnattr_destroy(ptr(attributes))
    if (failure !== 0) throw new Error(`${command[0]} could not be started (error ${failure})`)
    let reaped = false
    const exited = () => (reaped ||= system.waitpid(processId[0], null, WAIT_WITHOUT_BLOCKING) !== 0)
    return {
        exited,
        async stop() {
            if (exited()) return
            process.kill(processId[0], 'SIGTERM')
            for (let waitedMilliseconds = 0; waitedMilliseconds < 1000 && !exited(); waitedMilliseconds += 50)
                await sleep(50)
            if (exited()) return
            process.kill(processId[0], 'SIGKILL')
            while (!exited()) await sleep(20)
        },
    }
}
