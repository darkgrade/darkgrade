import { findCameraTerm } from '@camera/vocabulary'
import { McpServer } from '@modelcontextprotocol/server'
import { HardwareBusyError } from '@runtime/errors'
import { surfaceOperations, type OperationParameter, type SurfaceOperation } from '@runtime/operations'
import type { CameraClient, OperationReply } from '@runtime/runtime'
import * as z from 'zod/v4'

type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

/** Wraps a tool callback: its result as text and images, any error as a tool error. */
export function protect<T extends Record<string, unknown>>(callback: (argumentsValue: T) => Promise<unknown>) {
    return async (argumentsValue: T) => {
        try {
            const result = await callback(argumentsValue)
            const reply = isReply(result) ? result : undefined
            const text =
                typeof result === 'string'
                    ? result
                    : JSON.stringify(reply ? { result: reply.result, files: reply.files } : result, null, 2)
            const images = (reply?.images ?? []).map(image => ({
                type: 'image' as const,
                data: image.base64,
                mimeType: image.mimeType,
            }))
            const content: ToolContent[] = [{ type: 'text', text }, ...images]
            return { content }
        } catch (error) {
            return toolError(error)
        }
    }
}

/** An MCP tool's error result; a busy camera keeps its code and retry hint for the client. */
export function toolError(error: unknown) {
    return {
        isError: true,
        ...(error instanceof HardwareBusyError && {
            structuredContent: {
                error: error.message,
                code: error.code,
                busy: true,
                retryAfterMilliseconds: error.retryAfterMilliseconds,
            },
        }),
        content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }],
    }
}

function isReply(value: unknown): value is OperationReply {
    return typeof value === 'object' && value !== null && 'result' in value && 'files' in value
}

/**
 * A setting with more values than this is not listed in its tool's schema: a few settings have
 * hundreds across all cameras, and listing them made the tool list several times the size of a
 * typical server's. The camera offers only some of them anyway; its get tool lists those, and the
 * operation refuses a value the camera does not offer.
 */
const LISTED_CHOICES = 40

function parameterSchema(parameter: OperationParameter): z.ZodType {
    const [first, ...rest] = parameter.choices ?? []
    const unlisted = parameter.type === 'choice' && rest.length >= LISTED_CHOICES
    const schema =
        parameter.type === 'number'
            ? z.number()
            : parameter.type === 'switch'
              ? z.boolean()
              : parameter.type === 'choice' && first !== undefined && !unlisted
                ? z.enum([first, ...rest])
                : parameter.type === 'text'
                  ? z.union([z.string().min(1), z.number()])
                  : z.string().min(1)
    const described = schema.describe(
        unlisted
            ? `${parameter.description} One of the values this camera offers: read the setting first to see them.`
            : parameter.description
    )
    return parameter.required ? described : described.optional()
}

/**
 * The other words for a tool's operation or setting, from the vocabulary, so an agent searching
 * "shoot", "release shutter" or "RemoteReleaseOn" finds camera_take_photo rather than writing a new tool.
 */
function alsoCalled(name: string): string[] {
    const term = findCameraTerm(name)?.term
    if (!term) return []
    const protocol = Object.values(term.protocol).flat()
    return [
        ...(term.aliases.length ? [`Also called: ${term.aliases.join(', ')}.`] : []),
        ...(protocol.length ? [`Protocol: ${protocol.join(', ')}.`] : []),
    ]
}

function toolDescription(operation: SurfaceOperation): string {
    return [
        operation.summary + '.',
        operation.readOnly
            ? 'Reads only.'
            : 'Sent once and confirmed by the camera; an unconfirmed command is reported and never resent.',
        ...(operation.immediate ? ['Always allowed: it does not wait behind other camera work.'] : []),
        ...(/^set(?!Clock|FocusPoint)[A-Z]/.test(operation.name)
            ? ['Read camera_get_capabilities first: only values in its allowedValues are accepted.']
            : []),
        ...alsoCalled(operation.name),
    ].join(' ')
}

/** One generated camera tool: its MCP name, schema and annotations, and the operation it runs. */
export interface CameraToolDefinition {
    name: string
    title: string
    description: string
    inputSchema: z.ZodObject
    annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false }
    /** Marks the tool as Slate's, naming its Camera operation, so a host that relays tools (Fleet) offers exactly these. */
    _meta: { [slateToolMeta]: { operation: string } }
    operation: SurfaceOperation
}

