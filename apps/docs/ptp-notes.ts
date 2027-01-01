/**
 * Hand-kept notes that `generate-docs.ts` merges into entries of the PTP reference: what a code means in
 * practice, where it sits in a sequence, and the name another public source gives it.
 *
 * A key is `brand:kind:name` (brand `ptp` for the standard). `code` is checked against the definition, so a
 * note can never land on the wrong entry: the generator fails when a key or its code matches nothing.
 *
 * Rules:
 * - `note` and `sequence` state only what Slate's source does (the file is named beside each).
 * - `aliases` holds a name only where that exact identifier was read at the linked line of a public source.
 *   Do not add one from memory. Every other libgphoto2 name comes from `ptp-libgphoto2.json` (below), which is
 *   read from the header itself; `tests/ptp-aliases.test.ts` checks each alias on a page against it.
 */

export interface PtpAlias {
    /** The identifier exactly as the source spells it. */
    name: string
    /** Who uses that name, as the page says it: "libgphoto2". */
    where: string
    /** The line the identifier was read from, at a pinned revision. */
    href: string
}

export interface PtpNote {
    code: number
    /** Markdown, two or three sentences: the cause, then what to do. */
    note?: string
    /** Markdown: where this code sits in an exchange. */
    sequence?: string
    aliases?: PtpAlias[]
}

/** libgphoto2's ptp.h at the revision Slate's own definitions cite. */
export const LIBGPHOTO2_REVISION = '02d92fea8a269eb94330a4eade204ba799433606'
export const ptpH = (line: number) =>
    `https://github.com/gphoto/libgphoto2/blob/${LIBGPHOTO2_REVISION}/camlibs/ptp2/ptp.h#L${line}`
export const libgphoto2 = (name: string, line: number): PtpAlias => ({ name, where: 'libgphoto2', href: ptpH(line) })

/**
 * The constants of that ptp.h, read from the file itself and kept in `ptp-libgphoto2.json` as
 * `[name, code, line]`: every `#define PTP_OC_…`, `PTP_RC_…`, `PTP_EC_…` and `PTP_DPC_…` with a hex value.
 * `bun run generate-docs.ts --libgphoto2 <path to ptp.h>` rewrites it from a checkout at the revision above.
 * `generate-docs.ts` joins it to Slate's registry by kind, maker and code (`libgphoto2Alias`), names only.
 */
export type Libgphoto2Name = [name: string, code: number, line: number]
export const LIBGPHOTO2_DEFINE = /^#define\s+(PTP_(?:OC|RC|EC|DPC)_\w+)\s+(0x[0-9A-Fa-f]+)\b/
/** A constant's kind and maker, from its name: `PTP_OC_CANON_EOS_GetEvent` is a Canon EOS operation. */
const LIBGPHOTO2_KINDS = { OC: 'operation', RC: 'response', EC: 'event', DPC: 'property' } as const
/** The first word of a maker's constants after the kind; `ptp` is a name with none of libgphoto2's maker words. */
const LIBGPHOTO2_MAKERS: Record<string, string> = {
    CANON: 'canon',
    NIKON: 'nikon',
    SONY: 'sony',
    FUJI: 'fujifilm',
    PANASONIC: 'panasonic',
    OLYMPUS: 'olympus',
    LEICA: 'leica',
    SIGMA: 'sigma',
}
const LIBGPHOTO2_OTHERS = new Set(['CASIO', 'EK', 'EXTENSION', 'GP', 'MTP', 'PARROT', 'RICOH', 'ANDROID', 'CHDK'])

/**
 * The one libgphoto2 constant for a code of one maker and kind, or none: a code libgphoto2 gives two names
 * (two generations of a maker's cameras) is left without an alias, since nothing says which one a reader means.
 *
 * - Canon: Slate's driver speaks the EOS protocol, so only `CANON_EOS_` names count (libgphoto2's plain
 *   `CANON_` names are the PowerShot protocol's, on overlapping numbers).
 * - Sony: `SONY_QX_` names belong to the QX lens cameras, which Slate has no definitions for.
 * - The standard: names with no maker word, and `MTP_` operations (Slate lists the MTP object-property
 *   operations with the standard ones).
 */
export function libgphoto2Alias(names: Libgphoto2Name[], brand: string, kind: string, code: number): PtpAlias | undefined {
    const found = names.filter(([name, value]) => {
        if (value !== code) return false
        const [, kindWord, rest] = /^PTP_(OC|RC|EC|DPC)_(.+)$/.exec(name) ?? []
        if (!kindWord || LIBGPHOTO2_KINDS[kindWord as keyof typeof LIBGPHOTO2_KINDS] !== kind) return false
        const word = rest!.split('_')[0]!.toUpperCase()
        if (brand === 'ptp') return LIBGPHOTO2_MAKERS[word] === undefined && (!LIBGPHOTO2_OTHERS.has(word) || (word === 'MTP' && kind === 'operation'))
        if (LIBGPHOTO2_MAKERS[word] !== brand) return false
        if (brand === 'canon') return /^CANON_EOS_/i.test(rest!)
        if (brand === 'sony') return !/^SONY_QX_/i.test(rest!)
        return true
    })
    const distinct = [...new Set(found.map(([name]) => name))]
    if (distinct.length !== 1) return undefined
    const [name, , line] = found[0]!
    return libgphoto2(name, line)
}

