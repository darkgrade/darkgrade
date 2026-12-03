import { BASE_PATH } from '@/lib/config'
import { skillDescription, skillMarkdown, SLUG } from '@/lib/tools'
import { createHash } from 'node:crypto'

export const dynamic = 'force-static'

export function GET() {
    const digest = createHash('sha256').update(skillMarkdown()).digest('hex')
    return Response.json({
        $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
        skills: [
            {
                name: SLUG,
                type: 'skill-md',
                description: skillDescription(),
                url: `${BASE_PATH}/.well-known/agent-skills/${SLUG}/skill.md`,
                digest: `sha256:${digest}`,
            },
        ],
    })
}
