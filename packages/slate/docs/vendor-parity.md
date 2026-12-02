# Vendor parity

✓ Slate implements it for that vendor · ✗ it doesn't · "none on the camera": that vendor's cameras do not have it (see the notes) · ? not measured. In brackets: the best outcome a real-camera run saw (each run is one body in one mode). Measured by camera:api-check: canon Canon Digital Camera (2026-12-02 23:17 UTC), canon Canon Digital Camera (2026-12-02 23:18 UTC), canon Canon Digital Camera (2026-12-02 23:15 UTC), canon Canon Digital Camera (2026-12-02 23:16 UTC), nikon NIKON DSC Z5_2 (2026-12-02 23:15 UTC), nikon NIKON DSC Z6_3 (2026-12-02 23:16 UTC), sony ILCE-6700 (2026-12-02 23:14 UTC), sony ILME-FX2 (2026-12-02 23:15 UTC), nikon NIKON DSC Z5_2 (2026-12-02 23:35 UTC), nikon NIKON DSC Z6_3 (2026-12-02 23:43 UTC). Results depend on the body's mode and lens.

Operations: Sony 18/19, Canon 14/19, Nikon 15/19. Settings: Sony 27/30, Canon 26/30, Nikon 27/30.

## Needed for Canon and Nikon parity with Sony in Studio (2)

Sony has these, Studio uses them, and Canon or Nikon does not.

| Feature | Sony | Canon | Nikon |
| --- | --- | --- | --- |
| startZoom | ✓ (works) | ✗ needs hardware [1] | ✗ needs hardware [2] |
| stopZoom | ✓ (works) | ✗ needs hardware [3] | ✗ needs hardware [4] |

## Other gaps against Sony (2)

| Feature | Sony | Canon | Nikon |
| --- | --- | --- | --- |
| zoomTo | ✓ (works) | ✗ | ✗ |
| Flash (`flashMode`) | ✓ (works) | ✗ needs hardware [5] | ✓ (works) |

## Missing on Sony too (4)

| Feature | Sony | Canon | Nikon |
| --- | --- | --- | --- |
| nudgeFocus | ✗ | ✗ | ✓ (works) |
| Continuous AF (`continuousAutofocus`) | ✗ | ✓ (works) | ✗ |
| RAW compression (`rawCompression`) | ✗ | ✗ | ✓ (works) |
| Audio recording (`audioRecording`) | ✗ | ✓ (works) | ✗ |

## Everything

