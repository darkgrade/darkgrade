/** Where the reader's choice of theme is kept. */
export const THEME_KEY = 'docs-theme'

/**
 * Runs before paint, so a dark reader never sees a white flash. It lives outside the theme switch's file on purpose:
 * a value a server component takes from a 'use client' file reaches the browser as a reference to that file's code,
 * and the <script> in <head> then waits for it. On a slow connection React retried the page in a loop until the code
 * arrived, lost its place on leaving <head>, and redrew the whole page with error 418.
 */
export const THEME_SCRIPT = `(function(){try{var c=localStorage.getItem('${THEME_KEY}')||'system';var d=c==='dark'||(c==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}catch(e){}})()`
