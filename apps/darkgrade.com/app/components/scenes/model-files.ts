/**
 * The bytes of a model file, fetched once. This file knows nothing of the scene, so a page can ask for a model's
 * bytes before the code that reads them has arrived, and the two downloads run side by side, not one after the other.
 */

const MODEL_FOLDER = '/models'

const fetching = new Map<string, Promise<ArrayBuffer>>()

export function fetchModelFile(name: string): Promise<ArrayBuffer> {
    let file = fetching.get(name)
    if (!file) {
        file = fetch(`${MODEL_FOLDER}/${name}.bin`).then(response => {
            if (!response.ok) throw new Error(`${name}.bin: ${response.status}`)
            return response.arrayBuffer()
        })
        // a failed fetch is not kept: the next to ask tries again, as before
        file.catch(() => fetching.delete(name))
        fetching.set(name, file)
    }
    return file
}

/** Lets a file's bytes go once they have been read into a model, which is kept instead. */
export function forgetModelFile(name: string) {
    fetching.delete(name)
}
