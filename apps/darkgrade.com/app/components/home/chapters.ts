/**
 * The names the page and the scene share. They are kept apart from the scene so that the page can read them without
 * loading it: the scene's code is asked for on its own, alongside the page's.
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
