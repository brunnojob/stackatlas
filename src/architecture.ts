import type { Translator } from './i18n'
import { projectLinks, type Project, type Resource } from './model'

const groups = [
  { kind: 'domain', label: 'Domains' },
  { kind: 'service', label: 'Services' },
  { kind: 'database', label: 'Databases' },
] as const

export type ArchitectureFormat = 'mermaid' | 'ascii'

function oneLine(value: string) {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function mermaidLabel(value: string) {
  return oneLine(value).replace(/["#&<>%\\`\[\]]/g, (character) => `#${character.charCodeAt(0)};`)
}

export function formatArchitecture(project: Project, resources: Resource[], format: ArchitectureFormat, t: Translator) {
  const links = projectLinks(project, resources)
  const sections = groups.map(({ kind, label }) => ({
    kind, label: t(label), names: links.filter((item) => item.kind === kind).map((item) => item.name),
  })).filter(({ names }) => names.length > 0)

  if (format === 'ascii') {
    const lines = [oneLine(project.name)]
    sections.forEach(({ label, names }, index) => {
      const lastGroup = index === sections.length - 1
      lines.push(`${lastGroup ? '\\' : '+'}-- ${label}`)
      names.forEach((name, row) => lines.push(`${lastGroup ? ' ' : '|'}   ${row === names.length - 1 ? '\\' : '+'}-- ${oneLine(name)}`))
    })
    return lines.join('\n') + '\n'
  }

  const lines = ['```mermaid', 'flowchart LR', `  root["${mermaidLabel(project.name)}"]`]
  sections.forEach(({ kind, label, names }) => {
    lines.push(`  subgraph group_${kind}["${mermaidLabel(label)}"]`)
    names.forEach((name, index) => lines.push(`    node_${kind}_${index}["${mermaidLabel(name)}"]`))
    lines.push('  end')
    names.forEach((_, index) => lines.push(`  root --> node_${kind}_${index}`))
  })
  lines.push('```', '')
  return lines.join('\n')
}
