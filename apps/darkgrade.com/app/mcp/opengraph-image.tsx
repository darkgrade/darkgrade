import { CARD_CONTENT_TYPE, CARD_SIZE_PIXELS, drawPageCard } from '@/app/components/page-card'

export const alt = 'Darkgrade MCP: a camera MCP server for Claude and Cursor'
export const size = CARD_SIZE_PIXELS
export const contentType = CARD_CONTENT_TYPE

export default function OpenGraphImage() {
    return drawPageCard({
        main: 'Darkgrade MCP',
        sub: 'A camera MCP server for Claude and Cursor, for Sony, Canon and Nikon',
        path: '/mcp',
    })
}
