// The few names these tests use from Bun's test runner. This app does not depend on @types/bun (the docs app does);
// when it does, delete this file.
declare module 'bun:test' {
    type Matchers = { [name: string]: (...expected: any[]) => void } & { not: Matchers }
    type Run = () => void | Promise<void>
    interface Describe {
        (name: string, body: () => void): void
        skipIf(condition: boolean): Describe
        each<Case>(cases: readonly Case[]): (name: string, body: (value: Case) => void) => void
    }
    export function expect(value: unknown, message?: string): Matchers
    export function test(name: string, run: Run): void
    export const describe: Describe
    export function beforeAll(run: Run): void
    export const mock: { module(name: string, factory: () => unknown): void }
}
