/**
 * The names the page and the scene share. They are kept apart from the scene so that the page can read them without
 * loading it: the scene brings three.js with it, half a megabyte that the page asks for only once it is on screen.
 */

/** The page's sections, in order: the scene holds one shot for each and moves between them as they pass. */
export const CHAPTERS = [
    'hero',
    'fun',
    'menus',
    'delete',
    'link',
    'studio',
    'cut',
    'principles',
    'lens',
    'ring',
] as const
export type Chapter = (typeof CHAPTERS)[number]

export const CALLOUTS = ['aperture', 'focus', 'shutter', 'iso'] as const
export type Callout = (typeof CALLOUTS)[number]
