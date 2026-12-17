import { PrismaClient } from '@prisma/client'

// The Supabase pooler (and the network to it) drops out for a few seconds
// now and then - every query in that window used to fail with "Can't reach
// database server". Retry queries that failed for those reasons:
//  - P1001 can't reach the server, P2024 no free pool connection: the query
//    never ran, so retrying is safe for reads and writes alike
//  - P1017 / P1002 connection closed or timed out mid-way: a write may have
//    gone through, so only reads are retried
const RETRY_ANY = new Set(['P1001', 'P2024'])
const RETRY_READS_ONLY = new Set(['P1017', 'P1002'])
const READ_OPERATIONS = new Set([
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
  'count', 'aggregate', 'groupBy', '$queryRaw', '$queryRawUnsafe'
])
const MAX_ATTEMPTS = 3

const errorCode = (error: any): string | undefined =>
  error?.code || error?.errorCode || (/Can't reach database server/.test(error?.message || '') ? 'P1001' : undefined)

// Create a single instance of PrismaClient
const prismaClientSingleton = () => {
  return new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
  }).$extends({
    name: 'retry-transient-errors',
    query: {
      async $allOperations({ model, operation, args, query }) {
        for (let attempt = 1; ; attempt++) {
          try {
            return await query(args)
          } catch (error: any) {
            const code = errorCode(error)
            const retryable = (code !== undefined && RETRY_ANY.has(code)) ||
              (code !== undefined && RETRY_READS_ONLY.has(code) && READ_OPERATIONS.has(operation))
            if (!retryable || attempt >= MAX_ATTEMPTS) throw error
            console.warn(`⚠️ Database ${model ? `${model}.` : ''}${operation} failed (${code}), retry ${attempt}/${MAX_ATTEMPTS - 1}`)
            await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
          }
        }
      }
    }
  })
}

declare global {
  var prisma: undefined | ReturnType<typeof prismaClientSingleton>
}

export const prisma = globalThis.prisma ?? prismaClientSingleton()

if (process.env.NODE_ENV !== 'production') globalThis.prisma = prisma

export * from '@prisma/client'
