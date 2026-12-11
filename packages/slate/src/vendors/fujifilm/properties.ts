import type { PropertyDefinition } from '@ptp/types/property'

/**
 * Shooting property codes/types: libgphoto2 config.c and ptp.h at 02d92fea8a269eb94330a4eade204ba799433606.
 * https://github.com/gphoto/libgphoto2/blob/02d92fea8a269eb94330a4eade204ba799433606/camlibs/ptp2/config.c#L12079
 * Preset codes: filmkit constants.ts at 9e3bbcf858b1f9dc522e90adf7e385554f5969e2, corroborated by
 * apolozanionut's X-T50 firmware 1.31 captures: https://github.com/eggricesoy/filmkit/issues/12.
 *
 * Preserve raw values. Preset grain 6 and white balance 0x8008 occur in the capture; a guessed enum
 * would reject them. Access permits an operation; the camera's descriptor/mode still governs it.
 * Preset properties address the slot selected by 0xd18c, not the active shooting settings.
 */
const scalar = <Name extends string>(code: number, name: Name, description: string, signed = false) =>
    ({
        code,
        name,
        description,
        datatype: signed ? 0x0003 : 0x0004,
        access: 'GetSet',
        codec: registry => (signed ? registry.codecs.int16 : registry.codecs.uint16),
    }) as const satisfies PropertyDefinition<number>

const wide = <Name extends string>(code: number, name: Name, description: string) =>
    ({
        code,
        name,
        description,
        datatype: 0x0006,
        access: 'GetSet',
        codec: registry => registry.codecs.uint32,
    }) as const satisfies PropertyDefinition<number>

/*
 * Wi-Fi remote shooting. Codes and the session order: libfuji fuji.c and fujiptp.h at
 * 59034fb7aa26a7a62f9c20e2f5f9442454753c1f. Each was read on an X100VI (firmware 1.32) on 2026-12-10.
 */
export const FujiCameraState = scalar(0xdf00, 'FujiCameraState', 'What the body started its Wi-Fi for; 6 is remote shooting')
export const FujiClientState = scalar(0xdf01, 'FujiClientState', 'The mode the client asks for; 22 is remote shooting with live view')
export const FujiRemoteSessionVersion = wide(0xdf2a, 'FujiRemoteSessionVersion', 'Read and written back unchanged before remote shooting opens')
/*
 * Image viewing over Wi-Fi (the body's Wi-Fi started for viewing, client state 20). Codes and order:
 * FujiKit FujiWifiCamera.swift and PTPCardSource.swift at becd89398116602c0a6151a02d1cdb528f758c91,
 * whose importer listed and read an X100VI's (firmware 1.32) card in this order on 2026-12-10:
 * the view version read and written back, both transfer switches cleared, then full-size files
 * and real sizes asked for. The card's handles are the list under FujiViewHandles (a count, then
 * that many 32-bit handles, newest first); the standard storage and handle operations go unanswered.
 */
export const FujiViewVersion = wide(0xdf28, 'FujiViewVersion', 'Read and written back unchanged before image viewing')
export const FujiViewCompression = scalar(0xd226, 'FujiViewCompression', 'Image viewing: 2 asks for the files as stored')
export const FujiViewRealSize = scalar(0xd227, 'FujiViewRealSize', 'Image viewing: 1 makes ObjectInfo carry the stored size')
export const FujiViewFolderVersion = wide(0xd22b, 'FujiViewFolderVersion', 'Image viewing: read before the dates are listed')
export const FujiViewHandles = wide(0xd621, 'FujiViewHandles', 'Image viewing: the card\'s object handles, read as a list')

/** Sensitivity: bit 31 is Auto (the low bits its ceiling), bit 30 an extended value. A write takes effect. */
export const FujiRemoteISO = wide(0xd02a, 'FujiRemoteISO', 'Remote-shooting sensitivity')
/** Movie mode keeps its own sensitivity: 0xFFFFFFFF is Auto, and the body lists its values only while in movie mode (X100VI, 2026-12-10). */
export const FujiRemoteMovieISO = wide(0xd02b, 'FujiRemoteMovieISO', 'Remote-shooting sensitivity in movie mode')
/** 1000 divided by the value's low 31 bits is the exposure in seconds; bit 31 marks a fraction of a second. */
export const FujiRemoteShutterSpeed = wide(0xd240, 'FujiRemoteShutterSpeed', 'Remote-shooting shutter speed')