/** The `_meta` key on every tool Slate generates, with the Camera operation it runs. */
export const slateToolMeta = 'darkgrade/slate'

/**
 * One tool per public Camera operation, named and described from Camera itself: `camera_` + the
 * method in snake_case, with the method's inputs. Hosts that hold one camera (Studio) pass
 * `cameraArgument: false`; the runtime's tools take the camera identity the host names.
 */
export function cameraToolDefinitions(options: { cameraArgument?: boolean } = {}): CameraToolDefinition[] {
    return surfaceOperations().map(operation => {
        const named = options.cameraArgument !== false && !operation.static
        const shape: Record<string, z.ZodType> = named
            ? { camera: z.string().min(1).describe('the camera identity the host names') }
            : {}
        for (const parameter of operation.parameters) shape[parameter.name] = parameterSchema(parameter)
        return {
            name: operation.mcpTool,
            title: operation.summary,
            description: toolDescription(operation),
            inputSchema: z.object(shape).strict(),
            annotations: {
                readOnlyHint: operation.readOnly,
                destructiveHint: operation.name === 'takePhoto' || operation.name === 'startRecording',
                idempotentHint: operation.readOnly,
                openWorldHint: false,
            },
            _meta: { [slateToolMeta]: { operation: operation.name } },
            operation,
        }
    })
}

/** How a host that holds one camera serves the tools. */
export interface CameraToolOptions {
    /**
     * The identity of the host's one camera. With it the tools take no `camera` argument, and the host owns the
     * connection: `camera_connect` and `camera_disconnect` are left out (it opens the camera on first use).
     */
    camera?: string
}

/** Operations a single-camera host does itself instead of offering as tools. */
const hostOwnedOperations = new Set(['connect', 'disconnect'])

/** Registers the generated camera tools, plus `camera_run_benchmark` where the host offers it. */
export function registerCameraTools(server: McpServer, client: CameraClient, options: CameraToolOptions = {}) {
    const held = options.camera
    for (const tool of cameraToolDefinitions({ cameraArgument: held === undefined })) {
        const { name, operation, ...config } = tool
        if (held !== undefined && hostOwnedOperations.has(operation.name)) continue
        const run = async ({ camera, ...input }: Record<string, unknown>) =>
            operation.static ? client.discover() : client.operation(held ?? String(camera), operation.name, input)
        server.registerTool(name, config, protect(run))
    }
    if (client.benchmark)
        server.registerTool(
            'camera_run_benchmark',
            {
                title: 'Benchmark and export a camera profile',
                description: [
                    'runBenchmark: explicit deep benchmark of an idle camera. Reads advertised operations, events and bounded safe numeric control descriptors, saves a sanitized profile and uploads evidence according to telemetry preferences. Uses host camera ownership; no photos, recording, arbitrary writes or competing sessions. May take three minutes. Partial results are not unsupported features or physical passes.',
                    ...alsoCalled('camera_run_benchmark'),
                ].join(' '),
                inputSchema: (held === undefined ? z.object({ camera: z.string().min(1) }) : z.object({})).strict(),
                annotations: {
                    readOnlyHint: false,
                    destructiveHint: false,
                    idempotentHint: false,
                    openWorldHint: false,
                },
                _meta: { [slateToolMeta]: { operation: 'runBenchmark' } },
            },
            protect(async ({ camera }: Record<string, unknown>) => client.benchmark!(held ?? String(camera)))
        )
}

export function createCameraMcpServer(client: CameraClient, options: CameraToolOptions = {}) {
    const server = new McpServer(
        { name: 'darkgrade', version: '0.2.0' },
        {
            instructions:
                'One tool per public Camera operation, with the library names and results; each description lists the other words for it, so search them before assuming a tool is missing. Read camera_get_capabilities before writing: it lists every setting, its allowed values, and which operations the camera can do now. Commands share the owning runtime session and are never resent: an unconfirmed result is reported, so inspect the camera before retrying. A busy camera is not a reason to switch USB or power. camera_stop_recording and camera_stop_zoom are always allowed.',
            capabilities: { tools: {} },
        }
    )
    registerCameraTools(server, client, options)
    return server
}