const ERRORS = '/slate/guides/errors'
const POLICY = '/slate/guides/timeouts-and-logging#transaction-policy'
const SONY_OPERATIONS = '/slate/ptp-reference/vendors/sony/sony-operation-definitions'

export const PTP_NOTES: Record<string, PtpNote> = {
    // ptp/transaction-channel.ts (DEFAULT_TRANSACTION_POLICY, retryWhileBusy); vendors/generic/generic-camera.ts (send).
    'ptp:response:DeviceBusy': {
        code: 0x2019,
        note:
            `**Cause.** The camera is in the middle of something else (writing a file, driving the lens, changing mode) and did not perform the operation: nothing changed. ` +
            `**What to do.** Send it again a moment later. Slate does this by itself for a standard operation (\`0x1000\`–\`0x1fff\`): up to 6 more times within 2 seconds, which the [transaction policy](${POLICY}) sets. ` +
            `If the camera is still busy after that, the code reaches you as a refusal ([\`CameraRefusedError\`](${ERRORS}#the-three-errors) from most \`Camera\` methods): nothing was applied, so it is safe to retry.`,
        aliases: [libgphoto2('PTP_RC_DeviceBusy', 1143)],
    },
    // vendors/generic/generic-camera.ts (openFreshSession); vendors/sony/sony-camera.ts and vendors/canon/canon-camera.ts (connect).
    'ptp:response:SessionAlreadyOpen': {
        code: 0x201e,
        note:
            `**Cause.** OpenSession reached a camera that still holds a session, usually one an earlier program or run left open. ` +
            `**What to do.** Send CloseSession, then OpenSession again. \`connect()\` does that when it gets this code, so you only see it when you send OpenSession yourself: [\`protocolSession(camera)\`](/slate/guides/protocol) already shares the session \`connect()\` opened. ` +
            `Other failures and how to recover are in [Errors and recovery](${ERRORS}).`,
        aliases: [libgphoto2('PTP_RC_SessionAlreadyOpened', 1148)],
    },
    // vendors/sony/sony-camera.ts (SONY_ACCESS_DENIED, nextLiveViewObject).
    'ptp:response:AccessDenied': {
        code: 0x200f,
        note:
            `**Cause.** The camera will not hand over that data now. A Sony camera answers it to a live view read when no new frame is ready yet, or while it is still showing playback after card access. ` +
            `**What to do.** Ask again shortly: for live view, Slate waits until the next frame is due, then asks again for up to 150 ms. ` +
            `Anywhere else it is a refusal like any other: [Read the cause](${ERRORS}#read-the-cause) shows how to get the code.`,
        aliases: [libgphoto2('PTP_RC_AccessDenied', 1133)],
    },
    // vendors/sony/sony-camera.ts (authenticate, SONY_INITIATOR_VERSIONS); the cause is Sony's own description of the code.
    'sony:response:AuthenticationFailed': {
        code: 0xa101,
        note:
            `**Cause.** The camera refused the connect handshake ([SDIO_Connect](${SONY_OPERATIONS}#sdio_connect-0x9201) and [SDIO_GetExtDeviceInfo](${SONY_OPERATIONS}#sdio_getextdeviceinfo-0x9202)). Sony defines the code as: the computer's major protocol version is lower than the camera's, or authentication failed for another reason. ` +
            `**What to do.** Nothing in your code: Slate announces version 3.00 first and repeats the handshake with 2.00 if the camera refuses, and \`connect()\` fails only when both are refused. If it does, check [how the camera is set up](/slate/getting_started/camera-compatibility#set-up-the-camera) and connect again. ` +
            `See [Errors and recovery](${ERRORS}).`,
        aliases: [libgphoto2('PTP_RC_Sony_AuthenticationFailed', 1228)],
    },
    // vendors/sony/sony-camera.ts (connect, authenticateAnnouncing, connectPhase).
    'sony:operation:SDIO_Connect': {
        code: 0x9201,
        sequence:
            `[SDIO_OpenSession](${SONY_OPERATIONS}#sdio_opensession-0x9210), or the standard OpenSession on a camera that does not list it (an α7 III), then SDIO_Connect with \`phaseType\` 1, SDIO_Connect with \`phaseType\` 2, [SDIO_GetExtDeviceInfo](${SONY_OPERATIONS}#sdio_getextdeviceinfo-0x9202), and SDIO_Connect with \`phaseType\` 3. Both key codes are 0 in every phase. \`connect()\` runs the whole handshake.`,
        aliases: [libgphoto2('PTP_OC_SONY_SDIO_Connect', 702)],
    },
    // vendors/sony/sony-camera.ts (authenticateAnnouncing, readExtendedDeviceInformation).
    'sony:operation:SDIO_GetExtDeviceInfo': {
        code: 0x9202,
        sequence:
            `Sent between phases 2 and 3 of [SDIO_Connect](${SONY_OPERATIONS}#sdio_connect-0x9201). Slate announces \`initiatorVersion\` 3.00 first; if the camera refuses it, Slate runs phases 1 and 2 again and announces 2.00.`,
        aliases: [libgphoto2('PTP_OC_SONY_SDIO_GetExtDeviceInfo', 706)],
    },
}
