import { Labels } from '@constants'
import { createPreset } from '@lib'
import { Managers } from '@managers'

export const DEP_TYPE_CNPG_IMAGE = 'cnpg-image'

// Opt-in, extended by a repository after `default/default`, for a CNPG operand image Kargo does not promote: a
// chart's `values.yaml` default or a `.deploy` Cluster. `helm-values` and `kubernetes` only read an `image` key,
// so neither extracts `imageName`. Docker versioning only offers tags with the current suffix and as many version
// parts, so the flavor stays put. Every update commits as `fix`, which cuts a chart release.
// No `enabledManagers`: the option is not mergeable, and `default` already enables `custom.regex`.
export default createPreset({
  customManagers: [
    {
      depTypeTemplate: DEP_TYPE_CNPG_IMAGE,
      customType: 'regex',
      managerFilePatterns: ['/(^|\\/)values\\.ya?ml$/', '/(^|\\/)\\.deploy\\/.+\\.ya?ml$/'],
      matchStringsStrategy: 'any',
      matchStrings: [/imageName:[ \t]*["']?(?<depName>ghcr\.io\/cloudnative-pg\/postgresql):(?<currentValue>[^"'\s@]+)["']?[ \t]*(?:\n|$)/.source],
      datasourceTemplate: 'docker',
      versioningTemplate: 'docker'
    }
  ],
  packageRules: [
    {
      matchManagers: [Managers.REGEX],
      matchDepTypes: [DEP_TYPE_CNPG_IMAGE],
      extends: [':semanticCommitTypeAll(fix)']
    },
    {
      matchManagers: [Managers.REGEX],
      matchDepTypes: [DEP_TYPE_CNPG_IMAGE],
      matchUpdateTypes: ['minor', 'patch'],
      addLabels: [Labels.AUTOMERGE],
      automerge: true
    }
  ]
})
