import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The values of a setting that has no typed setter (one written with `setControl` only), read from the vendor
 * properties behind it: the names of each property's enum, or for a scalar property the labels its driver gives
 * the readings. Both generators use it, so the Functionality pages and the settings reference list the same values.
 */

const source = join(dirname(fileURLToPath(import.meta.url)), '../../../packages/slate/src')
// Slate's own modules are loaded by path at run time, so the docs app's type check never follows them.
const load = (path: string): Promise<any> => import(join(source, path))
const { cameraVocabulary } = await load('camera/vocabulary.ts')
const { namedControlValues } = await load('vendors/control-properties.ts')
const registries = await load('vendors/registry.ts')
const { nikonControlLabel } = await load('vendors/nikon/control-values.ts')

interface Property {
    codec: unknown
}
interface Registry {
    properties: Record<string, Property | undefined>
}
interface EnumCodec {
    getAllValues(): { name: string }[]
}
const brands: Record<string, { name: string; registry: () => Registry }> = {
    sony: { name: 'Sony', registry: () => registries.createSonyRegistry(true) },
    canon: { name: 'Canon', registry: () => registries.createCanonRegistry(true) },
    nikon: { name: 'Nikon', registry: () => registries.createNikonRegistry(true) },
}
const isEnum = (codec: unknown): codec is EnumCodec =>
    typeof codec === 'object' && codec !== null && typeof (codec as Partial<EnumCodec>).getAllValues === 'function'

export interface UntypedSettingValues {
    /** The brands with a property behind the setting, as their names. */
    brands: string[]
    /** Every named value, in the order the properties list them. */
    named: string[]
    /** Values written with a number in them, such as `<number> px wide`. */
    patterns: string[]
    accepts(value: string): boolean
}

export function untypedSettingValues(id: string): UntypedSettingValues {
    const term = (cameraVocabulary() as { name: string; protocol: Record<string, readonly string[]> }[]).find(t => t.name === id)
    if (!term) throw new Error(`The vocabulary has no setting ${id}`)
    // A name table would rename the properties' own words; none of these settings has one.
    if ((namedControlValues(id) as ReadonlySet<string>).size) throw new Error(`${id} has a value name table: read its values from it`)
    const named: string[] = []
    const patterns: string[] = []
    const found: string[] = []
    for (const [brand, names] of Object.entries(term.protocol)) {
        const known = brands[brand]
        if (!known) throw new Error(`${id}: no registry for the brand ${brand}`)
        if (names.length) found.push(known.name)
        const registry = known.registry()
        for (const name of names) {
            const property = registry.properties[name]
            if (!property) throw new Error(`${id}: ${known.name} has no property ${name}`)
            const codec = typeof property.codec === 'function' ? property.codec(registry) : property.codec
            if (isEnum(codec)) {
                named.push(...codec.getAllValues().map(value => value.name))
                continue
            }
            // A scalar: the driver's own labels, 0 by name and any other reading by its number.
            const [zero, other] = [0, 7].map(reading => String(nikonControlLabel(name, reading)))
            if (brand !== 'nikon' || zero === '0' || !other!.includes('7')) throw new Error(`${id}: ${name} has no named values`)
            named.push(zero!)
            patterns.push(other!.replace('7', '<number>'))
        }
    }
    const unique = (list: string[]) => [...new Set(list)]
    const matchers = patterns.map(pattern => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('<number>', '\\d+')}$`))
    return {
        brands: found,
        named: unique(named),
        patterns: unique(patterns),
        accepts: value => named.includes(value) || matchers.some(matcher => matcher.test(value)),
    }
}
