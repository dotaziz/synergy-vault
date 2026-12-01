'use client'

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { call, type Project, type SecretSummary } from '@/lib/client'

// One cache of projects, folders and secret names for the whole signed-in app, so the sidebar,
// the explorer and search always agree. Values are never cached here.

interface VaultData {
  projects: Project[] | null
  folders: Record<string, string[]>
  secrets: Record<string, SecretSummary[]>
  loadProjects: () => Promise<Project[]>
  loadProject: (project: string) => Promise<void>
  /** Loads every project's folders and secret names, for search. */
  loadAll: () => Promise<void>
}

const Context = createContext<VaultData | null>(null)

export function VaultDataProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [folders, setFolders] = useState<Record<string, string[]>>({})
  const [secrets, setSecrets] = useState<Record<string, SecretSummary[]>>({})
  const projectsRef = useRef<Project[] | null>(null)

  const loadProjects = useCallback(async () => {
    const result = (await call<{ projects: Project[] }>('projects.list')).projects
    projectsRef.current = result
    setProjects(result)
    return result
  }, [])

  const loadProject = useCallback(async (project: string) => {
    const [folderResult, secretResult] = await Promise.all([
      call<{ folders: string[] }>('folders.list', { tenant: project }),
      call<{ secrets: SecretSummary[] }>('secrets.list', { tenant: project }),
    ])
    setFolders(current => ({ ...current, [project]: folderResult.folders }))
    setSecrets(current => ({ ...current, [project]: secretResult.secrets }))
  }, [])

  const loadAll = useCallback(async () => {
    const list = projectsRef.current ?? await loadProjects()
    await Promise.all(list.map(project => loadProject(project.name).catch(() => undefined)))
  }, [loadProjects, loadProject])

  const value = useMemo(() => ({ projects, folders, secrets, loadProjects, loadProject, loadAll }), [projects, folders, secrets, loadProjects, loadProject, loadAll])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useVaultData() {
  const data = useContext(Context)
  if (!data) throw new Error('useVaultData is used outside the signed-in layout')
  return data
}

export function projectTitle(projects: Project[] | null, name: string) {
  return projects?.find(project => project.name === name)?.title ?? name
}

export function secretHref(project: string, path: string) {
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  return `${folderHref(project, folder)}?secret=${encodeURIComponent(path)}`
}

export function folderHref(project: string, folder = '') {
  return `/p/${encodeURIComponent(project)}${folder ? `/${folder.split('/').map(encodeURIComponent).join('/')}` : ''}`
}
