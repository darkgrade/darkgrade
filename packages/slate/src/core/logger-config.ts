export type LoggerConfig = {
    /** Transactions kept in memory; older ones are dropped, with any data they carried. */
    maxTransactions?: number
}

/** The logger's defaults: the last 1000 transactions are kept in memory. */
export const defaultLoggerConfig: LoggerConfig = {
    maxTransactions: 1000,
}
