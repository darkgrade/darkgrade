import { spawn } from 'node:child_process'

/*
 * `darkgrade mcp --bench`: hands the session to Darkgrade's own bench server, which serves these camera tools for
 * every attached camera together with its tools for the hardware around them. The bench is not part of this
 * package: it is the separate `darkgrade-bench` command, and this only starts it when it is on the PATH.
 */

export const BENCH_COMMAND = 'darkgrade-bench'

/** Runs `darkgrade-bench mcp` on this process's standard input and output, and returns its exit code. */
export function runBenchMcp(): Promise<number> {
    return new Promise(resolve => {
        const child = spawn(BENCH_COMMAND, ['mcp'], { stdio: 'inherit' })
        const stop = () => void child.kill('SIGTERM')
        process.once('SIGTERM', stop)
        child.once('error', (error: NodeJS.ErrnoException) => {
            const reason = error.code === 'ENOENT' ? 'it is not on your PATH' : error.message
            process.stderr.write(`darkgrade mcp: --bench needs the ${BENCH_COMMAND} command, and ${reason}.\n`)
            resolve(1)
        })
        child.once('exit', code => {
            process.off('SIGTERM', stop)
            resolve(code ?? 1)
        })
    })
}
