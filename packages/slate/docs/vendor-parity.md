# Vendor parity

✓ Slate implements it for that vendor · ✗ it doesn't · ? not measured. In brackets: the best outcome a real-camera run saw (each run is one body in one mode). Measured by camera:api-check: canon Canon Digital Camera (2026-12-02 22:06 UTC), canon Canon Digital Camera (2026-12-02 21:51 UTC), canon Canon Digital Camera (2026-12-02 22:06 UTC), canon Canon Digital Camera (2026-12-02 21:51 UTC), nikon NIKON DSC Z5_2 (2026-12-02 22:12 UTC), nikon NIKON DSC Z6_3 (2026-12-02 22:13 UTC), sony ILCE-6700 (2026-12-02 22:12 UTC), sony ILME-FX2 (2026-12-02 22:12 UTC). Results depend on the body's mode and lens.

Operations: Sony 18/19, Canon 14/19, Nikon 15/19. Settings: Sony 27/30, Canon 24/30, Nikon 26/30.

## Needed for Canon and Nikon parity with Sony in Studio (6)

Sony has these, Studio uses them, and Canon or Nikon does not.

| Feature | Sony | Canon | Nikon |
| --- | --- | --- | --- |
| startZoom | ✓ (works) | ✗ | ✗ |
| stopZoom | ✓ (works) | ✗ | ✗ |
| getLiveViewFrame({ overlay: true }) (camera on-screen display) | ✓ (works) | ✗ | ✗ |
| Eye selection (`eyeSelection`) | ✓ (works) | ✗ | ✗ |
| Digital zoom (`digitalZoom`) | ✓ (works) | ✗ | ✓ (works) |
| Live-view quality (`liveViewQuality`) | ✓ (works) | ✗ | ✓ (works) |

## Other gaps against Sony (3)

| Feature | Sony | Canon | Nikon |
| --- | --- | --- | --- |
| zoomTo | ✓ (works) | ✗ | ✗ |
| Picture profile (`pictureProfile`) | ✓ (works) | ✗ | ✗ |
| Flash (`flashMode`) | ✓ (works) | ✗ | ✓ (works) |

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
| operation | startZoom | ✓ (works) | ✗ | ✗ | yes |
| operation | stopZoom | ✓ (works) | ✗ | ✗ | yes |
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
| operation | getLiveViewFrame({ overlay: true }) (camera on-screen display) | ✓ (works) | ✗ | ✗ | yes |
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
| setting | Picture profile (`pictureProfile`) | ✓ (works) | ✗ | ✗ |  |
| setting | Focus mode (`focusMode`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Focus area (`focusArea`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Subject detection (`subjectDetection`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Continuous AF (`continuousAutofocus`) | ✗ | ✓ (works) | ✗ |  |
| setting | Detection subject (`detectionSubject`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Eye selection (`eyeSelection`) | ✓ (works) | ✗ | ✗ | yes |
| setting | Photo format (`photoFormat`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Photo size (`photoSize`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Aspect ratio (`aspectRatio`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | JPEG quality (`jpegQuality`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | RAW compression (`rawCompression`) | ✗ | ✗ | ✓ (works) |  |
| setting | Flash (`flashMode`) | ✓ (works) | ✗ | ✓ (works) |  |
| setting | Video format (`videoFormat`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Video quality (`videoQuality`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Frame rate (`frameRate`) | ✓ (works) | ✓ (works) | ✓ (works) | yes |
| setting | Audio recording (`audioRecording`) | ✗ | ✓ (works) | ✗ | yes |
| setting | Digital zoom (`digitalZoom`) | ✓ (works) | ✗ | ✓ (works) | yes |
| setting | Live-view quality (`liveViewQuality`) | ✓ (works) | ✗ | ✓ (works) | yes |
