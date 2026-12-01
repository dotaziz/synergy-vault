import { NextResponse } from 'next/server'
import { sql } from 'drizzle-orm'
import { runtime as vaultRuntime } from '@/lib/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Liveness and database reachability. Reveals nothing about secrets. */
export async function GET() {
  try {
    const current = vaultRuntime()
    await current.ready
    await current.database.db.execute(sql`select 1`)
    return NextResponse.json({ ok: true, version: process.env.NEXT_PUBLIC_VAULT_VERSION }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}
