import type { FocusFrame } from '@camera/driver'

/** Offsets address the PTP DATA payload, never the enclosing 12-byte container header. */
export type NativePayloadLayout =
    | { kind: 'ranges'; format?: 'png'; littleEndian: boolean; image: { offsetAt: number; lengthAt: number }; metadata: { offsetAt?: number; lengthAt: number } }
    | { kind: 'segments'; littleEndian: boolean; headerBytes: number; lengthAt: number; typeAt: number; imageTypes: number[]; metadataTypes: number[] }

export interface NativeLiveViewRecipe {
    layout: NativePayloadLayout
    operation: number
    parameters: number[]
    /** Maximum payload bytes, excluding the PTP container header. */
    maxDataLength: number
    busyCodes: number[]
}
export type NativeLiveViewRequest = NativeLiveViewRecipe & { sessionId: number; transactionId: number; timeoutMilliseconds: number }
/** Completes only after the command, data (if any) and matching response have settled. Never returns image bytes. */
export type NativeLiveViewReader = (request: NativeLiveViewRequest) => Promise<{ code: number; metadata: Uint8Array }>
export interface NativeOverlayRegion { x: number; y: number; width: number; height: number; degrees: number }
/** Camera meter fill and peak hold on its display scale, 0..1. Not gain, dB, or PCM amplitude. */
export interface MeterChannel { level: number; peak: number }
export interface PreparedLiveView {
    /** Only when this driver's own preparation deliberately reopened the same device. */
    reopenedGeneration?: number
    overlay?: {
        recipe: NativeLiveViewRecipe
        configure(enabled: boolean): Promise<void>
        region(metadata: Uint8Array): NativeOverlayRegion | undefined
    }
    recipe: NativeLiveViewRecipe
    /** Runs after the native transaction releases the wire. May queue vendor setup before the next tick. */
    afterResponse?(code: number): Promise<void>
    audioMeters?(metadata: Uint8Array): MeterChannel[] | undefined
    focusFrames(metadata: Uint8Array): FocusFrame[]
    stop(): Promise<void>
}