/** The standard WhiteBalance code with Fujifilm's values (0x8001 and up), which the standard codec does not name. */
/**
 * The body's battery as text, the percentage first: `50,0,0` on an X100VI over USB in RAW conversion
 * mode (2026-12-10). Code and meaning: fujifilm-ptp-recipes xsdk-live-shooting-properties.md at
 * 6bb63c9007a497111ae38d1a363ae30be98a0fd9.
 */
export const FujiBatteryInfo = {
    code: 0xd36b,
    name: 'FujiBatteryInfo',
    description: 'Battery state as text, the percentage first',
    datatype: 0xffff,
    access: 'Get',
    codec: registry => registry.codecs.string,
} as const satisfies PropertyDefinition<string>

/** The f-numbers the attached lens offers, in hundredths, as text: `350,400,450` on an X-T4's 18-135mm (its capability dump; LensFNumberList in libfuji lib/fujiptp.h). */
export const FujiLensFNumberList = {
    code: 0xd38d,
    name: 'FujiLensFNumberList',
    description: 'F-numbers the attached lens offers, in hundredths, as text',
    datatype: 0xffff,
    access: 'Get',
    codec: registry => registry.codecs.string,
} as const satisfies PropertyDefinition<string>

export const FujiRemoteWhiteBalance = scalar(0x5005, 'FujiRemoteWhiteBalance', 'Remote-shooting white balance')
/** The standard FocusMode code: 1 manual, 0x8001 single AF, 0x8002 continuous AF (fuji-cam-wifi-tool capabilities.hpp). */
export const FujiRemoteFocusMode = scalar(0x500a, 'FujiRemoteFocusMode', 'Remote-shooting focus mode, set by the body\'s own switch')
/** One property (0xD241) carries the photo size and its aspect ratio; each is read from it under its own name. */
export const FujiRemoteImageSize = scalar(0xd241, 'FujiRemoteImageSize', 'Remote-shooting photo size, from the size and aspect code')
export const FujiRemoteAspectRatio = scalar(0xd241, 'FujiRemoteAspectRatio', 'Remote-shooting aspect ratio, from the size and aspect code')
/**
 * The shutter in use, read on its own: it is not in the state list. FUJIFILM's app shows no icon for 0
 * and its electronic-shutter icon for 1 (XApp 2.7.6 property_icon_current_shutter_type, PROPERTY_CURRENT_SHUTTER_TYPE);
 * an X100VI (firmware 1.32) read 0 on 2026-12-10. The app only shows it, and nothing writes it.
 */
export const FujiRemoteShutterType = {
    code: 0xd243,
    name: 'FujiRemoteShutterType',
    description: 'Remote-shooting shutter in use: 0 mechanical, 1 electronic',
    datatype: 0x0002,
    access: 'Get',
    codec: registry => registry.codecs.uint8,
} as const satisfies PropertyDefinition<number>
/** The image quality code (0xD018) names the files written and the JPEG's quality at once; this is its quality half. */
export const FujiJpegQuality = scalar(0xd018, 'FujiJpegQuality', 'JPEG quality, from the image quality code')

/**
 * The standard FlashMode code with Fujifilm's values. An X100VI (firmware 1.32) lists 0x8009 and
 * 0x800a; fuji-cam-wifi-tool capabilities.hpp names them FLASH_DISABLE and FLASH_ENABLE. Not yet written on hardware.
 */
export const FujiRemoteFlashMode = scalar(0x500c, 'FujiRemoteFlashMode', 'Remote-shooting flash')
/**
 * The standard CaptureDelay code as Fujifilm's self-timer index: an X100VI lists 0, 2 and 4, which
 * fuji-cam-wifi-tool capabilities.hpp names TIMER_OFF, TIMER_2SEC and TIMER_10SEC. Not yet written on hardware.
 */