| Kind | Feature | Sony | Canon | Nikon | Studio uses |
| --- | --- | --- | --- | --- | --- |
| operation | autofocus | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | setFocusPoint | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | resetFocusPoint | ✓ (works) | ✓ (works) | ✓ (works) |  |
| operation | nudgeFocus | ✗ | ✗ | ✓ (works) |  |
| operation | zoomTo | ✓ (works) | ✗ | ✗ |  |
| operation | startZoom | ✓ (works) | ✗ needs hardware [1] | ✗ needs hardware [2] | yes |
| operation | stopZoom | ✓ (works) | ✗ needs hardware [3] | ✗ needs hardware [4] | yes |
| operation | takePhoto | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | getLiveViewFrame | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | getRecordingState | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | startRecording | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | stopRecording | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | getCardStatus | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | listMedia | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | getMediaPreview | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | downloadMedia | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | getBattery | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | setClock | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | getLiveViewFrame({ overlay: true }) (camera on-screen display) | ✓ (works) | none on the camera [6] | none on the camera [7] | yes |
| setting | Shutter speed (`shutterSpeed`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Aperture (`aperture`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | ISO (`iso`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Exposure mode (`exposureMode`) | ✓ (works) | ✓ (read-only now) | ✓ (read-only now) | yes |
| setting | Exposure compensation (`exposureCompensation`) | ✓ (read-only now) | ✓ (works) | ✓ (works) | yes |
| setting | Metering (`meteringMode`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Photo / video (`photoVideoMode`) | ✓ (works) | ✓ (works) | ✓ (read-only now) | yes |
| setting | Drive mode (`driveMode`) | ✓ (works) | ✓ (works) | ✓ (works) |  |
| setting | White balance (`whiteBalance`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Colour temperature (`colorTemperature`) | ✓ (read-only now) | ✓ (works) | ✓ (read-only now) | yes |
| setting | Look (`pictureStyle`) | ✓ (works) | ✓ (works) | ✓ (works) |  |
| setting | Picture profile (`pictureProfile`) | ✓ (works) | not over USB [8] | ✓ (works) |  |
| setting | Focus mode (`focusMode`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Focus area (`focusArea`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Subject detection (`subjectDetection`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Continuous AF (`continuousAutofocus`) | ✗ | ✓ (works) | ✗ |  |
| setting | Detection subject (`detectionSubject`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Eye selection (`eyeSelection`) | ✓ (works) | ✓ (works) | none on the camera [9] | yes |
| setting | Photo format (`photoFormat`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Photo size (`photoSize`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Aspect ratio (`aspectRatio`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | JPEG quality (`jpegQuality`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | RAW compression (`rawCompression`) | ✗ | ✗ | ✓ (works) |  |
| setting | Flash (`flashMode`) | ✓ (works) | ✗ needs hardware [5] | ✓ (works) |  |
| setting | Video format (`videoFormat`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Video quality (`videoQuality`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Frame rate (`frameRate`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Audio recording (`audioRecording`) | ✗ | ✓ (works) | ✗ | yes |
| setting | Digital zoom (`digitalZoom`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Live-view quality (`liveViewQuality`) | ✓ (works) | none on the camera [10] | ✓ (works) | yes |

## Notes

1. Canon, startZoom: a power-zoom lens or PZ-E adapter (DrivePowerZoom 0x914D, decoded from EDSDK 13.21.10).
2. Nikon, startZoom: a power-zoom lens (on a Z6 III with an ordinary lens, PowerZoomDrive 0x9464 answered Access_Denied with Hi-Res Zoom off and on, 2026-12-02).
3. Canon, stopZoom: a power-zoom lens or PZ-E adapter (DrivePowerZoom 0x914D, decoded from EDSDK 13.21.10).
4. Nikon, stopZoom: a power-zoom lens (on a Z6 III with an ordinary lens, PowerZoomDrive 0x9464 answered Access_Denied with Hi-Res Zoom off and on, 2026-12-02).
5. Canon, Flash (`flashMode`): EOS R bodies have no built-in flash; EDSDK 13.21.10 sets flash firing (Fire/Off) only on an attached, switched-on Speedlite (kEdsPropID_Flash_Firing, section 6.32), which the benches lack.
6. Canon, getLiveViewFrame({ overlay: true }) (camera on-screen display): Canon sends its on-screen display over HDMI only (EDSDK kEdsPropID_HDMI_OSD_State, 0xD2BE), not with USB live view.
7. Nikon, getLiveViewFrame({ overlay: true }) (camera on-screen display): Nikon live view (GetLiveViewImageEx) carries a picture and status header, no on-screen display.
8. Canon, Picture profile (`pictureProfile`): Canon Log is a camera menu setting; EDSDK 13.21.10 has no property for it and 0xD176 (libgphoto2 CanonLogGamma) reads 0 with no choices on an R6 III and R8 II in both modes. Picture styles are pictureStyle.
9. Nikon, Eye selection (`eyeSelection`): no Z-series USB reference (Z 5 to Z9, ZR) has a left/right eye setting; Z 6-era bodies have face/eye detection on or off only.
10. Canon, Live-view quality (`liveViewQuality`): EDSDK 13.21.10's property table has no live-view size or quality (kEdsPropID_LiveViewDispSize, 0xD244, is magnification), nor does libgphoto2 for EOS.
