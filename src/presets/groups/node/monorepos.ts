import { Groups } from '@groups'
import { createPreset } from '@lib'
import { Managers } from '@managers'

// Monorepos the upstream `group:monorepos` list does not know. Unbounded by update type like the upstream
// groups: the fast ring still re-scopes their minor updates, so in practice this owns their majors.
export default createPreset({
  packageRules: [
    {
      matchManagers: [Managers.NODE],
      matchPackageNames: ['listr2', '@listr2/**'],
      groupName: 'listr2 monorepo',
      groupSlug: Groups.NODE_LISTR2_MONOREPO
    }
  ]
})