export const FujiRemoteSelfTimer = scalar(0x5012, 'FujiRemoteSelfTimer', 'Remote-shooting self-timer')
/** The standard ExposureTime code as a tethered body counts it, in microseconds: 64000000 is its 60 seconds. Not read from a camera yet. */
export const FujiExposureMicroseconds = wide(0x500d, 'FujiExposureMicroseconds', 'Tethered-shooting exposure time in microseconds')
/** The standard ExposureIndex code as a tethered body lists it: the ISO number, or -1, -2 and -3 (as 32-bit two's complement) for its three Auto settings. */
export const FujiTetherISO = wide(0x500f, 'FujiTetherISO', 'Tethered-shooting sensitivity: an ISO number, or a negative Auto setting')
/** The same code over USB in tethered shooting, where it is the standard delay in milliseconds (an X-T4 lists 10000, 2000 and 0). */
export const FujiSelfTimerDelay = scalar(0x5012, 'FujiSelfTimerDelay', 'Tethered-shooting self-timer delay in milliseconds')

/**
 * Still or movie in remote shooting: 0 stills, 1 movie, one byte. FUJIFILM XApp 2.7.6 writes it from
 * its remote screen's still/movie switch (SDK_SetDriveMode) and reads it back as "DriveMode". Measured
 * on an X100VI (firmware 1.32): a remote session read 0 with the body's own drive setting on MOVIE,
 * FujiStartRecording took a photo until 1 was written, and recorded a clip after. The body's changed-
 * value list carries another number under this code, so it is read on its own.
 */
export const FujiRemoteDriveMode = {
    code: 0xd246,
    name: 'FujiRemoteDriveMode',
    description: 'Remote-shooting still or movie mode',
    datatype: 0x0002,
    access: 'GetSet',
    codec: registry => registry.codecs.uint8,
} as const satisfies PropertyDefinition<number>

