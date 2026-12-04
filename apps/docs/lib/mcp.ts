import { ORIGIN } from './config'
import { QUERY_DESCRIPTION, SEARCH_DESCRIPTION, SLUG } from './tools'

/** The docs' MCP server names itself apart from the camera's MCP server, which is the product called Darkgrade MCP. */
export const SERVER_NAME = 'Darkgrade Docs'

/** The skill as a resource, at the address it is also served from. */
export const SKILL_URI = `${ORIGIN}/skill.md`
/** The address Mintlify's server gave it: still read, for a client that kept it. */
export const OLD_SKILL_URI = `mintlify://skills/${SLUG}`

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

export const TOOLS = [
    {
        name: `search_${SLUG}`,
        title: 'Search documentation',
        description: SEARCH_DESCRIPTION,
        inputSchema: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Search query' } },
            required: ['query'],
            additionalProperties: false,
        },
        annotations: { title: 'Search documentation', ...readOnly },
    },
    {
        name: `query_docs_filesystem_${SLUG}`,
        title: 'Query documentation filesystem',
        description: QUERY_DESCRIPTION,
        inputSchema: {
            type: 'object',
            properties: {
                command: {
                    type: 'string',
                    description:
                        'A shell command to run against the virtualized documentation filesystem (e.g., `rg -il "keyword" /`, `tree / -L 2`, `head -80 /path/file.mdx`).',
                },
            },
            required: ['command'],
            additionalProperties: false,
        },
        annotations: { title: 'Query documentation filesystem', ...readOnly },
    },
    {
        name: 'submit_feedback',
        title: 'Submit documentation feedback',
        description:
            'Report a problem with the documentation: a page that is incorrect, outdated, confusing, or incomplete.',
        inputSchema: {
            type: 'object',
            properties: {
                path: {
                    type: 'string',
                    minLength: 1,
                    description:
                        'The URL path of the documentation page the feedback is about (the page you were reading, without the `.mdx` extension).',
                },
                feedback: {
                    type: 'string',
                    minLength: 1,
                    description:
                        'A clear description of the documentation issue or suggestion — what is incorrect, outdated, missing, or confusing.',
                },
            },
            required: ['path', 'feedback'],
            additionalProperties: false,
        },
        annotations: {
            title: 'Submit documentation feedback',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
    },
]
