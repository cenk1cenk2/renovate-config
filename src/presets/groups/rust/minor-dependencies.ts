import { Labels, SCHEDULE } from '@constants'
import { Groups } from '@groups'
import { createPreset } from '@lib'
import { Managers } from '@managers'

// No `digest` update type: cargo resolves versions from crates.io, which has no digest to pin. `major` stays
// out — a breaking rust bump is opted into per crate through `manager-rust-automerge-major`.
export default createPreset({
  packageRules: [
    {
      matchPackageNames: ['*'],
      groupName: 'rust all minor dependency updates',
      groupSlug: Groups.RUST_MINOR,
      matchUpdateTypes: ['minor', 'patch', 'pin'],
      addLabels: [Labels.AUTOMERGE],
      automerge: true,
      matchManagers: [Managers.RUST_CARGO],
      schedule: [SCHEDULE.DAILY]
    }
  ]
})
