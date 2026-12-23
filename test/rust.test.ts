import { getConfig } from 'renovate/dist/config/defaults.js'
import { resolveConfigPresets } from 'renovate/dist/config/presets/index.js'
import type { RenovateConfig } from 'renovate/dist/config/types.js'
import { mergeChildConfig } from 'renovate/dist/config/utils.js'
import type { PackageDependency } from 'renovate/dist/modules/manager/types.js'
import type { BranchConfig } from 'renovate/dist/workers/types.js'
import { branchifyUpgrades } from 'renovate/dist/workers/repository/updates/branchify.js'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { SCOPE } from '@constants'
import { Managers } from '@managers'
import { PRESETS, Preset } from '@presets'

// Serves every `local>` preset from the assembled registry, as in `test/resolution.test.ts`. In its own file for the
// same heap limit as `test/digest.test.ts`.
vi.mock('renovate/dist/config/presets/local/index.js', () => ({
  getPreset: async ({ presetName }: { presetName: string }): Promise<RenovateConfig> => structuredClone(await PRESETS[presetName.replace(/^default\//, '') as Preset])
}))

describe('rust crates', () => {
  let branches: BranchConfig[]

  beforeAll(async () => {
    const { config: consumer } = await resolveConfigPresets({
      extends: [
        `${SCOPE}${Preset.DEFAULT}`,
        `${SCOPE}${Preset.MANAGER_RUST_AUTOMERGE_MINOR}(serde)`,
        `${SCOPE}${Preset.MANAGER_RUST_NO_AUTOMERGE_MINOR}(axum)`,
        `${SCOPE}${Preset.MANAGER_RUST_DISABLE}(regex)`
      ]
    })
    const config: RenovateConfig = { ...mergeChildConfig(getConfig(), consumer), errors: [], warnings: [], repoIsOnboarded: true }
    const dep = (depName: string, currentVersion: string, newVersion: string): PackageDependency => ({
      depName,
      packageName: depName,
      depType: 'dependencies',
      datasource: 'crate',
      currentValue: currentVersion,
      currentVersion,
      updates: [{ updateType: 'minor', newValue: newVersion, newVersion }]
    })

    ;({ branches } = await branchifyUpgrades(config, {
      [Managers.RUST_CARGO]: [
        {
          packageFile: 'Cargo.toml',
          lockFiles: ['Cargo.lock'],
          deps: [
            dep('tokio', '1.54.0', '1.55.0'),
            dep('strum', '0.27.0', '0.28.0'),
            dep('serde', '1.0.0', '1.1.0'),
            dep('laravel-bullmq', '1.1.0', '1.2.0'),
            dep('axum', '0.8.0', '0.9.0'),
            dep('regex', '1.11.0', '1.12.0')
          ]
        }
      ]
    }))
  }, 60_000)

  const branchOf = (depName: string): BranchConfig | undefined => branches.find((branch) => branch.upgrades.some((upgrade) => upgrade.depName === depName))

  // `strum` also matches a monorepo group of `config:recommended`, and its `0.x` minor is breaking in cargo's versioning.
  it.each(['tokio', 'strum', 'serde', 'laravel-bullmq'])('automerges %s on the shared branch behind its pipeline', (depName) => {
    expect(branchOf(depName)).toMatchObject({ branchName: 'renovate/rust-minor', automerge: true, ignoreTests: false, semanticCommitType: 'fix' })
  })

  it('moves a crate opted out of automerge to its own branch', () => {
    expect(branchOf('axum')).toMatchObject({ automerge: false })
    expect(branchOf('axum')?.branchName).not.toBe('renovate/rust-minor')
  })

  it('leaves a disabled crate alone', () => {
    expect(branchOf('regex')).toBeUndefined()
  })

  it('waits for the release age only on third-party crates', () => {
    const age = (depName: string): string | null | undefined => branchOf(depName)?.upgrades.find((upgrade) => upgrade.depName === depName)?.minimumReleaseAge

    expect(age('tokio')).toBe('7 days')
    expect(age('laravel-bullmq')).toBeNull()
    expect(branches.find((branch) => branch.isLockFileMaintenance)).toMatchObject({ minimumReleaseAge: null })
  })
})
