import { Labels, MINIMUM_RELEASE_AGE } from '@constants'
import { createPreset, createScopes } from '@lib'
import { Managers } from '@managers'
import { Preset } from '@presets'

export default createPreset({
  enabledManagers: [Managers.RUST_CARGO],
  extends: createScopes(Preset.GROUP_RUST_MINOR_DEPENDENCIES),
  packageRules: [
    {
      matchManagers: [Managers.RUST_CARGO],
      addLabels: [Labels.RENOVATE, Labels.MANAGER_RUST]
    },
    // The name matcher also keeps the age off lock file maintenance, which has no package name and, without a
    // release timestamp, would never pass it.
    {
      matchManagers: [Managers.RUST_CARGO],
      matchPackageNames: ['!laravel-bullmq'],
      minimumReleaseAge: MINIMUM_RELEASE_AGE
    }
  ]
})
