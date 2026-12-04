import type { ConnectionNotice } from '@shared/ipc'

/**
 * What the main window says about connecting: a failed connection, a dropped camera and a recovery,
 * each as what happened and what to do next. The words follow the docs' error page
 * (apps/docs/overview/errors.mdx) and Slate's own connection help (cli/camera-selection.ts).
 */

/** A notice before the camera service numbers it. */
export type NoticeText = Omit<ConnectionNotice, 'id'>

/** A connection Studio refused itself, before anything was sent to a camera. */
export type ConnectionProblemKind = 'none-found' | 'indistinguishable' | 'not-attached' | 'recording'

export class ConnectionProblemError extends Error {
    constructor(
        readonly kind: ConnectionProblemKind,
        message: string,
        /** The camera the problem is about, as the window names it. */
        readonly cameraName?: string
    ) {
        super(message)
        this.name = 'ConnectionProblemError'
    }
}

/** What Studio knew when a connection failed. */
export interface ConnectionFailureContext {
    /** The make of the body Studio tried to open, when discovery found one. */
    make?: string | null
    /** False for a make Studio has no driver for (it is opened as a generic PTP camera). */
    supportedMake?: boolean
    /** Makes of attached devices that show up as a disk, not as a camera. */
    disks?: readonly string[]
    /** The person pressed Connect or chose a camera; otherwise Studio tried on its own. */
    asked?: boolean
}

const REPLUG = 'Then unplug the camera and plug it back in.'
const STILL_RECORDING = 'It was recording when the connection dropped. Check the camera: the recording may still be running.'

/** Every message along an error's `cause` chain (and inside an AggregateError), with each error's class name. */
function failureText(error: unknown): string {
    const parts: string[] = []
    const visit = (failure: unknown, depth: number): void => {
        if (failure === undefined || failure === null || depth > 5) return
        if (!(failure instanceof Error)) return void parts.push(String(failure))
        parts.push(failure.name, failure.message)
        if (failure instanceof AggregateError) for (const inner of failure.errors) visit(inner, depth + 1)
        visit(failure.cause, depth + 1)
    }
    visit(error, 0)
    return parts.join('\n')
}

/** How each make names the USB setting that lets a computer control it. */
function usbModeStep(make: string | null | undefined): string {
    if (make === 'Nikon') return 'On the camera, set its USB option to MTP/PTP, not iPhone or Mass Storage.'
    if (make === 'Canon')
        return 'On a Canon with Wi-Fi, set Wi-Fi/NFC to Disable: the camera can’t connect to a computer while it is on.'
    return 'On the camera, set USB Connection Mode to PC Remote (Remote Shooting on some models), not Mass Storage.'
}

const wrongUsbMode = (make: string | null | undefined): NoticeText => ({
    tone: 'error',
    title: 'The camera is in the wrong USB mode',
    steps: [usbModeStep(make), REPLUG],
})

const attachedAsDisk = (make: string): NoticeText => ({
    tone: 'error',
    title: `A ${make} is attached as a disk, not as a camera`,
    steps: [
        make === 'Sony'
            ? 'If it is your camera, set its USB Connection Mode to PC Remote (Remote Shooting on some models), not Mass Storage.'
            : 'If it is your camera, set its USB mode for computer control (MTP/PTP), not Mass Storage.',
        'Then unplug it and plug it back in.',
    ],
})

const heldByAnotherApp: NoticeText = {
    tone: 'error',
    title: 'Another app is using the camera',
    steps: [
        'Quit any other app that controls the camera or imports from it: EOS Utility, NX Tether, Imaging Edge, Photos or Image Capture.',
        REPLUG,
    ],
}

const notAnswering: NoticeText = {
    tone: 'error',
    title: 'The camera isn’t answering',
    steps: [
        'Check that it is switched on and awake: half-press its shutter button to wake it.',
        'If it stays quiet, switch it off and on, then try again.',
    ],
}

const noCameraFound: NoticeText = {
    tone: 'error',
    title: 'No camera found',
    steps: [
        'Plug the camera in with a USB cable that carries data, not a charge-only one, and switch it on.',
        'On a Sony, set USB Connection Mode to PC Remote.',
        'Quit other apps that use the camera, such as EOS Utility, NX Tether or Image Capture.',
    ],
}

const refusedRemoteControl: NoticeText = {
    tone: 'error',
    title: 'The camera refused remote control',
    steps: [
        'Unplug the camera and plug it back in, so the connection starts clean.',
        'On a Sony, check that USB Connection Mode is PC Remote and Ctrl w/ Smartphone is Off.',
    ],
}

const unsupportedMake = (make: string): NoticeText => ({
    tone: 'error',
    title: `Studio can’t control this ${make} yet`,
    steps: ['Studio works with Sony, Canon and Nikon cameras. Connect one of those to carry on.'],
})

