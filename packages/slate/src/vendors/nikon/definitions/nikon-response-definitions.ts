import { ResponseDefinition } from '@ptp/types/response'

const response = <const Code extends number, const Name extends string>(code: Code, name: Name, description: string) =>
    ({ code, name, description }) as const satisfies ResponseDefinition

/** Nikon USB/MTP response; the same vendor-range number means something else on Canon. */
export const HardwareError = response(0xa001, 'HardwareError', 'The camera reports a hardware error; inspect WarningStatus before recovery.')
export const InvalidStatus = response(0xa004, 'InvalidStatus', 'The operation cannot be performed due to the current camera status or an internal error.')
export const NotLiveView = response(0xa00b, 'NotLiveView', 'The camera is not in live view mode.')

/**
 * The three answers DeviceReady gives while a release is still being made (Z6 III USB/MTP command reference rev 2,
 * 6.2.2.11 and 6.3.2.15 to 6.3.2.17): none is a failure, and each is polled through like DeviceBusy.
 */
export const BulbReleaseBusy = response(0xa200, 'BulbReleaseBusy', 'A bulb exposure is being made; wait for it to end.')
export const SilentReleaseBusy = response(0xa201, 'SilentReleaseBusy', 'Silent still-image capture is still processing; wait before restoring settings.')
export const MovieFrameReleaseBusy = response(0xa202, 'MovieFrameReleaseBusy', 'A still taken during video recording is being saved; wait for it.')
/** Every answer to DeviceReady that means the release is still in progress. */
export const NIKON_RELEASE_BUSY_CODES: readonly number[] = [BulbReleaseBusy.code, SilentReleaseBusy.code, MovieFrameReleaseBusy.code]
export const ChangeCameraModeFailed = response(0xa003, 'ChangeCameraModeFailed', 'Indicates that the switching between the PC camera mode and the remote mode failed.')
export const OutOfFocus = response(0xa002, 'OutOfFocus', 'Autofocus completed without acquiring focus.')
export const MfDriveStepEnd = response(0xa00c, 'MfDriveStepEnd', 'Manual focus reached the lens travel limit.')
export const MfDriveStepInsufficiency = response(0xa00e, 'MfDriveStepInsufficiency', 'The requested manual-focus step was too small.')

// The rest of the vendor responses the command reference lists (6.3.2), so a refusal reads as its meaning.
export const WbPresetError = response(0xa006, 'WbPresetError', 'The preset white balance measurement failed.')
export const DustReferenceError = response(0xa007, 'DustReferenceError', 'The dust-off reference photo could not be taken.')
export const ShutterSpeedBulb = response(0xa008, 'ShutterSpeedBulb', 'The shutter speed is Bulb, which this command does not accept.')
export const CameraModeNotAdjustFNumber = response(0xa00a, 'CameraModeNotAdjustFNumber', 'The aperture cannot be set in the current exposure mode.')
export const NoFullHdPresent = response(0xa00f, 'NoFullHdPresent', 'The object has no Full HD image.')
export const StoreError = response(0xa021, 'StoreError', 'The memory card reported an error.')
export const StoreUnformatted = response(0xa022, 'StoreUnformatted', 'A memory card in the camera is not formatted.')
export const ShutterSpeedTime = response(0xa204, 'ShutterSpeedTime', 'The shutter speed is Time, which this command does not accept.')
export const InvalidSbAttributeValue = response(0xa209, 'InvalidSbAttributeValue', 'The flash attribute value is not valid.')
export const InvalidData = response(0xa210, 'InvalidData', 'The data sent with the command is not valid.')
export const InvalidObjectPropCode = response(0xa801, 'InvalidObjectPropCode', 'The object property code is not valid.')
export const InvalidObjectPropFormat = response(0xa802, 'InvalidObjectPropFormat', 'The object property value has the wrong format.')
export const InvalidObjectPropValue = response(0xa803, 'InvalidObjectPropValue', 'The object property value is not valid.')
export const ObjectPropNotSupported = response(0xa80a, 'ObjectPropNotSupported', 'The object property is not supported.')

export const nikonResponseRegistry = {
    HardwareError,
    BulbReleaseBusy,
    SilentReleaseBusy,
    MovieFrameReleaseBusy,
    WbPresetError,
    DustReferenceError,
    ShutterSpeedBulb,
    CameraModeNotAdjustFNumber,
    NoFullHdPresent,
    StoreError,
    StoreUnformatted,
    ShutterSpeedTime,
    InvalidSbAttributeValue,
    InvalidData,
    InvalidObjectPropCode,
    InvalidObjectPropFormat,
    InvalidObjectPropValue,
    ObjectPropNotSupported,
    OutOfFocus,
    MfDriveStepEnd,
    MfDriveStepInsufficiency,
    InvalidStatus,
    NotLiveView,
    ChangeCameraModeFailed,
} as const
