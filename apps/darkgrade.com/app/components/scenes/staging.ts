import { type Vector3, type Viewer, degreesToRadians } from '@/app/components/scenes/space'

/** Puts the viewer `distance` from `target`, `azimuthDegrees` round from +z and `elevationDegrees` up, looking at it. */
export function placeViewer(
    viewer: Viewer,
    target: Vector3,
    distance: number,
    azimuthDegrees: number,
    elevationDegrees: number
) {
    const azimuth = degreesToRadians(azimuthDegrees)
    const elevation = degreesToRadians(elevationDegrees)
    viewer.position.set(
        target.x + distance * Math.sin(azimuth) * Math.cos(elevation),
        target.y + distance * Math.sin(elevation),
        target.z + distance * Math.cos(azimuth) * Math.cos(elevation)
    )
    viewer.lookAt(target)
}
