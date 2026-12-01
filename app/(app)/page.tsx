'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { FolderLock, Plus, Search } from 'lucide-react'
import { useMe } from '@/components/me'
import { ProjectDialog } from '@/components/project-dialog'
import { useVaultData } from '@/components/vault-data'
import { Button, Card, Empty, Input, Notice } from '@/components/ui'
import { PageHeader } from '@/components/workspace'
import { errorText } from '@/lib/client'
import { formatDay } from '@/lib/utils'

export default function ProjectsPage() {
  const me = useMe()
  const router = useRouter()
  const data = useVaultData()
  const projects = data.projects
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const globalAdmin = me.grants.some(grant => grant.role === 'admin' && grant.tenant === '*' && grant.prefix === '')

  useEffect(() => {
    data.loadProjects().catch(failure => setError(errorText(failure)))
    // Refresh counts each time the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const shown = useMemo(() => {
    const text = query.trim().toLowerCase()
    return (projects ?? []).filter(project => !text || [project.name, project.title, project.description].join(' ').toLowerCase().includes(text))
  }, [projects, query])

  return (
    <>
      <PageHeader title="Projects" description="Pick a project, or press Ctrl K to find any secret by name."
        actions={globalAdmin && <Button variant="primary" onClick={() => setCreating(true)}><Plus className="h-4 w-4" />New project</Button>} />

      {error && <Notice>{error}</Notice>}

      {projects && projects.length > 6 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <Input aria-label="Find projects" className="h-10 pl-9" placeholder="Find a project" value={query} onChange={event => setQuery(event.target.value)} />
        </div>
      )}

      {projects === null ? <Empty>Loading projects…</Empty> : projects.length === 0 ? (
        <Card>
          <Empty>{globalAdmin ? 'No projects yet. Create one to start storing secrets.' : 'You have no access to any project yet. Ask a vault administrator for access.'}</Empty>
        </Card>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map(project => (
            <li key={project.name}>
              <Link href={`/p/${encodeURIComponent(project.name)}`}
                className="flex h-full flex-col rounded-lg border border-border bg-card p-4 transition-colors hover:border-primary/50 hover:bg-accent/40">
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-accent text-primary"><FolderLock className="h-4 w-4" aria-hidden="true" /></span>
                  <div className="min-w-0">
                    <h2 className="truncate font-semibold">{project.title ?? project.name}</h2>
                    <p className="truncate font-mono text-xs text-muted-foreground">{project.name}</p>
                  </div>
                </div>
                {project.description && <p className="mt-3 line-clamp-2 text-sm text-muted-foreground">{project.description}</p>}
                <p className="mt-auto pt-4 text-xs text-muted-foreground">
                  {project.secretCount === 1 ? '1 secret' : `${project.secretCount} secrets`}, updated {formatDay(project.updatedAt)}
                  {project.kind === 'internal' && ', internal'}
                  {project.needsValue > 0 && <span className="font-medium text-brass-ink">{`, ${project.needsValue} ${project.needsValue === 1 ? 'needs a value' : 'need values'}`}</span>}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <ProjectDialog open={creating} onClose={() => setCreating(false)} onCreated={id => { void data.loadProjects(); router.push(`/p/${encodeURIComponent(id)}`) }} />
    </>
  )
}
