# Vendor parity

✓ Slate implements it for that vendor · ✗ it doesn't · "none on the camera": that vendor's cameras do not have it (see the notes) · ? not measured. In brackets: the best outcome a real-camera run saw (each run is one body in one mode). Measured by camera:api-check: nikon NIKON DSC Z5_2 (2026-12-03 01:16 UTC), sony ILME-FX2 (2026-12-03 16:56 UTC), nikon NIKON DSC Z6_3 (2026-12-03 16:56 UTC), canon Canon Digital Camera (2026-12-03 16:56 UTC). Results depend on the body's mode and lens.

Operations: Sony 19/19, Canon 17/19, Nikon 17/19. Settings: Sony 33/33, Canon 31/33, Nikon 31/33.

## Needed for Canon and Nikon parity with Sony in Studio (0)

Sony has these, Studio uses them, and Canon or Nikon does not.

| Feature | Sony | Canon | Nikon |
| --- | --- | --- | --- |

## Other gaps against Sony (3)

| Feature | Sony | Canon | Nikon |
| --- | --- | --- | --- |
| zoomTo | ✓ (unsupported) | ✗ | ✗ |
| Continuous AF (`continuousAutofocus`) | ✓ (read-only now) | ✓ (works) | ✗ |
| Flash (`flashMode`) | ✓ (read-only now) | ✗ needs hardware [1] | ✓ (works) |

## Missing on Sony too (0)

None.

## Everything

| Kind | Feature | Sony | Canon | Nikon | Studio uses |
| --- | --- | --- | --- | --- | --- |
| operation | autofocus | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | setFocusPoint | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| operation | resetFocusPoint | ✓ (works) | ✓ (works) | ✓ (works) |  |
| operation | nudgeFocus | ✓ (works) | ✓ (works) | ✓ (works) |  |
| operation | zoomTo | ✓ (unsupported) | ✗ | ✗ |  |
| operation | startZoom | ✓ (works) | ✓ (unsupported) | ✓ (unsupported) | yes |
| operation | stopZoom | ✓ (works) | ✓ (unsupported) | ✓ (unsupported) | yes |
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
| operation | getLiveViewFrame({ overlay: true }) (camera on-screen display) | ✓ (works) | none on the camera [2] | none on the camera [3] | yes |
| setting | Shutter speed (`shutterSpeed`) | ✓ (read-only now) | ✓ (works) | ✓ (works) | yes |
| setting | Aperture (`aperture`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | ISO (`iso`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Exposure mode (`exposureMode`) | ✓ (read-only now) | ✓ (read-only now) | ✓ (read-only now) | yes |
| setting | Exposure compensation (`exposureCompensation`) | ✓ (read-only now) | ✓ (works) | ✓ (works) | yes |
| setting | Metering (`meteringMode`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Photo / video (`photoVideoMode`) | ✓ (read-only now) | ✓ (works) | ✓ (read-only now) | yes |
| setting | Drive mode (`driveMode`) | ✓ (read-only now) | ✓ (works) | ✓ (works) |  |
| setting | White balance (`whiteBalance`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Colour temperature (`colorTemperature`) | ✓ (read-only now) | ✓ (works) | ✓ (works) | yes |
| setting | Look (`pictureStyle`) | ✓ (works) | ✓ (works) | ✓ (works) |  |
| setting | Picture profile (`pictureProfile`) | ✓ (works) | not over USB [4] | ✓ (works) |  |
| setting | Focus mode (`focusMode`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Focus area (`focusArea`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Subject detection (`subjectDetection`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Continuous AF (`continuousAutofocus`) | ✓ (read-only now) | ✓ (works) | ✗ |  |
| setting | Image stabilisation (`imageStabilization`) | ✓ (works) | ✓ (not in this mode) | ✓ (works) |  |
| setting | Audio level (`audioLevel`) | ✓ (works) | ✓ (read-only now) | ✓ (read-only now) |  |
| setting | Shutter type (`shutterType`) | ✓ (read-only now) | ✓ (works) | ✓ (not in this mode) |  |
| setting | Detection subject (`detectionSubject`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Eye selection (`eyeSelection`) | ✓ (works) | ✓ (works) | none on the camera [5] | yes |
| setting | Photo format (`photoFormat`) | ✓ (read-only now) | ✓ (works) | ✓ (works) | yes |
| setting | Photo size (`photoSize`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Aspect ratio (`aspectRatio`) | ✓ (read-only now) | ✓ (works) | ✓ (works) | yes |
| setting | JPEG quality (`jpegQuality`) | ✓ (read-only now) | ✓ (works) | ✓ (works) | yes |
| setting | RAW compression (`rawCompression`) | ✓ (read-only now) | ✓ (not in this mode) | ✓ (works) |  |
| setting | Flash (`flashMode`) | ✓ (read-only now) | ✗ needs hardware [1] | ✓ (works) |  |
| setting | Video format (`videoFormat`) | ✓ (works) | ✓ (read-only now) | ✓ (works) | yes |
| setting | Video quality (`videoQuality`) | ✓ (works) | ✓ (read-only now) | ✓ (works) | yes |
| setting | Frame rate (`frameRate`) | ✓ (works) | ✓ (read-only now) | ✓ (works) | yes |
| setting | Audio recording (`audioRecording`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Digital zoom (`digitalZoom`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Live-view quality (`liveViewQuality`) | ✓ (works) | ✓ (not in this mode) | ✓ (works) | yes |

## Notes

1. Canon, Flash (`flashMode`): EOS R bodies have no built-in flash; EDSDK 13.21.10 sets flash firing (Fire/Off) only on an attached, switched-on Speedlite (kEdsPropID_Flash_Firing, section 6.32), which the benches lack.
2. Canon, getLiveViewFrame({ overlay: true }) (camera on-screen display): Canon sends its on-screen display over HDMI only (EDSDK kEdsPropID_HDMI_OSD_State, 0xD2BE), not with USB live view.
3. Nikon, getLiveViewFrame({ overlay: true }) (camera on-screen display): Nikon live view (GetLiveViewImageEx) carries a picture and status header, no on-screen display.
4. Canon, Picture profile (`pictureProfile`): Canon Log is a camera menu setting; EDSDK 13.21.10 has no property for it and 0xD176 (libgphoto2 CanonLogGamma) reads 0 with no choices on an R6 III and R8 II in both modes. Picture styles are pictureStyle.
5. Nikon, Eye selection (`eyeSelection`): no Z-series USB reference (Z 5 to Z9, ZR) has a left/right eye setting; Z 6-era bodies have face/eye detection on or off only.
