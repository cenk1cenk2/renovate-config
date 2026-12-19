import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { getConfig } from 'renovate/dist/config/defaults.js'
import { GlobalConfig } from 'renovate/dist/config/global.js'
import { resolveConfigPresets } from 'renovate/dist/config/presets/index.js'
import type { RenovateConfig } from 'renovate/dist/config/types.js'
import { mergeChildConfig } from 'renovate/dist/config/utils.js'
import { validateConfig } from 'renovate/dist/config/validation.js'
import { applyExtractVersion, filterValidVersions, sortAndRemoveDuplicates } from 'renovate/dist/modules/datasource/common.js'
import { extractPackageFile } from 'renovate/dist/modules/manager/custom/regex/index.js'
import type { PackageDependency } from 'renovate/dist/modules/manager/types.js'
import { get } from 'renovate/dist/modules/versioning/index.js'
import { matchRegexOrGlobList } from 'renovate/dist/util/string-match.js'
import { doAutoReplace } from 'renovate/dist/workers/repository/update/branch/auto-replace.js'
import { branchifyUpgrades } from 'renovate/dist/workers/repository/updates/branchify.js'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { Labels, SCOPE } from '@constants'
import { Managers } from '@managers'
import { PRESETS, Preset } from '@presets'
import { DEP_TYPE_CNPG_IMAGE } from '@presets/managers/cnpg/image.js'
import image from '@presets/managers/cnpg/image.js'
import kargoMajor from '@presets/managers/cnpg/kargo-major.js'
import kargo from '@presets/managers/kargo/manager.js'

