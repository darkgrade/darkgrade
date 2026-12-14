import { OperationDefinition } from '@ptp/types/operation'
import { uint32Parameter, vendorOperation } from '@vendors/generic/vendor-operation'

/* Cited from https://github.com/gphoto/libgphoto2/blob/02d92fea8a269eb94330a4eade204ba799433606/camlibs/ptp2/ptp.h */

/** ptp.h#L1063; ptp.c ptp_fuji_getdeviceinfo (PTP_DP_GETDATA, no parameters) */
export const FujiGetDeviceInfo = vendorOperation(0x902b, 'FujiGetDeviceInfo', 'out', [],
    'Fujifilm vendor device-information list; returned undecoded. Not hardware-verified.')

/*
 * The remote-shooting dial steps. Codes: libfuji fujiptp.h at 59034fb7aa26a7a62f9c20e2f5f9442454753c1f
 * (PTP_OC_FUJI_StepShutterSpeed 0x902C) and FujiKit FUJIFILM-PROTOCOL.md section 5.4 at becd893.
 * Measured on an X100VI (firmware 1.32) in Wi-Fi remote shooting: Direction 1 moves to the next
 * larger value, 0 to the next smaller; one transaction is one third of a stop.
 */
const step = uint32Parameter('Direction', '1 for the next larger value, 0 for the next smaller', true)
export const FujiStepShutterSpeed = vendorOperation(0x902c, 'FujiStepShutterSpeed', 'none', [step],
    'One shutter-speed step. Hardware-verified on an X100VI (1/125 to 1/200 and back); ignored while its shutter dial is on A.')
export const FujiStepFNumber = vendorOperation(0x902d, 'FujiStepFNumber', 'none', [step],
    'One aperture step. Hardware-verified on an X100VI (f/2 to f/2.2 and back).')
export const FujiStepExposureBias = vendorOperation(0x902e, 'FujiStepExposureBias', 'none', [step],
    'One exposure-compensation step. Hardware-verified on an X100VI (0 to +0.3 and back).')

/*
 * Movie recording in remote shooting. Codes and the stop's parameter (the start's transaction id):
 * fuji-cam-wifi-tool message.hpp and commands.cpp at c597fc42151f0e4c726714e63dd13552b9fad3aa;
 * FUJIFILM XApp 2.7.6 calls them InitiateMovieCapture and TerminateMovieCapture. Measured on an
 * X100VI (firmware 1.32): with FujiRemoteDriveMode on movie the start, sent with two zero
 * parameters, answers OK at once, the live view stream goes on and the stop answers OK; the clip
 * was on the card. With the drive mode on stills the same start is never answered and takes a
 * photo; sent with no parameter it answers OK and does nothing.
 */
export const FujiStartRecording = vendorOperation(0x9020, 'FujiStartRecording', 'none',
    [uint32Parameter('StorageID', 'Zero', true), uint32Parameter('ObjectFormatCode', 'Zero', true)],
    'Starts a movie when FujiRemoteDriveMode is movie. Hardware-verified on an X100VI.')
export const FujiStopRecording = vendorOperation(0x9021, 'FujiStopRecording', 'none',
    [uint32Parameter('StartTransactionID', 'Transaction id of the FujiStartRecording that began the clip', true)],
    'Stops the movie FujiStartRecording began. Hardware-verified on an X100VI.')

/**
 * The preview of the photo just taken, a small JPEG. Code and its place after the release:
 * fuji-cam-wifi-tool commands.cpp (shutter) at c597fc42151f0e4c726714e63dd13552b9fad3aa. On an X100VI
 * the live view stream stays stopped after a release until this is read.
 */
export const FujiGetLastImage = vendorOperation(0x9022, 'FujiGetLastImage', 'out', [],
    'Preview JPEG of the last photo. Hardware-verified on an X100VI (21 KB after a release).')

/*
 * Focus over Wi-Fi remote shooting, after fuji-cam-wifi-tool commands.cpp (update_setting with
 * focus_point, unlock_focus) at c597fc42151f0e4c726714e63dd13552b9fad3aa. Measured on an X100VI
 * (firmware 1.32): the point is 0x0302XXYY, column XX 1-13 and row YY 1-9; the body moves its AF
 * point there (0xD17C reads it back), focuses and holds focus (0xD209 goes from 0 to 1 within about
 * 1.5 s) until FujiUnlockFocus. A coordinate outside the grid becomes the centre of its axis.
 */
export const FujiFocusAtPoint = vendorOperation(0x9026, 'FujiFocusAtPoint', 'none',
    [uint32Parameter('Point', 'The AF point as 0x0302XXYY: column XX and row YY', true)],
    'Moves the AF point, focuses there and holds focus. Hardware-verified on an X100VI.')
export const FujiUnlockFocus = vendorOperation(0x9027, 'FujiUnlockFocus', 'none', [],
    'Releases the focus FujiFocusAtPoint holds; the AF point stays. Hardware-verified on an X100VI.')

/*
 * Image viewing's opening reads, in the order FujiKit sends them (FujiWifiCamera.swift at
 * becd89398116602c0a6151a02d1cdb528f758c91). An X100VI (firmware 1.32) listed its card after this
 * order and answered nothing after a shorter one.
 */
const viewObject = uint32Parameter('ObjectHandle', 'The object asked about; 0x10000001 opens the listing', true)
export const FujiGetViewObjectInfo = vendorOperation(0x9054, 'FujiGetViewObjectInfo', 'out', [viewObject],
    'Image viewing: extended ObjectInfo. Hardware-verified on an X100VI (142 bytes).')
export const FujiGetViewThumb = vendorOperation(0x9055, 'FujiGetViewThumb', 'out', [viewObject],
    'Image viewing: extended thumbnail. Hardware-verified on an X100VI (31 KB).')
export const FujiGetImportFolders = vendorOperation(0x9050, 'FujiGetImportFolders', 'out', [],
    'Image viewing: the card\'s folders. Hardware-verified on an X100VI (129 bytes).')
export const FujiGetImportDates = vendorOperation(0x9053, 'FujiGetImportDates', 'out',
    [uint32Parameter('First', 'First entry', true), uint32Parameter('Count', 'Entries asked for', true)],
    'Image viewing: the dates with files. Hardware-verified on an X100VI (31 bytes).')

export const fujifilmOperationRegistry = {
    FujiGetViewObjectInfo,
    FujiGetViewThumb,
    FujiGetImportFolders,
    FujiGetImportDates,
    FujiGetDeviceInfo,
    FujiFocusAtPoint,
    FujiUnlockFocus,
    FujiGetLastImage,
    FujiStartRecording,
    FujiStopRecording,
    FujiStepShutterSpeed,
    FujiStepFNumber,
    FujiStepExposureBias,
} as const satisfies { [key: string]: OperationDefinition }