/** A camera that left while Studio held it. Unplugging is often meant, so it is said plainly, not as a fault. */
export function unpluggedNotice(wasRecording = false): NoticeText {
    return {
        tone: 'info',
        title: 'The camera was unplugged',
        steps: [
            'Plug it back in and Studio reconnects on its own.',
            'If it is still plugged in, check that it is switched on and that the cable carries data, not only power.',
            ...(wasRecording ? [STILL_RECORDING] : []),
        ],
    }
}

function ownProblem(problem: ConnectionProblemError, context: ConnectionFailureContext): NoticeText | null {
    const name = problem.cameraName ?? 'camera'
    if (problem.kind === 'indistinguishable')
        return {
            tone: 'error',
            title: 'Studio can’t tell these two cameras apart',
            steps: [
                `Two ${name} bodies are attached and neither reports a serial number.`,
                'Unplug one of them, then try again.',
            ],
        }
    if (problem.kind === 'not-attached')
        return {
            tone: 'error',
            title: `${problem.cameraName ?? 'That camera'} is no longer attached`,
            steps: ['Plug it back in, or choose another camera from the camera menu.'],
        }
    if (problem.kind === 'recording')
        return {
            tone: 'error',
            title: 'Stop the recording first',
            steps: ['Studio switches cameras only when the one it controls is not recording.'],
        }
    const [disk] = context.disks ?? []
    if (disk) return attachedAsDisk(disk)
    // With nothing plugged in there is nothing to explain, unless the person asked for a connection.
    return context.asked ? noCameraFound : null
}

/**
 * Why a connection failed and what to do, from Slate's error or Studio's own. Null when there is
 * nothing to say: Studio is quitting, or it looked on its own and nothing is plugged in.
 */
export function connectionFailureNotice(error: unknown, context: ConnectionFailureContext = {}): NoticeText | null {
    if (error instanceof ConnectionProblemError) return ownProblem(error, context)
    const text = failureText(error)
    if (/Studio is quitting/.test(text)) return null
    if (/Multiple USB cameras match/i.test(text))
        return ownProblem(new ConnectionProblemError('indistinguishable', text, context.make ?? undefined), context)
    if (/LIBUSB_ERROR_(ACCESS|BUSY)|could not claim|claimInterface|session ?already ?open|0x201e/i.test(text)) return heldByAnotherApp
    if (/PTP interface not found|No USB configuration found|not in PTP mode/i.test(text)) return wrongUsbMode(context.make)
    if (/Sony authentication|Sony extended device information refused|0xa101/i.test(text)) return refusedRemoteControl
    if (/LIBUSB_(ERROR|TRANSFER)_NO_DEVICE|No USB devices available|No matching device found|PTPDisconnectedError/i.test(text))
        return unpluggedNotice()
    if (/No camera is connected/i.test(text)) return ownProblem(new ConnectionProblemError('none-found', text), context)
    if (context.make && context.supportedMake === false) return unsupportedMake(context.make)
    if (/PTPTimeoutError|timed? ?out|LIBUSB_(ERROR|TRANSFER)_TIMED_OUT/i.test(text)) return notAnswering
    return {
        tone: 'error',
        title: 'Couldn’t connect to the camera',
        steps: ['Unplug the camera and plug it back in.', 'If it still won’t connect, switch the camera off and on.'],
        detail: error instanceof Error ? error.message : String(error),
    }
}

/** Shown while Studio opens a lost connection again. */
export const recoveringNotice: NoticeText = {
    tone: 'progress',
    title: 'Reconnecting to the camera…',
    steps: ['It stopped answering, so Studio is opening the connection again. This takes a few seconds.'],
}

export function recoveredNotice(cameraName: string | null): NoticeText {
    return { tone: 'success', title: 'Camera reconnected', steps: [`${cameraName ?? 'The camera'} is answering again.`] }
}

/** The recovery did not bring the camera back: the cause when Studio knows it, and always a next step. */
export function recoveryFailedNotice(error: unknown, context: ConnectionFailureContext & { wasRecording?: boolean } = {}): NoticeText {
    const cause = connectionFailureNotice(error, { ...context, asked: true })
    const known = cause && cause.detail === undefined
    const notice: NoticeText = known
        ? { ...cause, tone: 'error' }
        : {
              tone: 'error',
              title: 'Couldn’t reconnect to the camera',
              steps: ['Unplug the camera and plug it back in.', 'If it still won’t connect, switch the camera off and on.'],
              ...(cause?.detail !== undefined && { detail: cause.detail }),
          }
    return context.wasRecording ? { ...notice, steps: [...notice.steps, STILL_RECORDING] } : notice
}