vi.mock('renovate/dist/config/presets/local/index.js', () => ({
  getPreset: async ({ presetName }: { presetName: string }): Promise<RenovateConfig> => structuredClone(await PRESETS[presetName.replace(/^default\//, '') as Preset])
}))

const CNPG = 'ghcr.io/cloudnative-pg/postgresql'

// The subscription key orders the open workload merge requests use: atuin lists `allowTagsRegexes` first,
// paperless-ngx and sourcebot after `repoURL`, and grafana pins the `system` flavor.
const WAREHOUSES = `---
warehouses:
  - name: atuin
    spec:
      subscriptions:
        - image:
            repoURL: ghcr.io/atuinsh/atuin
            imageSelectionStrategy: SemVer
            allowTagsRegexes:
              - '^18\\.\\d+-standard-trixie$'
    pins:
      - file: .deploy/{stage}/deployment.yaml
        key: spec.template.spec.containers.0.image
        value: '{repo}:{tag}'
  - name: postgresql
    spec:
      subscriptions:
        - image:
            allowTagsRegexes:
              - '^18\\.\\d+-standard-trixie$'
            imageSelectionStrategy: SemVer
            repoURL: ghcr.io/cloudnative-pg/postgresql
            strictSemvers: false
    pins:
      - file: .deploy/{stage}/postgresql/db.yaml
        key: spec.imageName
        value: '{repo}:{tag}'

  - name: postgresql-middle
    spec:
      subscriptions:
        - image:
            imageSelectionStrategy: SemVer
            repoURL: ghcr.io/cloudnative-pg/postgresql
            strictSemvers: false
            allowTagsRegexes:
              - '^17\\.\\d+-standard-trixie$'
    pins:
      - file: .deploy/{stage}/postgresql/db.yaml
        key: spec.imageName
        value: '{repo}:{tag}'

  - name: postgresql-first
    spec:
      subscriptions:
        - image:
            repoURL: ghcr.io/cloudnative-pg/postgresql
            imageSelectionStrategy: SemVer
            strictSemvers: false
            allowTagsRegexes:
              - '^16\\.\\d+-standard-trixie$'
    pins:
      - file: .deploy/{stage}/postgresql/db.yaml
        key: spec.imageName
        value: '{repo}:{tag}'

  - name: postgresql-grafana
    annotations:
      kargo.kilic.dev/release-url: https://www.postgresql.org/docs/release/
    spec:
      subscriptions:
        - image:
            repoURL: ghcr.io/cloudnative-pg/postgresql
            imageSelectionStrategy: SemVer
            strictSemvers: false
            allowTagsRegexes:
              - '^18\\.\\d+-system-trixie$'
    pins:
      - file: .deploy/{stage}/grafana/db.yaml
        key: spec.imageName
        value: '{repo}:{tag}'

  - name: postgresql-constraint
    spec:
      subscriptions:
        - image:
            repoURL: ghcr.io/cloudnative-pg/postgresql
            constraint: ^18.0.0
    pins:
      - file: .deploy/{stage}/postgresql/db.yaml
        key: spec.imageName

  - name: postgresql-floating
    spec:
      subscriptions:
        - image:
            repoURL: ghcr.io/cloudnative-pg/postgresql
            allowTagsRegexes:
              - '^18-standard-trixie$'
    pins:
      - file: .deploy/{stage}/postgresql/db.yaml
        key: spec.imageName

  - name: vectorchord
    spec:
      subscriptions:
        - image:
            repoURL: ghcr.io/tensorchord/cloudnative-vectorchord
            allowTagsRegexes:
              - '^16\\.\\d+-standard-trixie$'
    pins:
      - file: .deploy/{stage}/postgresql/db.yaml
        key: spec.imageName
`

const TAGS = [
  '17-standard-trixie',
  '17.12-standard-trixie',
  '18.6-standard-trixie',
  '18.7-standard-trixie',
  '18.7-system-trixie',
  '18.7-202612140810-standard-trixie',
  '18rc1-202509091311-standard-trixie',
  '19beta1-standard-trixie',
  '19rc2-standard-trixie',
  '19-standard-trixie',
  '19.0-standard-trixie',
  '19.0-system-trixie',
  '19.0-minimal-trixie'
]

describe('cnpg-kargo-major', () => {
  const manager = kargoMajor.customManagers[0]
  const deps = extractPackageFile(WAREHOUSES, '.promote/values.yaml', manager)?.deps ?? []

  it('extracts the major of every cnpg allowlist entry, whatever the subscription key order', () => {
    expect(deps.map(({ depName, currentValue, replaceString, datasource, depType }) => ({ depName, currentValue, replaceString, datasource, depType }))).toEqual(
      [
        [18, 'standard'],
        [17, 'standard'],
        [16, 'standard'],
        [18, 'system']
      ].map(([major, flavor]) => ({
        depName: CNPG,
        currentValue: `${major}`,
        replaceString: `'^${major}\\.\\d+-${flavor}-trixie$'`,
        datasource: 'docker',
        depType: kargo.customManagers[0].depTypeTemplate
      }))
    )
  })

  it('shares no cnpg subscription with the central capped-constraint manager', () => {
    const central = kargo.customManagers.flatMap((central) => extractPackageFile(WAREHOUSES, '.promote/values.yaml', central)?.deps ?? [])

    expect(central.filter((dep) => dep.depName === CNPG).map((dep) => dep.currentValue)).toEqual(['^18.0.0'])
  })

  it.each(['.promote/values.yaml', 'apps/.promote/postgresql/values.yml'])('matches %s', (path) => {
    expect(matchRegexOrGlobList(path, manager.managerFilePatterns)).toBe(true)
  })

  it.each(['values.yaml', '.deploy/neutrino/postgresql/db.yaml'])('does not match %s', (path) => {
    expect(matchRegexOrGlobList(path, manager.managerFilePatterns)).toBe(false)
  })

  it.each([
    ['standard', ['17', '18', '19']],
    ['system', ['18', '19']]
  ])('maps only <major>.<minor>-%s-trixie tags to a major', (flavor, majors) => {
    const extractVersion = deps.find((dep) => dep.replaceString.includes(`-${flavor}-`))!.extractVersion
    const config = { datasource: 'docker', versioning: 'docker' }
    const releases = sortAndRemoveDuplicates(filterValidVersions(applyExtractVersion({ releases: TAGS.map((version) => ({ version })) }, extractVersion), config), config).releases

    expect(releases.map((release) => release.version)).toEqual(majors)
    expect(get('docker').getMajor('19')).toBe(19)
    expect(get('docker').isGreaterThan('19', '18')).toBe(true)
  })

  it('rewrites the major digits of the entry and nothing else', async () => {
    const localDir = await mkdtemp(join(tmpdir(), 'cnpg-kargo-'))

    await mkdir(join(localDir, '.promote'))
    await writeFile(join(localDir, '.promote/values.yaml'), WAREHOUSES)
    GlobalConfig.set({ localDir })

    const dep = deps.find((candidate) => candidate.replaceString.includes('-system-'))!
    const updated = await doAutoReplace(
      { ...manager, ...dep, depIndex: deps.indexOf(dep), manager: 'regex', packageFile: '.promote/values.yaml', newValue: '19' },
      WAREHOUSES,
      false,
      true
    )

    expect(updated).toBe(WAREHOUSES.replace(`'^18\\.\\d+-system-trixie$'`, () => `'^19\\.\\d+-system-trixie$'`))
  })
})

const CHART_VALUES = `---
db:
  enabled: true
  imageName: ghcr.io/cloudnative-pg/postgresql:18.7-standard-trixie
  extensionImage: ghcr.io/tensorchord/cloudnative-vectorchord:16-0.4.3
`

const CLUSTER = `---
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
spec:
  imageName: "ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie"
  instances: 1
---
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
spec:
  imageName: ghcr.io/cloudnative-pg/postgresql:18.7-standard-trixie@sha256:21cd52f7
---
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
spec:
  imageName: ghcr.io/tensorchord/cloudnative-vectorchord:16-0.4.3
`

describe('cnpg-image', () => {
  const manager = image.customManagers[0]

  it.each([
    ['values.yaml', CHART_VALUES, ['18.7-standard-trixie']],
    ['.deploy/nailbed/demo-cnpg/db.yaml', CLUSTER, ['18.7-system-trixie']],
    ['.promote/values.yaml', WAREHOUSES, []]
  ])('extracts only the tag-pinned cnpg imageName from %s', (path, content, values) => {
    const deps = extractPackageFile(content, path, manager)?.deps ?? []

    expect(matchRegexOrGlobList(path, manager.managerFilePatterns)).toBe(true)
    expect(deps.map(({ depName, currentValue, datasource, depType }) => ({ depName, currentValue, datasource, depType }))).toEqual(
      values.map((currentValue) => ({ depName: CNPG, currentValue, datasource: 'docker', depType: DEP_TYPE_CNPG_IMAGE }))
    )
  })

  it.each(['Chart.yaml', 'src/db.yaml', 'values.json'])('does not match %s', (path) => {
    expect(matchRegexOrGlobList(path, manager.managerFilePatterns)).toBe(false)
  })

  it.each([
    ['18.8-standard-trixie', true],
    ['19.0-standard-trixie', true],
    ['18.8-system-trixie', false],
    ['18-standard-trixie', false],
    ['18.7-202612140810-standard-trixie', false]
  ])('offers %s for 18.7-standard-trixie: %s', (candidate, compatible) => {
    expect(get('docker').isCompatible(candidate, '18.7-standard-trixie')).toBe(compatible)
  })
})

describe('resolution', () => {
  const resolve = async (...presets: string[]): Promise<RenovateConfig> => (await resolveConfigPresets({ extends: presets.map((name) => `${SCOPE}${name}`) })).config
  const dep = (depType: string, currentValue: string, updates: PackageDependency['updates']): PackageDependency => ({
    depName: CNPG,
    packageName: CNPG,
    datasource: 'docker',
    depType,
    currentValue,
    currentVersion: currentValue,
    updates
  })
  let central: RenovateConfig

  beforeAll(async () => {
    central = await resolve(Preset.DEFAULT)
  }, 60_000)

  it('keeps both opt-ins out of default', () => {
    const regexes = (central.customManagers ?? []).flatMap((custom) => custom.matchStrings)

    expect(regexes).not.toContain(kargoMajor.customManagers[0].matchStrings[0])
    expect(regexes).not.toContain(image.customManagers[0].matchStrings[0])
  })

  it.each([
    [[], ['major', 'minor']],
    [['minor'], ['major']],
    [['major'], ['minor']],
    [['minor', 'major'], []]
  ])(
    'disabling %j leaves %j for the deployed image and warehouse',
    async (disabled, expected) => {
      const config = await resolve(Preset.DEFAULT, Preset.CNPG_KARGO_MAJOR, ...disabled.map((level) => `datasource-docker-disable-${level}(${CNPG})`))

      expect((await validateConfig('repository', config)).errors).toEqual([])
      expect(config.customManagers).toHaveLength((central.customManagers?.length ?? 0) + 1)

      const { branches } = await branchifyUpgrades(
        { ...mergeChildConfig(getConfig(), config), errors: [], warnings: [], repoIsOnboarded: true },
        {
          [Managers.REGEX]: [
            {
              packageFile: '.promote/values.yaml',
              deps: [dep(kargo.customManagers[0].depTypeTemplate, '18', [{ updateType: 'major', newValue: '19', newVersion: '19', newMajor: 19 }])]
            },
            {
              packageFile: '.deploy/neutrino/postgresql/db.yaml',
              deps: [
                dep(DEP_TYPE_CNPG_IMAGE, '18.7-standard-trixie', [{ updateType: 'minor', newValue: '18.8-standard-trixie', newVersion: '18.8-standard-trixie', newMajor: 18 }])
              ]
            }
          ]
        }
      )

      expect(branches.flatMap((branch) => branch.upgrades.map((upgrade) => upgrade.updateType)).sort()).toEqual(expected)
      if (expected.includes('major')) {
        const major = branches.find((branch) => branch.upgrades[0].updateType === 'major')!

        expect(major.automerge).not.toBe(true)
        expect(major.addLabels).toEqual(expect.arrayContaining([Labels.UPDATE_MAJOR, Labels.MANAGER_KARGO]))
        expect(major.prTitle).toContain('to v19')
      }
    },
    60_000
  )

  it('automerges same-major cnpg image updates as fix and leaves majors manual', async () => {
    const config = await resolve(Preset.DEFAULT, Preset.CNPG_IMAGE)

    expect((await validateConfig('repository', config)).errors).toEqual([])

    const { branches } = await branchifyUpgrades(
      { ...mergeChildConfig(getConfig(), config), errors: [], warnings: [], repoIsOnboarded: true },
      {
        [Managers.REGEX]: [
          {
            packageFile: 'values.yaml',
            deps: [
              dep(DEP_TYPE_CNPG_IMAGE, '18.7-standard-trixie', [
                { updateType: 'minor', newValue: '18.8-standard-trixie', newVersion: '18.8-standard-trixie', newMajor: 18 },
                { updateType: 'major', newValue: '19.0-standard-trixie', newVersion: '19.0-standard-trixie', newMajor: 19 }
              ])
            ]
          }
        ]
      }
    )
    const byType = Object.fromEntries(branches.map((branch) => [branch.upgrades[0].updateType, branch]))

    expect(Object.keys(byType).sort()).toEqual(['major', 'minor'])
    expect(byType.minor.automerge).toBe(true)
    expect(byType.minor.addLabels).toContain(Labels.AUTOMERGE)
    expect(byType.major.automerge).not.toBe(true)
    for (const branch of branches) {
      expect(branch.commitMessage, branch.branchName).toMatch(/^fix\(deps\): /)
      expect(branch.commitMessage, branch.branchName).not.toMatch(/^fix\(deps\)!/)
    }
  }, 60_000)
})