export const fujifilmPropertyRegistry = {
    FujiRemoteDriveMode,
    FujiRemoteWhiteBalance,
    FujiRemoteFlashMode,
    FujiRemoteSelfTimer,
    FujiSelfTimerDelay,
    FujiExposureMicroseconds,
    FujiTetherISO,
    FujiRemoteFocusMode,
    FujiRemoteImageSize,
    FujiRemoteAspectRatio,
    FujiJpegQuality,
    FujiRemoteShutterType,
    FujiCameraState,
    FujiClientState,
    FujiRemoteSessionVersion,
    FujiViewVersion,
    FujiViewCompression,
    FujiViewFolderVersion,
    FujiViewRealSize,
    FujiViewHandles,
    FujiRemoteISO,
    FujiRemoteShutterSpeed,
    FujiFilmSimulation: scalar(0xd001, 'FujiFilmSimulation', 'Shooting film simulation code'),
    FujiDynamicRange: scalar(0xd007, 'FujiDynamicRange', 'Shooting dynamic range percentage'),
    FujiColor: scalar(0xd008, 'FujiColor', 'Shooting color setting, raw Fujifilm value'),
    FujiColorSpace: scalar(0xd00a, 'FujiColorSpace', 'Shooting color space code'),
    FujiWhiteBalanceShiftRed: scalar(0xd00b, 'FujiWhiteBalanceShiftRed', 'Signed red white-balance shift', true),
    FujiWhiteBalanceShiftBlue: scalar(0xd00c, 'FujiWhiteBalanceShiftBlue', 'Signed blue white-balance shift', true),
    FujiColorTemperature: scalar(0xd017, 'FujiColorTemperature', 'Shooting color temperature'),
    FujiImageQuality: scalar(0xd018, 'FujiImageQuality', 'Shooting image-format code'),
    FujiNoiseReduction: scalar(0xd01c, 'FujiNoiseReduction', 'Shooting noise reduction, raw Fujifilm code'),
    FujiPriorityMode: scalar(0xd207, 'FujiPriorityMode', 'Tethered-shooting priority: 1 camera, 2 computer'),
    FujiCaptureControl: scalar(0xd208, 'FujiCaptureControl', 'Tethered-shooting action that the next InitiateCapture carries out'),
    FujiAfStatus: scalar(0xd209, 'FujiAfStatus', 'Tethered-shooting autofocus state: 1 busy, 2 focused, 3 failed'),
    FujiRawCompression: scalar(0xd022, 'FujiRawCompression', 'RAW compression code'),
    FujiLiveViewImageSize: scalar(0xd174, 'FujiLiveViewImageSize', 'Tethered live view picture size: 1 XGA, 2 VGA, 3 QVGA'),
    FujiGrainEffect: scalar(0xd023, 'FujiGrainEffect', 'Shooting grain-effect code'),
    FujiDynamicRangePriority: scalar(0xd02e, 'FujiDynamicRangePriority', 'Dynamic-range priority code'),
    FujiColorChromeFxBlue: scalar(0xd030, 'FujiColorChromeFxBlue', 'Shooting Color Chrome FX Blue code'),
    FujiClarity: scalar(0xd032, 'FujiClarity', 'Shooting clarity, raw Fujifilm value'),
    FujiSmoothSkin: scalar(0xd189, 'FujiSmoothSkin', 'Shooting smooth-skin effect code'),
    FujiHighlightTone: scalar(0xd320, 'FujiHighlightTone', 'Shooting highlight tone, raw Fujifilm value'),
    FujiShadowTone: scalar(0xd321, 'FujiShadowTone', 'Shooting shadow tone, raw Fujifilm value'),
    FujiPresetSlot: scalar(0xd18c, 'FujiPresetSlot', 'Select custom preset slot; X-T50 captured slots 1 through 7'),
    FujiPresetImageSize: scalar(0xd18e, 'FujiPresetImageSize', 'Selected preset image-size code'),
    FujiPresetImageQuality: scalar(0xd18f, 'FujiPresetImageQuality', 'Selected preset image-quality code'),
    FujiPresetDynamicRange: scalar(0xd190, 'FujiPresetDynamicRange', 'Selected preset dynamic-range percentage'),
    FujiPresetFilmSimulation: scalar(0xd192, 'FujiPresetFilmSimulation', 'Selected preset film-simulation code'),
    FujiPresetMonochromeWarmCool: scalar(0xd193, 'FujiPresetMonochromeWarmCool', 'Selected preset warm/cool tone times ten; conditional write', true),
    FujiPresetMonochromeMagentaGreen: scalar(0xd194, 'FujiPresetMonochromeMagentaGreen', 'Selected preset magenta/green tone times ten; conditional write', true),
    FujiPresetGrainEffect: scalar(0xd195, 'FujiPresetGrainEffect', 'Selected preset grain-effect code'),
    FujiPresetColorChrome: scalar(0xd196, 'FujiPresetColorChrome', 'Selected preset Color Chrome code'),
    FujiPresetColorChromeFxBlue: scalar(0xd197, 'FujiPresetColorChromeFxBlue', 'Selected preset Color Chrome FX Blue code'),
    FujiPresetSmoothSkin: scalar(0xd198, 'FujiPresetSmoothSkin', 'Selected preset smooth-skin code'),
    FujiPresetWhiteBalance: scalar(0xd199, 'FujiPresetWhiteBalance', 'Selected preset white-balance code, including vendor values above 0x8000'),
    FujiPresetWhiteBalanceShiftRed: scalar(0xd19a, 'FujiPresetWhiteBalanceShiftRed', 'Selected preset signed red white-balance shift', true),
    FujiPresetWhiteBalanceShiftBlue: scalar(0xd19b, 'FujiPresetWhiteBalanceShiftBlue', 'Selected preset signed blue white-balance shift', true),
    FujiPresetColorTemperature: scalar(0xd19c, 'FujiPresetColorTemperature', 'Selected preset Kelvin temperature; conditional write'),
    FujiPresetHighlightTone: scalar(0xd19d, 'FujiPresetHighlightTone', 'Selected preset signed highlight tone times ten', true),
    FujiPresetShadowTone: scalar(0xd19e, 'FujiPresetShadowTone', 'Selected preset signed shadow tone times ten', true),
    FujiPresetColor: scalar(0xd19f, 'FujiPresetColor', 'Selected preset signed color value times ten', true),
    FujiPresetSharpness: scalar(0xd1a0, 'FujiPresetSharpness', 'Selected preset signed sharpness times ten', true),
    FujiPresetHighIsoNoiseReduction: scalar(0xd1a1, 'FujiPresetHighIsoNoiseReduction', 'Selected preset high-ISO noise-reduction code; not a signed times-ten value'),
    FujiPresetClarity: scalar(0xd1a2, 'FujiPresetClarity', 'Selected preset signed clarity times ten', true),
    FujiPresetLongExposureNoiseReduction: scalar(0xd1a3, 'FujiPresetLongExposureNoiseReduction', 'Selected preset long-exposure noise-reduction code'),
    FujiPresetColorSpace: scalar(0xd1a4, 'FujiPresetColorSpace', 'Selected preset color-space code'),
} as const
