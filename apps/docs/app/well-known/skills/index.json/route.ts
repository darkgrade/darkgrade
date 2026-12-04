import { skillDescription, SLUG } from '@/lib/tools'

export const dynamic = 'force-static'

export function GET() {
    return Response.json({ skills: [{ name: SLUG, description: skillDescription(), files: ['SKILL.md'] }] })
}
