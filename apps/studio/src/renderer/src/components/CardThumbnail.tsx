import { createThumbnailLoader, type Thumbnail } from '@renderer/lib/thumbnail-loader'
import type { FileEntry } from '@shared/ipc'
import { Film, Image } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

/** Every card thumbnail the window shows, read two at a time and kept for the session. */
export const cardThumbnails = createThumbnailLoader<FileEntry>({
    read: async entry => {
        const result = await window.studio.thumbnail(entry)
        if (!result.ok) throw new Error(result.error)
        return result.data
    },
    createUrl: jpeg => URL.createObjectURL(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' })),
    revokeUrl: url => URL.revokeObjectURL(url),
})

/**
 * The camera's own small JPEG of a card file, on any camera that serves one, read once the row scrolls into
 * view. Until then, and for a file the camera has no thumbnail of, a neutral tile with the file's kind.
 */
export function CardThumbnail({ entry, video }: { entry: FileEntry; video: boolean }): React.JSX.Element {
    const offered = entry.previews.includes('thumbnail')
    const [thumbnail, setThumbnail] = useState<Thumbnail>(() => (offered ? cardThumbnails.peek(entry.id) : null))
    const frameRef = useRef<HTMLSpanElement>(null)

    useEffect(() => {
        const frame = frameRef.current
        if (!offered || thumbnail !== undefined || !frame) return
        let withdraw = (): void => {}
        const observer = new IntersectionObserver(observed => {
            if (!observed.some(item => item.isIntersecting)) return
            observer.disconnect()
            withdraw = cardThumbnails.request(entry, setThumbnail)
        })
        observer.observe(frame)
        return () => {
            observer.disconnect()
            withdraw()
        }
    }, [offered, thumbnail, entry])

    const Icon = video ? Film : Image
    return (
        <span
            ref={frameRef}
            className="flex h-9 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[4px] bg-foreground/6"
        >
            {thumbnail ? (
                <img src={thumbnail} alt="" className="size-full object-cover" draggable={false} />
            ) : (
                <Icon className="size-4 text-muted-foreground" aria-hidden />
            )}
        </span>
    )
}
