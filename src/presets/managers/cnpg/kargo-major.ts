import { createPreset } from '@lib'
import { DEP_TYPE_KARGO_WAREHOUSE, MANAGER_FILE_PATTERNS } from '@presets/managers/kargo/manager.js'

// Opt-in, extended by a repository after `default/default`. Kargo promotes the CNPG operand within the major its
// warehouse's `allowTagsRegexes` entry pins, so the only thing left for renovate is the major: it rewrites the
// digits of that entry and never the deployed image. `recursive` takes one `- image:` subscription, keeps it only
// when it pulls the CNPG image, wherever `repoURL` sits among its keys, then narrows the replace string to the
// entry alone. `extractVersion` keeps only `<major>.<minor>-<flavor>` tags, the shape the rewritten entry selects,
// so a major is proposed once Kargo has something to promote; floating `<major>-<flavor>`, beta and timestamped
// tags map to no version. No `enabledManagers`: the option is not mergeable, and `default` already enables
// `custom.regex`.
export default createPreset({
  customManagers: [
    {
      depTypeTemplate: DEP_TYPE_KARGO_WAREHOUSE,
      customType: 'regex',
      managerFilePatterns: MANAGER_FILE_PATTERNS,
      matchStringsStrategy: 'recursive',
      matchStrings: [
        /- image:[ \t]*\n(?:[ \t]+(?:[^\s-]|- ')[^\n]*\n)*/.source,
        /[\s\S]*\n[ \t]+repoURL:[ \t]*["']?ghcr\.io\/cloudnative-pg\/postgresql["']?[ \t]*\n[\s\S]*/.source,
        /\n[ \t]+allowTagsRegexes:[ \t]*\n[ \t]+- '\^\d+\\\.\\d\+-[a-z]+-[a-z]+\$'/.source,
        /'\^(?<currentValue>\d+)\\\.\\d\+-(?<flavor>[a-z]+-[a-z]+)\$'/.source
      ],
      depNameTemplate: 'ghcr.io/cloudnative-pg/postgresql',
      extractVersionTemplate: '^(?<version>\\d+)\\.\\d+-{{{flavor}}}$',
      datasourceTemplate: 'docker',
      versioningTemplate: 'docker'
    }
  ]
})
