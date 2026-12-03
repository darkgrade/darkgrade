import { config, ORIGIN } from '@/lib/config'
import { skillDescription, SLUG } from '@/lib/tools'

export const dynamic = 'force-static'

export function GET() {
    const url = `${ORIGIN}/`
    return Response.json({
        name: config.name,
        url,
        version: '1.0.0',
        protocolVersion: '0.3',
        preferredTransport: 'HTTP+JSON',
        supportedInterfaces: [{ url, protocolBinding: 'HTTP+JSON', protocolVersion: '0.3' }],
        provider: { url, organization: config.name },
        documentationUrl: url,
        capabilities: { streaming: false, pushNotifications: false },
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
        skills: [
            {
                id: SLUG,
                name: config.name,
                description: skillDescription(),
                tags: [],
                url: `${ORIGIN}/.well-known/agent-skills/${SLUG}/skill.md`,
            },
        ],
    })
}
