import { baseCodecs } from '@ptp/types/codec'
import type { OperationDefinition } from '@ptp/types/operation'

/*
 * Nikon vendor operations a Z body advertises that no workflow uses yet, so a camera's operation list reads
 * as named commands and a recording of one can be decoded. Codes, names, data direction and parameter order
 * are from Nikon's Z6 III USB/MTP command reference rev 2 (the section is given per group); the names are the
 * ones libgphoto2's ptp.h uses where it has the code. Descriptions are Slate's. Data phases are left as bytes:
 * a dataset gets a codec when something reads it. Nothing here is sent by a driver, and a definition is not
 * support: the Z6 III lists these, other bodies list fewer.
 */
type Parameters = OperationDefinition['operationParameters']
const required = <const Name extends string>(name: Name, description: string) =>
    ({ name, description, codec: baseCodecs.uint32, required: true }) as const
const optional = <const Name extends string>(name: Name, description: string) =>
    ({ name, description, codec: baseCodecs.uint32, required: false }) as const
/** An operation with operation and response parameters. */
const operation = <
    const Code extends number,
    const Name extends string,
    const Direction extends 'none' | 'in' | 'out',
    const Operation extends Parameters,
    const Response extends Parameters,
>(
    code: Code,
    name: Name,
    description: string,
    dataDirection: Direction,
    operationParameters: Operation,
    responseParameters: Response
) => ({ code, name, description, dataDirection, operationParameters, responseParameters }) as const
/** An operation that answers with no response parameters. */
const request = <
    const Code extends number,
    const Name extends string,
    const Direction extends 'none' | 'in' | 'out',
    const Operation extends Parameters,
>(
    code: Code,
    name: Name,
    description: string,
    dataDirection: Direction,
    operationParameters: Operation
) => operation(code, name, description, dataDirection, operationParameters, [])
/** An operation with no parameters either way. */
const plain = <const Code extends number, const Name extends string, const Direction extends 'none' | 'in' | 'out'>(
    code: Code,
    name: Name,
    description: string,
    dataDirection: Direction
) => operation(code, name, description, dataDirection, [], [])

const objectHandle = required('ObjectHandle', 'Object handle')
const shootingMode = required('ShootingMode', '0 the photo shooting menu, 1 the video recording menu')
const propertyGroup = required('PropertyGroup', 'Property group number')
const pictureControl = required('PicCtrlItem', 'Picture Control, as the ActivePicCtrlItem property numbers them')
const pictureControlHlg = required(
    'PicCtrlHlgItem',
    'HLG Picture Control, as the ActivePicCtrlHlgItem property numbers them; 0xFFFFFFFF for all'
)

