import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@kevinschaich/components'
import { SETTING_BUTTON_CLASS, SettingRow, SettingsGroup } from '@renderer/components/SettingsRows'
import { Keycaps, ShortcutKeys, useShortcutStatus } from '@renderer/components/ShortcutKeys'
import {
    acceleratorFromKeyPress,
    heldModifierSymbols,
    SHORTCUT_ACTIONS,
    shortcutProblem,
    type ShortcutAction,
    type ShortcutActionId,
    type ShortcutPreferences,
} from '@shared/shortcuts'
import { X } from 'lucide-react'
import { useEffect, useState } from 'react'

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift'])

/**
 * A shortcut's field: it shows the combination, and a click makes it listen for a new one. Escape (or clicking
 * away) leaves the shortcut as it was, Delete clears it, and a combination that can't be used says why and keeps
 * listening.
 */
function ShortcutRecorder(props: {
    action: ShortcutAction
    accelerator: string | null
    listening: boolean
    onListen: (listening: boolean) => void
    onRecord: (accelerator: string | null) => void
    onProblem: (problem: string | null) => void
    problemOf: (accelerator: string) => string | null
}): React.JSX.Element {
    const { action, accelerator, listening } = props
    const [held, setHeld] = useState<string[]>([])
    useEffect(() => {
        if (!listening) setHeld([])
    }, [listening])

    const onKeyDown = (event: React.KeyboardEvent): void => {
        if (!listening) return
        const unmodified = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
        // Tab still leaves the field, so the keyboard is never trapped in it.
        if (event.key === 'Tab' && unmodified) return
        event.preventDefault()
        event.stopPropagation()
        if (MODIFIER_KEYS.has(event.key)) return setHeld(heldModifierSymbols(event))
        if (event.key === 'Escape' && unmodified) return props.onListen(false)
        if ((event.key === 'Backspace' || event.key === 'Delete') && unmodified) return props.onRecord(null)
        const pressed = acceleratorFromKeyPress(event)
        if (!pressed) return props.onProblem('Studio can’t use that key in a shortcut.')
        const problem = props.problemOf(pressed)
        if (problem) return props.onProblem(problem)
        props.onRecord(pressed)
    }

    return (
        <Button
            size="sm"
            variant="secondary"
            className={`${SETTING_BUTTON_CLASS} min-w-32 justify-center ${listening ? 'bg-gold-dim text-gold hover:bg-gold-dim' : ''}`}
            aria-label={accelerator ? `${action.label} shortcut: change it` : `${action.label} shortcut: record one`}
            aria-pressed={listening}
            onClick={() => props.onListen(!listening)}
            onKeyDown={onKeyDown}
            onKeyUp={event => listening && setHeld(heldModifierSymbols(event))}
            onBlur={() => listening && props.onListen(false)}
        >
            {listening ? (
                held.length > 0 ? (
                    <Keycaps symbols={held} />
                ) : (
                    'Type shortcut…'
                )
            ) : accelerator ? (
                <ShortcutKeys accelerator={accelerator} />
            ) : (
                'Record shortcut'
            )}
        </Button>
    )
}

/**
 * Settings › Shortcuts: a system-wide key combination for Voice and for each of the toolbar's camera buttons, which
 * works while another app is in front. One row per action, with what went wrong beneath it.
 */
export function ShortcutsSettings({ shortcuts }: { shortcuts: ShortcutPreferences }): React.JSX.Element {
    const api = window.studio
    const status = useShortcutStatus()
    const [listeningFor, setListeningFor] = useState<ShortcutActionId | null>(null)
    /** Why the combination just typed was not taken; shown under its row until the next try. */
    const [typedProblem, setTypedProblem] = useState<string | null>(null)

    // A claimed combination never reaches this window, so Studio gives them all back while one is being typed.
    useEffect(() => {
        if (!listeningFor) return
        void api.suspendShortcuts(true)
        return () => void api.suspendShortcuts(false)
    }, [api, listeningFor])

    const listen = (id: ShortcutActionId, listening: boolean): void => {
        setTypedProblem(null)
        setListeningFor(listening ? id : null)
    }
    const record = (id: ShortcutActionId, accelerator: string | null): void => {
        listen(id, false)
        void api.setPreferences({ shortcuts: { ...shortcuts, [id]: accelerator } })
    }

    return (
        <SettingsGroup
            title="Shortcuts"
            footer="These work in every app while Studio is open, so you can start Voice without bringing Studio forward. In Studio’s own window, Return also takes a photo and F focuses, and the Camera menu lists the rest."
        >
            {SHORTCUT_ACTIONS.map(action => {
                const accelerator = shortcuts[action.id]
                const listening = listeningFor === action.id
                const problem = listening ? typedProblem : (status?.[action.id].problem ?? null)
                return (
                    <SettingRow
                        key={action.id}
                        title={action.label}
                        description={action.description}
                        control={
                            <>
                                <ShortcutRecorder
                                    action={action}
                                    accelerator={accelerator}
                                    listening={listening}
                                    onListen={next => listen(action.id, next)}
                                    onRecord={next => record(action.id, next)}
                                    onProblem={setTypedProblem}
                                    problemOf={typed => shortcutProblem(action.id, typed, shortcuts)}
                                />
                                <Tooltip>
                                    <TooltipTrigger
                                        render={
                                            <Button
                                                size="icon-xs"
                                                variant="ghost"
                                                aria-label={`Clear the ${action.label} shortcut`}
                                                // Kept in the row while empty, so the fields stay in one column.
                                                className={accelerator ? '' : 'invisible'}
                                                onClick={() => record(action.id, null)}
                                            />
                                        }
                                    >
                                        <X />
                                    </TooltipTrigger>
                                    <TooltipContent>Clear</TooltipContent>
                                </Tooltip>
                            </>
                        }
                    >
                        {/* A problem gets its own line under the description, as the MCP server's does. */}
                        {problem && (
                            <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
                                <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden />
                                {problem}
                            </p>
                        )}
                    </SettingRow>
                )
            })}
        </SettingsGroup>
    )
}
