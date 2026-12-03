/** Numeric control allowlist from Slate capturePropertyCodes (ae8fa41), and the additions below.
 * Canon FixedMovie (0xd1c2 / 53698): libgphoto2 ptp.h and config.c eosmovieswitch,
 * read-only UINT32. Canon EDSDK 13.20.21 calls this FixedMovie (SDK ID differs).
 * Unknown, text, network, clock and identity values are deliberately excluded. */
export const protocolProperties: Record<number, readonly number[]> = {
    '0': [
        20481, 20482, 20484, 20485, 20487, 20488, 20489, 20490, 20491, 20492, 20493, 20494, 20495, 20496, 20498, 20499,
        20500, 20501, 20502, 20503, 20504, 20505, 20506, 20507, 20508, 20512, 20513, 20514, 20516, 20517, 20518, 20519,
        20520, 20521, 20522, 20523, 20524,
    ],
    '1193': [
        20481, 20482, 20484, 20485, 20487, 20488, 20489, 20490, 20491, 20492, 20493, 20494, 20495, 20496, 20498, 20499,
        20500, 20501, 20502, 20503, 20504, 20505, 20506, 20507, 20508, 20512, 20513, 20514, 20516, 20517, 20518, 20519,
        20520, 20521, 20522, 20523, 20524, 53505, 53506, 53507, 53508, 53509, 53510, 53511, 53512, 53513, 53514, 53515,
        53516, 53517, 53518, 53519, 53520, 53524, 53526, 53531, 53532, 53536, 53538, 53560, 53591, 53625, 53653, 53667, 53680,
        53687, 53688, 53690, 53691, 53692, 53696, 53697, 53698, 53699, 53705, 53709, 53717, 53721,
    ],
    '1200': [
        20481, 20482, 20484, 20485, 20487, 20488, 20489, 20490, 20491, 20492, 20493, 20494, 20495, 20496, 20498, 20499,
        20500, 20501, 20502, 20503, 20504, 20505, 20506, 20507, 20508, 20512, 20513, 20514, 20516, 20517, 20518, 20519,
        20520, 20521, 20522, 20523, 20524, 53270, 53278, 53332, 53345, 53412, 53421, 53504, 53505, 53550, 53576, 53590,
        53670, 53672, 53673, 53674, 53688, 53745, 53746, 53754, 53786, 53818, 118805, 118806, 118900, 118901,
    ],
    '1356': [
        0, 20481, 20482, 20484, 20485, 20487, 20488, 20489, 20490, 20491, 20492, 20493, 20494, 20495, 20496, 20498,
        20499, 20500, 20501, 20502, 20503, 20504, 20505, 20506, 20507, 20508, 20512, 20513, 20514, 20516, 20517, 20518,
        20519, 20520, 20521, 20522, 20523, 20524, 53276, 53584, 53591, 53592, 53593, 53685, 53688, 53763, 53767, 53773,
        53775, 53777, 53779, 53780, 53789, 53790, 53793, 53794, 53804, 53825, 53826, 53841, 53842, 53843, 53850, 53851,
        53852, 53853, 53854, 53855, 53856, 53866, 53894, 53909, 53953, 53954, 53960, 53990, 54034, 54035,
    ],
}

/**
 * Codes capturePropertyCodes gained after ae8fa41, added with #144 (2026-12-02/03): the Canon and Nikon parity controls,
 * Nikon's Picture Controls and warning bits, and Sony's looks, picture profile and operating mode. A
 * collector from before then refuses evidence of them; the client steps down by leaving it out.
 */
export const protocolPropertiesAdded20261202: Record<number, readonly number[]> = {
    '1193': [0xd12c, 0xd194, 0xd21a, 0xd229, 0xd243, 0xd25e, 0xd295, 0xd29e],
    '1200': [
        0xd030, 0xd05d, 0xd078, 0xd0a0, 0xd0a2, 0xd0a8, 0xd0af, 0xd0c0, 0xd0c1, 0xd0c2, 0xd0e7, 0xd102, 0xd138, 0xd1ab, 0xd1ac, 0xd1af, 0xd1f8,
        0xd1f9, 0xd200, 0xd20d, 0xd237, 0x1d000, 0x1d001, 0x1d005, 0x1d006, 0x1d01c, 0x1d028, 0x1d029, 0x1d033,
    ],
    '1356': [0xd0bc, 0xd0d9, 0xd0da, 0xd0df, 0xd0fa, 0xd23f, 0xd240, 0xe050],
}
for (const [vendor, codes] of Object.entries(protocolPropertiesAdded20261202))
    protocolProperties[Number(vendor)] = [...(protocolProperties[Number(vendor)] ?? []), ...codes]