export const nikonReferenceOperations = {
    // 6.2.2 Vendor
    SaveCameraSetting: plain(
        0x9420,
        'SaveCameraSetting',
        'Saves the camera settings as switching the camera off does',
        'none'
    ),
    ChangeMonitorOff: request(
        0x9422,
        'ChangeMonitorOff',
        'Forces the main monitor off, or lets it follow the camera again',
        'none',
        [required('MonitorOffStatus', '0 cancel the forced off, 1 force the monitor off')]
    ),
    ResetMenu: request(0x9436, 'ResetMenu', 'Resets one group of camera settings', 'none', [
        required(
            'ResetType',
            'Which settings: 0x0001 photo shooting menu, 0x0002 photo white balance, 0x0102 video white balance, 0x0201 custom menu, and others the body lists'
        ),
        optional('Bank', 'Settings bank, for a reset type that takes one'),
    ]),
    RegisterDevicePropGroup: request(
        0x943d,
        'RegisterDevicePropGroup',
        'Registers a group of device properties, sent as an array of property codes',
        'in',
        [propertyGroup]
    ),
    GetDevicePropDescList: request(
        0x943e,
        'GetDevicePropDescList',
        'Reads every descriptor of a registered property group in one transfer',
        'out',
        [propertyGroup]
    ),
    GetDevicePropValueList: request(
        0x943f,
        'GetDevicePropValueList',
        'Reads every current value of a registered property group in one transfer',
        'out',
        [propertyGroup]
    ),
    OperationDataNone: request(
        0x9440,
        'OperationDataNone',
        'Runs a command named by a 4-byte operation code, with no data phase',
        'none',
        [
            required('OperationCode', 'Operation code, 4-byte extension'),
            optional('Parameter1', "The named command's first parameter"),
            optional('Parameter2', "The named command's second parameter"),
            optional('Parameter3', "The named command's third parameter"),
            optional('Parameter4', "The named command's fourth parameter"),
        ]
    ),
    OperationReceiveData: request(
        0x9441,
        'OperationReceiveData',
        'Runs a command named by a 4-byte operation code that returns data',
        'out',
        [
            required('OperationCode', 'Operation code, 4-byte extension'),
            optional('Parameter1', "The named command's first parameter"),
            optional('Parameter2', "The named command's second parameter"),
            optional('Parameter3', "The named command's third parameter"),
            optional('Parameter4', "The named command's fourth parameter"),
        ]
    ),
    OperationSendData: request(
        0x9442,
        'OperationSendData',
        'Runs a command named by a 4-byte operation code that takes data',
        'in',
        [
            required('OperationCode', 'Operation code, 4-byte extension'),
            optional('Parameter1', "The named command's first parameter"),
            optional('Parameter2', "The named command's second parameter"),
            optional('Parameter3', "The named command's third parameter"),
            optional('Parameter4', "The named command's fourth parameter"),
        ]
    ),
    GetCommandFeature: request(
        0x944c,
        'GetCommandFeature',
        'Reads what the camera supports for one operation code',
        'out',
        [required('OperationCode', 'Operation code asked about'), required('Index', 'Feature index; 0 on a Z6 III')]
    ),
    SetPortraitImpressionBalanceData: request(
        0x9453,
        'SetPortraitImpressionBalanceData',
        'Writes one Portrait Impression Balance mode',
        'in',
        [
            required('ModeNumber', 'Mode, as the PortraitImpressionBalance property numbers them; Off is not one'),
            shootingMode,
        ]
    ),
    GetPortraitImpressionBalanceDataList: request(
        0x9454,
        'GetPortraitImpressionBalanceDataList',
        'Reads the Portrait Impression Balance modes',
        'out',
        [
            required('ModeNumber', 'Mode, as the PortraitImpressionBalance property numbers them'),
            shootingMode,
            required('DefaultFlag', '0 the current values, 1 the defaults'),
        ]
    ),
    ClearEvent: plain(0x9461, 'ClearEvent', 'Discards the events the camera is holding', 'none'),
    GetCameraSettingData: plain(
        0x946d,
        'GetCameraSettingData',
        'Reads the camera settings file saved on the memory card',
        'out'
    ),
    SendCameraSettingData: plain(
        0x946e,
        'SendCameraSettingData',
        'Saves a camera settings file to the memory card',
        'in'
    ),

    // 6.2.3 Vendor (Object)
    GetLargeThumb: request(0x90c4, 'GetLargeThumb', "Reads an object's large thumbnail", 'out', [objectHandle]),
    GetVendorStorageIDs: plain(
        0x9209,
        'GetVendorStorageIDs',
        'Lists the storages that hold a card, where GetStorageIDs also lists empty slots in application mode',
        'out'
    ),
    GetFhdPicture: request(0x920f, 'GetFhdPicture', "Reads a card object's Full HD image", 'out', [objectHandle]),
    GetPartialObjectHighSpeed: operation(
        0x9400,
        'GetPartialObjectHighSpeed',
        'Reads the next part of an object, continuing from where the last read ended',
        'out',
        [
            objectHandle,
            required('TransferMaxSize', 'Most bytes to return'),
            required('Terminate', '0 continue the transfer, 1 end it'),
        ],
        [
            required('ActualBytesSent', 'Bytes sent'),
            required('OffsetLower', 'Offset the read began at (lower 32 bits)'),
            required('OffsetUpper', 'Offset the read began at (upper 32 bits)'),
        ]
    ),
    CancelImagesInSdram: request(
        0x940c,
        'CancelImagesInSdram',
        'Cancels the transfer of an object held in SDRAM',
        'none',
        [objectHandle]
    ),
    GetObjectsMetaData: request(
        0x9434,
        'GetObjectsMetaData',
        'Lists the handles and metadata of the objects on a card; SDRAM objects are left out',
        'out',
        [
            required('StorageID', 'Storage to list'),
            optional('ObjectFormatCode', 'Only objects of this format'),
            optional('AssociationHandle', 'Only objects in this folder'),
        ]
    ),
    GetVideoCodec: operation(
        0x9477,
        'GetVideoCodec',
        "Reads a video object's codec and bit depth",
        'none',
        [objectHandle],
        [
            required('VideoCodec', '0x00 H.264, 0x01 H.265, 0x02 N-RAW, 0x11 ProRes RAW HQ, 0x21 ProRes 422 HQ'),
            required('BitDepth', 'Bits per sample; 0 when the body has none to report'),
        ]
    ),

    // 6.2.4 Vendor (Shooting)
    TerminateCapture: request(0x920c, 'TerminateCapture', 'Stops shooting the host started', 'none', [
        required('Reserved1', 'Reserved; 0'),
        required('Reserved2', 'Reserved; 0'),
    ]),
    ChangeAELock: request(0x9426, 'ChangeAELock', 'Locks or releases the exposure or white balance lock', 'none', [
        required('LockValue', '0 released, 1 locked and held'),
        optional('LockType', '0 exposure, 1 white balance'),
    ]),
    InitiatePixelMapping: plain(0x9433, 'InitiatePixelMapping', 'Starts pixel mapping', 'none'),
    InitiateOpenCaptureV: operation(
        0x9445,
        'InitiateOpenCaptureV',
        'Starts interval timer or focus shift shooting',
        'none',
        [required('CaptureSort', 'Which sequence: 1 interval timer shooting, and focus shift where the body has it')],
        [
            required('NumberOfShots', 'Shots the sequence will take'),
            required('ShootingTimeSeconds', 'How long the sequence will run, in seconds'),
        ]
    ),
    TerminateOpenCaptureV: plain(
        0x9446,
        'TerminateOpenCaptureV',
        'Stops interval timer or focus shift shooting',
        'none'
    ),
    GetOpenCaptureInfo: request(
        0x9447,
        'GetOpenCaptureInfo',
        'Reads the state of interval timer or focus shift shooting',
        'out',
        [required('CaptureSort', 'Which sequence, as InitiateOpenCaptureV numbers them')]
    ),
    SetFlickerReductionShutterSpeed: request(
        0x9463,
        'SetFlickerReductionShutterSpeed',
        'Steps the shutter speed used for high-frequency flicker reduction',
        'none',
        [
            required('Direction', '0 towards faster speeds, 1 towards slower'),
            required('Steps', 'Steps to move, 1 to 10'),
        ]
    ),

    // 6.2.5 Vendor (Lens)
    GetManualSettingLensData: request(
        0x9432,
        'GetManualSettingLensData',
        'Reads the non-CPU lens data saved in the setup menu',
        'out',
        [required('LensNumber', 'Lens, as the ManualSettingLensNo property numbers them; 0xFFFFFFFF for all')]
    ),

    // 6.2.6 Vendor (LiveView)
    GetLiveViewCompressedSize: plain(
        0x9423,
        'GetLiveViewCompressedSize',
        'Reads the most bytes a GetLiveViewImageEx frame can be',
        'out'
    ),

    // 6.2.7 Vendor (Video)
    GetHLGQualityData: plain(0x942e, 'GetHLGQualityData', "Reads the video menu's HLG quality adjustment", 'out'),
    SetHLGQualityData: plain(0x942f, 'SetHLGQualityData', "Writes the video menu's HLG quality adjustment", 'in'),

    // 6.2.8 Vendor (White balance)
    SetPreWbData: request(
        0x90c9,
        'SetPreWbData',
        'Writes a preset manual white balance slot, with its thumbnail as the data',
        'in',
        [
            required(
                'ThumbnailAndMode',
                'Byte 1 the thumbnail rotation (0 horizontal, 1 grip up, 2 grip down), byte 2 the shooting mode (0 photo, 1 video)'
            ),
            required('PreWbGainValue', 'White balance gain'),
            required('PreWbThumImageSize', 'Thumbnail size in bytes'),
        ]
    ),
    StartSpotWb: plain(0x9402, 'StartSpotWb', 'In live view, waits for a spot white balance measurement', 'none'),
    EndSpotWb: plain(0x9403, 'EndSpotWb', 'Stops waiting for a spot white balance measurement', 'none'),
    ChangeSpotWbArea: request(0x9404, 'ChangeSpotWbArea', 'Moves the spot white balance area', 'none', [
        required('X', 'Horizontal position'),
        required('Y', 'Vertical position'),
    ]),
    MeasureSpotWb: plain(0x9405, 'MeasureSpotWb', 'Measures spot white balance at the area', 'none'),
    EndSpotWbResultDisp: plain(0x9406, 'EndSpotWbResultDisp', 'Closes the spot white balance result screen', 'none'),

    // 6.2.9 Vendor (Picture Control)
    GetPicCtrlData: request(0x90cc, 'GetPicCtrlData', "Reads one Picture Control's settings", 'out', [
        pictureControl,
        required('DefaultFlag', '0 the current values, 1 the defaults'),
        optional('ShootingMode', '0 the photo shooting menu, 1 the video recording menu'),
    ]),
    SetPicCtrlData: request(0x90cd, 'SetPicCtrlData', "Writes one Picture Control's settings", 'in', [
        pictureControl,
        required('Reserved', 'Reserved; 0'),
        optional('ShootingMode', '0 the photo shooting menu, 1 the video recording menu'),
    ]),
    DeleteCustomPicCtrl: request(0x90ce, 'DeleteCustomPicCtrl', 'Deletes a custom Picture Control', 'none', [
        required('CustomPicCtrlItem', 'Custom Picture Control to delete'),
        optional('ShootingMode', '0 the photo shooting menu, 1 the video recording menu'),
    ]),
    GetPicCtrlCapability: request(
        0x90cf,
        'GetPicCtrlCapability',
        'Reads what can be adjusted in the Picture Control another is based on',
        'out',
        [pictureControl, optional('ShootingMode', '0 the photo shooting menu, 1 the video recording menu')]
    ),
    GetPicCtrlDataList: request(
        0x9443,
        'GetPicCtrlDataList',
        'Reads the settings of one Picture Control or of all',
        'out',
        [
            required(
                'PicCtrlItem',
                'Picture Control, as the ActivePicCtrlItem property numbers them; 0xFFFFFFFF for all'
            ),
            shootingMode,
        ]
    ),
    GetPicCtrlCapabilityList: request(
        0x9444,
        'GetPicCtrlCapabilityList',
        'Reads what can be adjusted in one Picture Control or in all',
        'out',
        [
            required(
                'PicCtrlItem',
                'Picture Control, as the ActivePicCtrlItem property numbers them; 0xFFFFFFFF for all'
            ),
            shootingMode,
        ]
    ),
    GetPicCtrlHlgDataList: request(
        0x944d,
        'GetPicCtrlHlgDataList',
        'Reads the settings of one HLG Picture Control or of all',
        'out',
        [pictureControlHlg]
    ),
    SetPicCtrlHlgData: request(0x944e, 'SetPicCtrlHlgData', "Writes one HLG Picture Control's settings", 'in', [
        required('PicCtrlHlgItem', 'HLG Picture Control, as the ActivePicCtrlHlgItem property numbers them'),
    ]),
    GetPicCtrlHlgCapabilityList: request(
        0x944f,
        'GetPicCtrlHlgCapabilityList',
        'Reads what can be adjusted in one HLG Picture Control or in all',
        'out',
        [pictureControlHlg]
    ),

    // 6.2.10 Vendor (IPTC)
    GetIPTCInfo: request(0x9401, 'GetIPTCInfo', 'Reads whether an object carries IPTC information', 'out', [
        objectHandle,
    ]),
    GetIPTCPresetInfo: request(0x9412, 'GetIPTCPresetInfo', 'Reads one IPTC preset or all of them', 'out', [
        required('PresetNumber', '0 every preset, 1 to 10 an NMS-IPTC preset, 11 to 13 an XMP-IPTC preset'),
    ]),
    SetIPTCPresetInfo: request(0x9413, 'SetIPTCPresetInfo', 'Writes one IPTC preset or all of them', 'in', [
        required('PresetNumber', '0 every preset, otherwise the preset to write'),
    ]),

    // 6.2.11 Vendor (Speedlight)
    GetSBHandles: request(0x9414, 'GetSBHandles', 'Lists the handles of the flash units on the camera', 'out', [
        optional('SBGroupID', 'Only the units of this group'),
    ]),
    GetSBAttrDesc: request(0x9415, 'GetSBAttrDesc', "Reads the descriptors of a flash unit's attributes", 'out', [
        optional('SBHandle', 'Flash unit'),
        optional('SBAttrID', 'Attribute'),
    ]),
    GetSBAttrValue: request(0x9416, 'GetSBAttrValue', "Reads a flash unit's attribute values", 'out', [
        optional('SBHandle', 'Flash unit'),
        optional('SBAttrID', 'Attribute'),
    ]),
    SetSBAttrValue: plain(0x9417, 'SetSBAttrValue', "Writes a flash unit's attribute values, named in the data", 'in'),
    GetSBGroupAttrDesc: request(
        0x9418,
        'GetSBGroupAttrDesc',
        "Reads the descriptors of a flash group's attributes",
        'out',
        [optional('SBGroupID', 'Flash group'), optional('SBGroupAttrID', 'Attribute')]
    ),
    GetSBGroupAttrValue: request(0x9419, 'GetSBGroupAttrValue', "Reads a flash group's attribute values", 'out', [
        optional('SBGroupID', 'Flash group'),
        optional('SBGroupAttrID', 'Attribute'),
    ]),
    SetSBGroupAttrValue: plain(
        0x941a,
        'SetSBGroupAttrValue',
        "Writes a flash group's attribute values, named in the data",
        'in'
    ),
    TestFlash: request(0x941b, 'TestFlash', 'Fires a flash unit as a test', 'none', [
        required('FlashMode', 'Flash mode; 0'),
        required('SBHandle', 'Flash unit to fire'),
    ]),
} as const satisfies { [key: string]: OperationDefinition }
