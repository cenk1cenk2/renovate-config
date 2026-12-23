import { getOptions } from 'renovate/dist/config/options/index.js'
import type { PackageRule, RenovateConfig } from 'renovate/dist/config/types.js'
import { matchRegexOrGlobList } from 'renovate/dist/util/string-match.js'
import { describe, expect, it } from 'vitest'

import { Labels, SCHEDULE, SCOPE } from '@constants'
import { Datasources } from '@datasources'
import { Groups } from '@groups'
import { BREAKING_COMMIT_MESSAGE_PREFIX } from '@lib'
import { DEP_TYPE_GITLAB_CI_MANAGER_GIT_MONOREPO } from '@presets/managers/gitlab-ci/custom-manager.js'
import { DEP_TYPE_TERRAFORM_MANAGER_MONOREPO } from '@presets/managers/terraform/custom-manager.js'
import { NODE_BUILD_PACKAGES, NODE_DOCS_PACKAGES, PACKAGE_MANAGERS } from '@presets/groups/node/groups.js'
import { Managers } from '@managers'
import { PRESETS, Preset } from '@presets'
import { Rings } from '@rings'

const presets = Object.fromEntries(await Promise.all(Object.entries(PRESETS).map(async ([name, preset]) => [name, await preset] as const))) as Record<Preset, RenovateConfig>
const entries = Object.entries(presets) as [Preset, RenovateConfig][]

// Rules live both in `packageRules` and in the `lockFileMaintenance` sub-config, and both can carry
// labels — walking the whole object is the only way to catch every assignment.
function rules(preset: RenovateConfig): PackageRule[] {
  const found: PackageRule[] = []

  function walk(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(walk)

      return
    }

    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>

      // `automerge`, `commitBody` and `commitMessageSuffix` are in the predicate so the policy checks below
      // cannot be dodged by a rule that carries no labels and no group at all.
      if ('labels' in record || 'addLabels' in record || 'groupSlug' in record || 'automerge' in record || 'commitBody' in record || 'commitMessageSuffix' in record) {
        found.push(record as PackageRule)
      }

      Object.values(record).forEach(walk)
    }
  }

  walk(preset)

  return found
}

// Two views: every labelled object anywhere in a preset, and just the declared `packageRules`.
const allRules = entries.flatMap(([name, preset]) => rules(preset).map((rule) => [name, rule] as const))
const allPackageRules = entries.flatMap(([name, preset]) => (preset.packageRules ?? []).map((rule) => [name, rule] as const))

const scoped = (preset: RenovateConfig): Preset[] => (preset.extends ?? []).filter((entry) => entry.startsWith(SCOPE)).map((entry) => entry.slice(SCOPE.length) as Preset)

// Everything a repository inherits from `default/default` alone — the estate-wide config, before the
// per-package opt-in presets it extends for itself.
const reachableFromDefault = ((): Set<Preset> => {
  const seen = new Set<Preset>()

  function walk(name: Preset): void {
    if (seen.has(name)) {
      return
    }

    seen.add(name)
    scoped(presets[name]).forEach(walk)
  }

  walk(Preset.DEFAULT)

  return seen
})()

// An exact package name carries no matcher metacharacter, so it bounds an automerge rule to a fixed set.
// The git URLs the argocd rules match are exact by this test — they hold `@`, `:`, `/` but no glob syntax.
const GLOB_METACHARACTERS = /[*?[\]{}()]/
const isExactName = (n: string): boolean => typeof n === 'string' && n.length > 0 && !n.startsWith('!') && !/^\/.*\/i?$/.test(n) && !GLOB_METACHARACTERS.test(n)

// A preset argument is substituted with the consumer's literal package name before renovate ever
// evaluates the rule, so the rule is bounded to one package by construction — the braces here are not
// minimatch brace expansion. This repo cannot see the substituted value: passing a glob as the argument
// would widen the rule, and that stays the consuming repository's contract to keep.
const ARGUMENT_PLACEHOLDER = /^\{\{arg\d+\}\}$/
const isBoundedName = (n: string): boolean => ARGUMENT_PLACEHOLDER.test(n) || isExactName(n)

// The parameterized automerge presets, which no preset in this repo may extend.
const AUTOMERGE_PRESETS: Preset[] = [
  Preset.MANAGER_HELM_AUTOMERGE_MINOR,
  Preset.MANAGER_HELM_AUTOMERGE_MAJOR,
  Preset.MANAGER_KUSTOMIZE_AUTOMERGE_MINOR,
  Preset.MANAGER_KUSTOMIZE_AUTOMERGE_MAJOR,
  Preset.MANAGER_ARGOCD_AUTOMERGE_MINOR,
  Preset.MANAGER_ARGOCD_AUTOMERGE_MAJOR,
  Preset.MANAGER_OTEL_BUILDER_AUTOMERGE_MINOR,
  Preset.MANAGER_OTEL_BUILDER_AUTOMERGE_MAJOR,
  Preset.MANAGER_TERRAFORM_AUTOMERGE_MINOR,
  Preset.MANAGER_TERRAFORM_AUTOMERGE_MAJOR,
  Preset.MANAGER_TERRAFORM_CUSTOM_AUTOMERGE_MINOR,
  Preset.MANAGER_TERRAFORM_CUSTOM_AUTOMERGE_MAJOR,
  Preset.MANAGER_NODE_AUTOMERGE_MINOR,
  Preset.MANAGER_NODE_AUTOMERGE_MAJOR,
  Preset.MANAGER_GO_AUTOMERGE_MINOR,
  Preset.MANAGER_GO_AUTOMERGE_MAJOR,
  Preset.MANAGER_PYTHON_AUTOMERGE_MINOR,
  Preset.MANAGER_PYTHON_AUTOMERGE_MAJOR,
  Preset.MANAGER_RUST_AUTOMERGE_MINOR,
  Preset.MANAGER_RUST_AUTOMERGE_MAJOR,
  Preset.MANAGER_KUBERNETES_AUTOMERGE_MINOR,
  Preset.MANAGER_KUBERNETES_AUTOMERGE_MAJOR,
  Preset.MANAGER_DOCKERFILE_AUTOMERGE_MINOR,
  Preset.MANAGER_DOCKERFILE_AUTOMERGE_MAJOR,
  Preset.MANAGER_MISE_AUTOMERGE_MINOR,
  Preset.MANAGER_MISE_AUTOMERGE_MAJOR,
  Preset.MANAGER_ANSIBLE_GALAXY_AUTOMERGE_MINOR,
  Preset.MANAGER_ANSIBLE_GALAXY_AUTOMERGE_MAJOR,
  Preset.MANAGER_GITLAB_CI_AUTOMERGE_MINOR,
  Preset.MANAGER_GITLAB_CI_AUTOMERGE_MAJOR,
  Preset.MANAGER_GITLAB_CI_CUSTOM_AUTOMERGE_MINOR,
  Preset.MANAGER_GITLAB_CI_CUSTOM_AUTOMERGE_MAJOR,
  Preset.DATASOURCE_DOCKER_AUTOMERGE_MINOR,
  Preset.DATASOURCE_DOCKER_AUTOMERGE_MAJOR,
  Preset.DATASOURCE_GITHUB_RELEASES_AUTOMERGE_MINOR,
  Preset.DATASOURCE_GITHUB_RELEASES_AUTOMERGE_MAJOR
]

// Every automerge preset is a consumer entrypoint, so the list above must stay complete as new ones land.
// The lookbehind matters: without it this also matches `-no-automerge-minor`, and the registry guard would
// demand the opt-out presets join AUTOMERGE_PRESETS.
const AUTOMERGE_PRESET_PATTERN = /(?<!-no)-automerge-(minor|major)$/

// The parameterized opt-outs, one per manager and datasource per level. A repository extends one to hold a
// single package back from a group that automerges.
const NO_AUTOMERGE_PRESETS: Preset[] = [
  Preset.MANAGER_HELM_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_HELM_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_KUSTOMIZE_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_KUSTOMIZE_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_ARGOCD_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_ARGOCD_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_TERRAFORM_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_TERRAFORM_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_TERRAFORM_CUSTOM_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_TERRAFORM_CUSTOM_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_NODE_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_NODE_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_GO_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_GO_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_PYTHON_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_PYTHON_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_RUST_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_RUST_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_KUBERNETES_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_KUBERNETES_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_DOCKERFILE_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_DOCKERFILE_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_MISE_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_MISE_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_ANSIBLE_GALAXY_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_ANSIBLE_GALAXY_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_GITLAB_CI_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_GITLAB_CI_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_GITLAB_CI_CUSTOM_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_GITLAB_CI_CUSTOM_NO_AUTOMERGE_MAJOR,
  Preset.MANAGER_OTEL_BUILDER_NO_AUTOMERGE_MINOR,
  Preset.MANAGER_OTEL_BUILDER_NO_AUTOMERGE_MAJOR,
  Preset.DATASOURCE_DOCKER_NO_AUTOMERGE_MINOR,
  Preset.DATASOURCE_DOCKER_NO_AUTOMERGE_MAJOR,
  Preset.DATASOURCE_GITHUB_RELEASES_NO_AUTOMERGE_MINOR,
  Preset.DATASOURCE_GITHUB_RELEASES_NO_AUTOMERGE_MAJOR
]

const NO_AUTOMERGE_PRESET_PATTERN = /-no-automerge-(minor|major)$/

// The parameterized breaking-marker presets, which no preset in this repo may extend either. A repository
// extends one once per manager to say whether a dependency major of that manager breaks its own contract.
const BREAKING_PRESETS: Preset[] = [
  Preset.MANAGER_HELM_BREAKING_MAJOR,
  Preset.MANAGER_HELM_NO_BREAKING_MAJOR,
  Preset.MANAGER_KUSTOMIZE_BREAKING_MAJOR,
  Preset.MANAGER_KUSTOMIZE_NO_BREAKING_MAJOR,
  Preset.MANAGER_ARGOCD_BREAKING_MAJOR,
  Preset.MANAGER_ARGOCD_NO_BREAKING_MAJOR,
  Preset.MANAGER_TERRAFORM_BREAKING_MAJOR,
  Preset.MANAGER_TERRAFORM_NO_BREAKING_MAJOR,
  Preset.MANAGER_TERRAFORM_CUSTOM_BREAKING_MAJOR,
  Preset.MANAGER_TERRAFORM_CUSTOM_NO_BREAKING_MAJOR,
  Preset.MANAGER_NODE_BREAKING_MAJOR,
  Preset.MANAGER_NODE_NO_BREAKING_MAJOR,
  Preset.MANAGER_GO_BREAKING_MAJOR,
  Preset.MANAGER_GO_NO_BREAKING_MAJOR,
  Preset.MANAGER_PYTHON_BREAKING_MAJOR,
  Preset.MANAGER_PYTHON_NO_BREAKING_MAJOR,
  Preset.MANAGER_RUST_BREAKING_MAJOR,
  Preset.MANAGER_RUST_NO_BREAKING_MAJOR,
  Preset.MANAGER_KUBERNETES_BREAKING_MAJOR,
  Preset.MANAGER_KUBERNETES_NO_BREAKING_MAJOR,
  Preset.MANAGER_DOCKERFILE_BREAKING_MAJOR,
  Preset.MANAGER_DOCKERFILE_NO_BREAKING_MAJOR,
  Preset.MANAGER_MISE_BREAKING_MAJOR,
  Preset.MANAGER_MISE_NO_BREAKING_MAJOR,
  Preset.MANAGER_ANSIBLE_GALAXY_BREAKING_MAJOR,
  Preset.MANAGER_ANSIBLE_GALAXY_NO_BREAKING_MAJOR,
  Preset.MANAGER_GITLAB_CI_BREAKING_MAJOR,
  Preset.MANAGER_GITLAB_CI_NO_BREAKING_MAJOR,
  Preset.MANAGER_GITLAB_CI_CUSTOM_BREAKING_MAJOR,
  Preset.MANAGER_GITLAB_CI_CUSTOM_NO_BREAKING_MAJOR,
  Preset.MANAGER_OTEL_BUILDER_BREAKING_MAJOR,
  Preset.MANAGER_OTEL_BUILDER_NO_BREAKING_MAJOR,
  Preset.DATASOURCE_DOCKER_BREAKING_MAJOR,
  Preset.DATASOURCE_DOCKER_NO_BREAKING_MAJOR,
  Preset.DATASOURCE_GITHUB_RELEASES_BREAKING_MAJOR,
  Preset.DATASOURCE_GITHUB_RELEASES_NO_BREAKING_MAJOR
]

const BREAKING_PRESET_PATTERN = /-(no-)?breaking-major$/

// The parameterized disables, one per manager and datasource. A repository extends one to freeze a single
// package of that manager, where a bare `matchPackageNames` rule would freeze the name in every manager.
const DISABLE_PRESETS: Preset[] = [
  Preset.MANAGER_HELM_DISABLE,
  Preset.MANAGER_KUSTOMIZE_DISABLE,
  Preset.MANAGER_ARGOCD_DISABLE,
  Preset.MANAGER_TERRAFORM_DISABLE,
  Preset.MANAGER_TERRAFORM_CUSTOM_DISABLE,
  Preset.MANAGER_NODE_DISABLE,
  Preset.MANAGER_GO_DISABLE,
  Preset.MANAGER_PYTHON_DISABLE,
  Preset.MANAGER_RUST_DISABLE,
  Preset.MANAGER_KUBERNETES_DISABLE,
  Preset.MANAGER_DOCKERFILE_DISABLE,
  Preset.MANAGER_MISE_DISABLE,
  Preset.MANAGER_ANSIBLE_GALAXY_DISABLE,
  Preset.MANAGER_GITLAB_CI_DISABLE,
  Preset.MANAGER_GITLAB_CI_CUSTOM_DISABLE,
  Preset.MANAGER_OTEL_BUILDER_DISABLE,
  Preset.DATASOURCE_DOCKER_DISABLE,
  Preset.DATASOURCE_DOCKER_DISABLE_MINOR,
  Preset.DATASOURCE_DOCKER_DISABLE_MAJOR,
  Preset.DATASOURCE_GITHUB_RELEASES_DISABLE
]

const DISABLE_PRESET_PATTERN = /-disable(?:-minor|-major)?$/

// Every preset a repository extends for itself, rather than inheriting from `default`. They are the only
// presets that may carry `Labels.OVERRIDE`, and the only ones the reachability guard exempts.
const PARAMETERIZED_PRESETS: Preset[] = [...AUTOMERGE_PRESETS, ...NO_AUTOMERGE_PRESETS, ...BREAKING_PRESETS, ...DISABLE_PRESETS]

// The one manager whose majors are marked breaking by the estate-wide config, keyed `<preset>:<groupSlug>`.
// Pinned for the same reason as CENTRAL_AUTOMERGE: a manager gaining or losing the marker changes the
// release every consuming repository cuts, so it has to be a deliberate edit rather than a side effect.
const CENTRAL_BREAKING: string[] = [`${Preset.GROUP_TERRAFORM_MAJOR}:${Groups.TERRAFORM_MAJOR}`, `${Preset.GROUP_TERRAFORM_MAJOR}:${Groups.TERRAFORM_MONOREPO_MAJOR}`]

// The commit body that tells gitlab not to run a pipeline for the branch. It lives in the body because
// renovate takes the merge request title from the commit's first line, and a title carrying it would skip
// the pipeline of the merge commit on master too.
const SKIP_CI = '[skip ci]'

// Every spelling gitlab honours, so a marker cannot slip into a title under its other form.
const SKIP_CI_MARKER = /\[(skip ci|ci skip)\]/i

// The one package name the estate-wide config automerges by name. It is the Dockerfile syntax directive
// rather than an application image — generic to every repository that builds one, so it stays central
// where the chart and image allowlists moved out to the per-repository presets.
const CENTRAL_AUTOMERGE_PACKAGE = 'docker/dockerfile'

// Every central automerge, keyed `<preset>:<groupSlug>`. These are the generic manager-wide and
// datasource-wide groups: they automerge a whole manager's minor updates, never a list of package names.
// Pinned so that adding a central automerge — or losing one to a refactor — has to be a deliberate edit.
// The node build and docs groups name packages, but not to decide automerge: every devDependency
// automerges centrally either way, and these lists only route them into a `build:` or `docs:` merge
// request. Exempt from the allowlist check below, which is about automerge being granted by name.
const CENTRAL_PACKAGE_ROUTING_SLUGS: string[] = [Groups.NODE_BUILD, Groups.NODE_DOCS]

const CENTRAL_AUTOMERGE: string[] = [
  `${Preset.GROUP_NODE_MINOR_DEPENDENCIES}:${Groups.NODE_MINOR}`,
  `${Preset.GROUP_NODE_DEV_DEPENDENCIES}:${Groups.NODE_DEV}`,
  `${Preset.GROUP_NODE_DEV_DEPENDENCIES}:${Groups.NODE_BUILD}`,
  `${Preset.GROUP_NODE_DEV_DEPENDENCIES}:${Groups.NODE_DOCS}`,
  `${Preset.GROUP_NODE_DEV_DEPENDENCIES}:${Groups.NODE_PACKAGE_MANAGER}`,
  `${Preset.GROUP_NODE_DEV_DEPENDENCIES}:${Groups.NODE_PACKAGE_MANAGER_MAJOR}`,
  `${Preset.GROUP_NODE_PEER_DEPENDENCIES}:${Groups.NODE_PEER}`,
  `${Preset.GROUP_GO_MINOR_DEPENDENCIES}:${Groups.GO_MINOR}`,
  `${Preset.GROUP_PYTHON_MINOR_DEPENDENCIES}:${Groups.PYTHON_MINOR}`,
  `${Preset.GROUP_RUST_MINOR_DEPENDENCIES}:${Groups.RUST_MINOR}`,
  `${Preset.GROUP_GITLAB_CI_MINOR_UPDATES}:${Groups.GITLAB_CI_MINOR}`,
  `${Preset.GROUP_ANSIBLE_GALAXY_MINOR_ROLES}:${Groups.ANSIBLE_GALAXY_MINOR}`,
  `${Preset.MANAGER_OTEL_BUILDER}:${Groups.OTEL_BUILDER_MINOR}`,
  `${Preset.MANAGER_HK}:${Groups.HK_MINOR}`,
  `${Preset.DATASOURCE_DOCKER}:${Groups.DOCKER_MINOR}`
]

describe('preset registry', () => {
  it('registers every enum member exactly once', () => {
    expect(Object.keys(PRESETS).sort()).toEqual(Object.values(Preset).sort())
  })

  // Models where a consumer extends them: after `default/default`, so after every central rule.
  it('registers every parameterized preset last', () => {
    for (const order of [Object.values(Preset), Object.keys(PRESETS) as Preset[]]) {
      const first = order.findIndex((name) => PARAMETERIZED_PRESETS.includes(name))

      expect(
        order.slice(first).filter((name) => !PARAMETERIZED_PRESETS.includes(name)),
        'a central preset is registered after a parameterized one'
      ).toEqual([])
    }
  })

  it('lists every automerge preset as a consumer entrypoint', () => {
    const named = Object.values(Preset).filter((name) => AUTOMERGE_PRESET_PATTERN.test(name))

    expect(
      named.filter((name) => !AUTOMERGE_PRESETS.includes(name)),
      'a new automerge preset must join AUTOMERGE_PRESETS, or it escapes the reachability and entrypoint guards'
    ).toEqual([])
  })

  it('lists every no-automerge preset as a consumer entrypoint', () => {
    const named = Object.values(Preset).filter((name) => NO_AUTOMERGE_PRESET_PATTERN.test(name))

    expect(
      named.filter((name) => !NO_AUTOMERGE_PRESETS.includes(name)),
      'a new no-automerge preset must join NO_AUTOMERGE_PRESETS, or it escapes the reachability and entrypoint guards'
    ).toEqual([])
  })

  // Every automerge preset needs its opposite, or a repository can opt a package in and never back out.
  it('pairs every automerge preset with a no-automerge twin', () => {
    const missing = Object.values(Preset)
      .filter((name) => AUTOMERGE_PRESET_PATTERN.test(name))
      .map((name) => name.replace('-automerge-', '-no-automerge-'))
      .filter((name) => !Object.values(Preset).includes(name as Preset))

    expect(missing, 'every automerge preset needs a no-automerge twin').toEqual([])
  })

  it('lists every disable preset as a consumer entrypoint', () => {
    const named = Object.values(Preset).filter((name) => DISABLE_PRESET_PATTERN.test(name))

    expect(
      named.filter((name) => !DISABLE_PRESETS.includes(name)),
      'a new disable preset must join DISABLE_PRESETS, or it escapes the reachability and entrypoint guards'
    ).toEqual([])
  })

  // Anything a repository can opt in to automerge, it can also freeze outright.
  it('pairs every automerge preset with a disable preset', () => {
    const missing = Object.values(Preset)
      .filter((name) => AUTOMERGE_PRESET_PATTERN.test(name) && name.endsWith('-automerge-minor'))
      .map((name) => name.replace('-automerge-minor', '-disable'))
      .filter((name) => !Object.values(Preset).includes(name as Preset))

    expect(missing, 'every manager and datasource with an automerge preset needs a disable preset').toEqual([])
  })

  it('lists every breaking-marker preset as a consumer entrypoint', () => {
    const named = Object.values(Preset).filter((name) => BREAKING_PRESET_PATTERN.test(name))

    expect(
      named.filter((name) => !BREAKING_PRESETS.includes(name)),
      'a new breaking-marker preset must join BREAKING_PRESETS, or it escapes the reachability and entrypoint guards'
    ).toEqual([])
  })

  // Both directions, for every manager and datasource that has a base preset. A manager with only one of
  // the pair leaves a repository able to declare one intent and not its opposite, which is how a default
  // ends up inherited by accident rather than chosen.
  it('pairs every breaking-marker preset with its opposite', () => {
    const stems = [
      ...new Set(
        Object.values(Preset)
          .filter((name) => BREAKING_PRESET_PATTERN.test(name))
          .map((name) => name.replace(BREAKING_PRESET_PATTERN, ''))
      )
    ]
    const missing = stems.flatMap((stem) => [`${stem}-breaking-major`, `${stem}-no-breaking-major`]).filter((name) => !Object.values(Preset).includes(name as Preset))

    expect(missing, 'every manager and datasource needs both a breaking and a non-breaking preset').toEqual([])
  })
})

describe('labels', () => {
  it('declares `labels` only in the base preset', () => {
    const offenders = allRules.filter(([name, rule]) => name !== Preset.BASE && 'labels' in rule).map(([name]) => name)

    expect(offenders, 'only `base` may use `labels` — every other preset must use `addLabels`, which accumulates instead of overwriting').toEqual([])
  })

  it('sets the base label', () => {
    expect(presets[Preset.BASE].labels).toEqual([Labels.RENOVATE])
  })

  it('only ever adds labels from the enum', () => {
    const known = new Set<string>(Object.values(Labels))

    expect(
      allRules.flatMap(([, rule]) => rule.addLabels ?? []).filter((label) => !known.has(label)),
      'raw string labels are not allowed'
    ).toEqual([])
  })

  it('uses every label the enum declares', () => {
    const used = new Set(allRules.flatMap(([, rule]) => rule.addLabels ?? []))

    expect(
      Object.values(Labels).filter((label) => label !== Labels.RENOVATE && !used.has(label)),
      'orphan labels in the enum'
    ).toEqual([])
  })

  it('namespaces every axis except the umbrella and the automerge flag', () => {
    expect(
      Object.values(Labels)
        .filter((label) => !label.includes(':'))
        .sort()
    ).toEqual([Labels.AUTOMERGE, Labels.RENOVATE].sort())
  })
})

describe('update axis', () => {
  function labelFor(updateType: string): Labels[] {
    return presets[Preset.BASE].packageRules.filter((rule) => rule.matchUpdateTypes?.includes(updateType as never)).flatMap((rule) => rule.addLabels ?? []) as Labels[]
  }

  // `rollback` is intentionally absent: `rollbackPrs` defaults to false and is never enabled here.
  // `lockfileUpdate` is absent too — it exists in renovate's internal UpdateType union but not in the
  // `allowedValues` for `matchUpdateTypes`, so matching on it is dead config.
  for (const updateType of ['minor', 'patch', 'pin', 'digest', 'pinDigest', 'bump']) {
    it(`labels ${updateType} as a minor update`, () => {
      expect(labelFor(updateType)).toEqual([Labels.UPDATE_MINOR])
    })
  }

  for (const updateType of ['major', 'replacement']) {
    it(`labels ${updateType} as a major update`, () => {
      expect(labelFor(updateType)).toEqual([Labels.UPDATE_MAJOR])
    })
  }
})

// Renovate reads a branch's automerge as `config.upgrades.every((upgrade) => upgrade.automerge)`
// (`generate.js:250`) and never reads a per-upgrade flag afterwards. So an opt-out that only said
// `automerge: false` would keep the package on the shared branch and take automerge away from every other
// dependency on it. `groupName: null` is what moves it off first — see `createNoAutomergeRule`.
describe('no automerge opt-out', () => {
  const optOuts = NO_AUTOMERGE_PRESETS.flatMap((name) => (presets[name].packageRules ?? []).map((rule) => [name, rule] as const))

  it('turns automerge off in every opt-out preset', () => {
    expect(optOuts.length, 'the no-automerge presets should exist').toBe(NO_AUTOMERGE_PRESETS.length)

    for (const [name, rule] of optOuts) {
      expect(rule.automerge, name).toBe(false)
    }
  })

  it('ungroups the package rather than only turning automerge off', () => {
    for (const [name, rule] of optOuts) {
      expect('groupName' in rule, `${name} must set groupName, or the opted-out package stays on the shared branch`).toBe(true)
      expect(rule.groupName, `${name} must ungroup with null - the string 'null' is a literal group name to renovate`).toBeNull()
    }
  })

  it('bounds every opt-out to one package', () => {
    for (const [name, rule] of optOuts) {
      expect(rule.matchPackageNames, name).toEqual(['{{arg0}}'])
    }
  })

  // The opt-out inverts one automerge preset, so it has to catch exactly what that preset catches. A
  // wider set would hold back update types the twin never automerged; a narrower one would leave the
  // package automerging for the difference.
  it('mirrors the update types of the automerge preset it inverts', () => {
    for (const name of NO_AUTOMERGE_PRESETS) {
      const twin = name.replace('-no-automerge-', '-automerge-') as Preset

      expect(presets[twin], `${name} has no automerge twin`).toBeDefined()
      expect(presets[name].packageRules[0].matchUpdateTypes, `${name} must mirror ${twin}`).toEqual(presets[twin].packageRules[0].matchUpdateTypes)
    }
  })

  it('never regroups or reschedules beyond the ungrouping', () => {
    const offenders = optOuts.filter(([, rule]) => rule.groupSlug !== undefined || rule.schedule !== undefined).map(([name]) => name)

    expect(offenders, 'an opt-out sets groupName to null and nothing else about grouping - a slug would put it back on a shared branch').toEqual([])
  })
})

// A bare `matchPackageNames` disable freezes that name in every manager and datasource at once, which is what
// these exist to replace. Each is scoped exactly as the no-automerge opt-out of the same manager, so the two
// families agree on what one manager's package is.
describe('disable', () => {
  const disables = DISABLE_PRESETS.flatMap((name) => (presets[name].packageRules ?? []).map((rule) => [name, rule] as const))

  it('disables in every disable preset', () => {
    expect(disables.length, 'the disable presets should exist').toBe(DISABLE_PRESETS.length)

    for (const [name, rule] of disables) {
      expect(rule.enabled, name).toBe(false)
    }
  })

  it('bounds every disable to one package', () => {
    for (const [name, rule] of disables) {
      expect(rule.matchPackageNames, name).toEqual(['{{arg0}}'])
    }
  })

  it('scopes every disable to its manager or datasource', () => {
    for (const [name, rule] of disables) {
      expect(rule.matchManagers ?? rule.matchDatasources, `${name} would disable the name in every manager`).toBeDefined()
    }
  })

  it('mirrors the scope of the no-automerge preset of the same manager', () => {
    const SCOPE = ['matchManagers', 'matchDepTypes', 'matchDatasources'] as const

    for (const name of DISABLE_PRESETS) {
      const twin = name.replace(DISABLE_PRESET_PATTERN, name.endsWith('-major') ? '-no-automerge-major' : '-no-automerge-minor') as Preset

      expect(presets[twin], `${name} has no no-automerge twin`).toBeDefined()
      if (!name.endsWith('-disable')) {
        expect(presets[name].packageRules[0].matchUpdateTypes, name).toEqual(presets[twin].packageRules[0].matchUpdateTypes)
      }

      for (const matcher of SCOPE) {
        expect(presets[name].packageRules[0][matcher], `${name}.${matcher} must mirror ${twin}`).toEqual(presets[twin].packageRules[0][matcher])
      }
    }
  })

  it('touches nothing beyond disabling', () => {
    const offenders = disables
      .filter(
        ([, rule]) =>
          rule.automerge !== undefined ||
          rule.groupName !== undefined ||
          rule.groupSlug !== undefined ||
          rule.schedule !== undefined ||
          rule.commitMessagePrefix !== undefined ||
          rule.semanticCommitType !== undefined ||
          rule.addLabels?.includes(Labels.AUTOMERGE)
      )
      .map(([name]) => name)

    expect(offenders, 'a disable preset only sets `enabled: false`').toEqual([])
  })
})

// The conventional breaking marker reaches semantic-release as a whole `type(scope):` prefix, because
// renovate assembles its own only while `commitMessagePrefix` is unset (`generate.js:53`). Supplying one
// therefore replaces that assembly wholesale, which makes the field single-owner in the same sense
// `labels` is — and it is the field that decides whether a dependency major cuts a MAJOR release of every
// repository that inherits it. These guard the shape rather than the policy.
describe('breaking marker', () => {
  const prefixed = allPackageRules.filter(([, rule]) => rule.commitMessagePrefix !== undefined)
  const marked = prefixed.filter(([, rule]) => rule.commitMessagePrefix !== '')
  const unmarked = prefixed.filter(([, rule]) => rule.commitMessagePrefix === '')

  it('never sets a commit message prefix at the top level of a preset', () => {
    // At the top level it is non-mergeable and global — the same trap as a top-level `schedule` — so it
    // would mark every update type breaking in every consuming repository.
    expect(entries.filter(([, preset]) => preset.commitMessagePrefix !== undefined).map(([name]) => name)).toEqual([])
  })

  it('bounds every prefix to major updates', () => {
    for (const [name, rule] of prefixed) {
      expect(rule.matchUpdateTypes, `${name} must bound its prefix to major, or it renames every update type`).toEqual(['major'])
    }
  })

  it('marks with the shared template rather than a literal', () => {
    // A literal `perf(deps)!:` would flatten `fix` for node dependencies, `build` and `docs` for the node
    // dev groups, `ci` for gitlab-ci and `perf` for the Pattern M majors onto a single type.
    for (const [name, rule] of marked) {
      expect(rule.commitMessagePrefix, name).toBe(BREAKING_COMMIT_MESSAGE_PREFIX)
    }
  })

  it('derives the type and scope, and ends on the marker', () => {
    expect(BREAKING_COMMIT_MESSAGE_PREFIX).toContain('{{semanticCommitType}}')
    expect(BREAKING_COMMIT_MESSAGE_PREFIX).toContain('{{semanticCommitScope}}')
    expect(BREAKING_COMMIT_MESSAGE_PREFIX.endsWith('!:'), 'the marker has to end the prefix, or the analyzer does not read it').toBe(true)
  })

  it('states the action in lower case wherever it marks', () => {
    // Supplying a prefix skips the branch that sets renovate's internal `toLowerCase` flag
    // (`generate.js:58`), so the capitalised `Update` every other update type loses would survive.
    for (const [name, rule] of marked) {
      expect(rule.commitMessageAction, `${name} supplies a prefix, so it has to lower the action itself`).toBe('update')
    }
  })

  it('unmarks with an empty prefix and renovate own action', () => {
    // `commitMessagePrefix` is last-match-wins, so an opt-out that merely omitted the field would leave a
    // central marker standing. `''` is falsy at `generate.js:53`, which puts renovate back on its own
    // assembly — and so back on the `toLowerCase` flag, hence renovate's own capitalised default.
    const renovateDefault = getOptions().find((option) => option.name === 'commitMessageAction')?.default

    expect(renovateDefault, 'renovate no longer defaults the commit message action to `Update`').toBe('Update')
    expect(unmarked.length, 'the non-breaking presets should exist').toBeGreaterThan(0)

    for (const [name, rule] of unmarked) {
      expect(rule.commitMessageAction, name).toBe(renovateDefault)
    }
  })

  // Grouping and cadence are last-match-wins and these presets land after everything else, so one that
  // named a group would pull the dependency out of the merge request it belongs in and discard its
  // schedule. They flip the commit prefix and nothing else.
  it('never regroups or reschedules from a breaking-marker preset', () => {
    const offenders = BREAKING_PRESETS.flatMap((name) => (presets[name].packageRules ?? []).map((rule) => [name, rule] as const))
      .filter(([, rule]) => rule.groupName !== undefined || rule.groupSlug !== undefined || rule.schedule !== undefined)
      .map(([name]) => name)

    expect(offenders, 'a breaking-marker preset must not carry groupName, groupSlug or schedule').toEqual([])
  })

  it('marks breaking centrally only where the inventory says so', () => {
    const central = marked.filter(([name]) => reachableFromDefault.has(name)).map(([name, rule]) => `${name}:${rule.groupSlug ?? 'no-slug'}`)

    expect([...new Set(central)].sort(), 'a central breaking marker appeared or disappeared — update CENTRAL_BREAKING if that was intended').toEqual(
      [...new Set(CENTRAL_BREAKING)].sort()
    )
  })
})

// `addLabels` accumulates and can never be unset, so a single-valued axis is only safe if exactly one
// kind of rule ever contributes it. These guard that ownership rather than the label values themselves.
describe('axis ownership', () => {
  function adding(prefix: string): (readonly [Preset, PackageRule])[] {
    return allRules.filter(([, rule]) => rule.addLabels?.some((label) => label.startsWith(prefix)))
  }

  it('only ever adds an area from a manager-scoped rule', () => {
    expect(
      adding('area:')
        .filter(([, rule]) => !rule.matchManagers)
        .map(([name]) => name),
      'the manager owns the area axis — a rule that adds an area without matching managers can stack a second area onto the same update'
    ).toEqual([])
  })

  it('only ever adds a manager label from a manager-scoped rule', () => {
    expect(
      adding('manager:')
        .filter(([, rule]) => !rule.matchManagers)
        .map(([name]) => name)
    ).toEqual([])
  })

  it('only ever adds a datasource label from a datasource-scoped rule', () => {
    expect(
      adding('datasource:')
        .filter(([, rule]) => !rule.matchDatasources)
        .map(([name]) => name)
    ).toEqual([])
  })

  // The override flag says a repository overruled the estate-wide config for this package or manager, so
  // it is only meaningful on a preset the repository extends itself. On anything reachable from `default`
  // it would land on every merge request and stop telling them apart — which is also why `group-by-unit`,
  // parameterized though it is, deliberately does not carry it.
  it('only ever adds the override flag from a parameterized preset', () => {
    const offenders = [...new Set(allRules.filter(([, rule]) => rule.addLabels?.includes(Labels.OVERRIDE)).map(([name]) => name))].filter(
      (name) => !PARAMETERIZED_PRESETS.includes(name)
    )

    expect(offenders, 'the override flag belongs only to the presets a consuming repository extends for itself').toEqual([])
  })

  it('adds the override flag from every parameterized preset', () => {
    const carrying = new Set(allRules.filter(([, rule]) => rule.addLabels?.includes(Labels.OVERRIDE)).map(([name]) => name))

    expect(
      PARAMETERIZED_PRESETS.filter((name) => !carrying.has(name)),
      'an override preset that does not label itself is invisible in the merge request list'
    ).toEqual([])
  })

  // A ring rule that also claims a `dep:` value stacks a second one onto every package it shares with a
  // dep group — and the ring patterns do overlap them, so the negations the dep groups carry cannot help.
  it('only ever adds a dep value from a preset that owns the dep axis', () => {
    const OWNERS: Preset[] = [Preset.GROUP_NODE_DEV_DEPENDENCIES, Preset.GROUP_NODE_PEER_DEPENDENCIES, Preset.LOCK_FILE]
    const offenders = [
      ...new Set(
        adding('dep:')
          .filter(([name]) => !OWNERS.includes(name))
          .map(([name]) => name)
      )
    ]

    expect(offenders, 'the dep groups own the dep axis — every other rule must leave it alone').toEqual([])
  })

  // Two rules can each be well-formed and still stack two values of one axis onto the same dependency,
  // because `addLabels` accumulates. The dep groups are the case where that actually overlaps.
  it('keeps the dep axis mutually exclusive', () => {
    const claimed = [...NODE_BUILD_PACKAGES, ...NODE_DOCS_PACKAGES, ...PACKAGE_MANAGERS]
    const catchAll = allPackageRules.find(([, rule]) => rule.groupSlug === Groups.NODE_DEV)?.[1]

    expect(catchAll, 'the node dev catch-all should exist').toBeDefined()

    for (const name of claimed) {
      expect(catchAll.matchPackageNames, `dev catch-all must exclude ${name}, which another dep group claims`).toContain(`!${name}`)
    }
  })

  it('never adds an area from a datasource rule', () => {
    const offenders = allRules
      .filter(([, rule]) => rule.matchDatasources && !rule.matchManagers && rule.addLabels?.some((label) => label.startsWith('area:')))
      .map(([name]) => name)

    expect(offenders, 'a datasource spans many managers, so it cannot know the area').toEqual([])
  })
})

describe('automerge policy', () => {
  it('never automerges a replacement update', () => {
    const offenders = allRules
      .filter(([, rule]) => rule.automerge === true && rule.matchUpdateTypes?.includes('replacement'))
      .map(([name, rule]) => `${name}:${rule.groupSlug ?? '?'}`)

    expect(offenders, 'a replacement update swaps one package for another and must be merged by a human').toEqual([])
  })

  it('only automerges a major update with a bounded exact-name allowlist', () => {
    const offenders = allRules
      .filter(([, rule]) => {
        // `matchDepNames` bounds a rule to exact names just as `matchPackageNames` does; the node
        // package-manager group uses it because a package manager is matched by its dep name.
        const names = rule.matchPackageNames ?? rule.matchDepNames

        return rule.automerge === true && rule.matchUpdateTypes?.includes('major') && !(Array.isArray(names) && names.length > 0 && names.every(isBoundedName))
      })
      .map(([name, rule]) => `${name}:${rule.groupSlug ?? '?'}`)

    expect(offenders, 'a major automerge must carry exact names or a preset argument only — no globs, regexes, or negations').toEqual([])
  })

  // What a repository inherits from `default/default` alone, with nothing opted in. Every entry is a
  // generic group over a whole manager; the package-name allowlists that used to sit beside them moved
  // out to the parameterized presets.
  const centralAutomerge = [...reachableFromDefault]
    // `lock-file` is exempt for the same reason as above: lockFileMaintenance carries no version bump.
    .filter((name) => name !== Preset.LOCK_FILE)
    .flatMap((name) => rules(presets[name]).map((rule) => [name, rule] as const))
    .filter(([, rule]) => rule.automerge === true)

  // The flag axis is contributed by the rule that grants automerge, and `addLabels` can never be unset,
  // so a rule that grants it without labelling itself loses the value for good. `createMultiDirectoryGroupRule`
  // attaches it for Pattern M; Pattern S adds it by hand, which is the half this guards.
  it('always labels a rule that automerges', () => {
    const offenders = allRules
      .filter(([, rule]) => rule.automerge === true && !rule.addLabels?.includes(Labels.AUTOMERGE))
      .map(([name, rule]) => `${name}:${rule.groupSlug ?? 'no-slug'}`)

    expect(offenders, 'a rule that grants automerge owns the automerge label too').toEqual([])
  })

  it('automerges centrally only where the inventory says so', () => {
    const keys = centralAutomerge.map(([name, rule]) => `${name}:${rule.groupSlug ?? 'no-slug'}`)

    expect([...new Set(keys)].sort(), 'a central automerge appeared or disappeared — update CENTRAL_AUTOMERGE if that was intended').toEqual(
      [...new Set(CENTRAL_AUTOMERGE)].sort()
    )
  })

  // A breaking update is a per-repository call everywhere except the node package managers, whose group
  // runs a full pipeline and commits as `build`, so it publishes nothing and merges only on green.
  it('never automerges a major update centrally outside the package manager group', () => {
    const offenders = centralAutomerge
      .filter(([, rule]) => rule.groupSlug !== Groups.NODE_PACKAGE_MANAGER_MAJOR)
      .filter(([, rule]) => rule.matchUpdateTypes?.includes('major'))
      .map(([name, rule]) => `${name}:${rule.groupSlug ?? 'no-slug'}`)

    expect(offenders, 'a major automerge belongs in a `*-automerge-major` preset the consuming repository extends per package').toEqual([])
  })

  // A generic group that keeps `automerge: true` but is switched off stays in the inventory above while
  // merging nothing, which is the quiet way to lose one.
  it('never disables a rule that automerges centrally', () => {
    const offenders = centralAutomerge.filter(([, rule]) => rule.enabled === false).map(([name, rule]) => `${name}:${rule.groupSlug ?? 'no-slug'}`)

    expect(offenders, 'a disabled automerge rule is a central automerge in name only').toEqual([])
  })

  // The point of the migration: a central rule automerges a manager, never a hand-picked list of
  // packages. `docker/dockerfile` is the one exception, and it is generic to every repository.
  it('never automerges a central package-name allowlist', () => {
    const offenders = centralAutomerge
      .filter(([, rule]) => !CENTRAL_PACKAGE_ROUTING_SLUGS.includes(rule.groupSlug))
      .filter(([, rule]) => rule.matchPackageNames?.some((packageName) => isExactName(packageName) && packageName !== CENTRAL_AUTOMERGE_PACKAGE))
      .map(([name, rule]) => `${name}:${rule.groupSlug ?? 'no-slug'}`)

    expect(offenders, `a central automerge names specific packages — that decision belongs in the consuming repository, not here (${CENTRAL_AUTOMERGE_PACKAGE} excepted)`).toEqual(
      []
    )
  })

  // A grouped branch automerges only when every upgrade on it does
  // (`dist/workers/repository/updates/generate.js`), so an opt-in that shares a slug with a group whose
  // rules say `automerge: false` would never merge itself. Opt-ins reuse a central slug only where the
  // central group automerges too.
  it('never shares a group slug between an automerging and a non-automerging rule', () => {
    const automerge = new Map<string, boolean[]>()

    for (const [, rule] of allRules) {
      if (rule.groupSlug && rule.automerge !== undefined) {
        automerge.set(rule.groupSlug, [...(automerge.get(rule.groupSlug) ?? []), rule.automerge])
      }
    }

    const offenders = [...automerge].filter(([, values]) => values.includes(true) && values.includes(false)).map(([slug]) => slug)

    expect(offenders, 'an opt-in sharing a slug with an `automerge: false` group lands on that branch and stops automerging').toEqual([])
  })

  it('never leaves a breaking update unbounded by an update-type matcher', () => {
    // `lock-file` is exempt: lockFileMaintenance is its own update type and never carries a version bump.
    const offenders = allRules
      .filter(([name, rule]) => name !== Preset.LOCK_FILE && rule.automerge === true && !rule.matchUpdateTypes)
      .map(([name, rule]) => `${name}:${rule.groupSlug ?? '?'}`)

    expect(offenders, 'an automerge rule without matchUpdateTypes also catches major updates').toEqual([])
  })

  // `[skip ci]` means gitlab runs no pipeline, so the only check left on the branch is renovate's own
  // `renovate/stability-days`. `getBranchStatus` returns yellow once every surviving check is an internal
  // `renovate/` one (`dist/modules/platform/gitlab/index.js`), and yellow again when there is no check at
  // all. `checkAutoMerge` refuses anything but green (`dist/workers/repository/update/pr/automerge.js`),
  // so such a branch waits forever for a pipeline that will never run. `internalChecksAsSuccess` covers
  // only the first of those two cases; `ignoreTests` is the one option that covers both.
  it('always pairs a skip-ci body with ignoreTests', () => {
    const offenders = allRules.filter(([, rule]) => rule.commitBody === SKIP_CI && rule.ignoreTests !== true).map(([name, rule]) => `${name}:${rule.groupSlug ?? '?'}`)

    expect(offenders, 'a rule that skips the pipeline can never reach a green branch status, so it must also ignore tests').toEqual([])
  })

  // The other direction. `ignoreTests` waives the one gate standing between an unattended update and
  // master, so it is scoped to rules that provably have no pipeline to wait for — never used to paper
  // over a branch whose tests do run and are failing.
  it('never ignores tests on a rule whose pipeline still runs', () => {
    const offenders = allRules.filter(([, rule]) => rule.ignoreTests === true && rule.commitBody !== SKIP_CI).map(([name, rule]) => `${name}:${rule.groupSlug ?? '?'}`)

    expect(offenders, 'ignoreTests belongs only on a rule that suppresses its own pipeline').toEqual([])
  })

  // Renovate titles the merge request with the commit's first line, and gitlab's merge commit inherits that
  // title, so a marker in the suffix, prefix, topic or any other subject field would skip the pipeline on
  // master and on the release tag as well.
  it('keeps the skip-ci marker out of every field but the commit body', () => {
    const offenders: string[] = []

    function walk(name: Preset, path: string, value: unknown): void {
      if (typeof value === 'string') {
        if (SKIP_CI_MARKER.test(value) && !path.endsWith('.commitBody')) offenders.push(`${name}${path}`)

        return
      }

      if (value && typeof value === 'object') {
        Object.entries(value).forEach(([key, child]) => walk(name, `${path}.${key}`, child))
      }
    }

    entries.forEach(([name, preset]) => walk(name, '', preset))

    expect(offenders, 'a skip-ci marker outside `commitBody` reaches the merge request title').toEqual([])
  })

  // `manager-node-automerge-major` merges a package manager major on a green pipeline, and both guards
  // below protect the commit that pipeline runs on.
  const packageManagerRules = allRules.filter(([, rule]) => rule.matchDepNames?.some((depName) => PACKAGE_MANAGERS.includes(depName)))

  // Suppressing CI is fine where a rule is bounded to the non-breaking update types; unbounded, it drags
  // `[skip ci]` onto the major, which automerges centrally and so must not merge without a pipeline.
  it('never skips the pipeline for a node package manager major', () => {
    expect(packageManagerRules.length, 'the node package manager rules should exist').toBeGreaterThan(0)

    const offenders = packageManagerRules
      .filter(([, rule]) => rule.commitBody === SKIP_CI || rule.ignoreTests === true)
      .filter(([, rule]) => !rule.matchUpdateTypes || rule.matchUpdateTypes.includes('major'))
      .map(([name, rule]) => `${name}:${rule.groupSlug ?? '?'}`)

    expect(offenders, 'a rule that skips CI for a package manager must be bounded to the non-breaking update types').toEqual([])
  })

  // A package manager publishes no code, so neither half of its policy may commit a type semantic-release
  // cuts a version for. The major group states `build`; every other package-manager rule leaves the type
  // alone and inherits `chore`, since a `packageManager` dep is not the `dependencies` or `require` dep
  // type that `:semanticPrefixFixDepsChoreOthers` reassigns to `fix`.
  it('never gives a node package manager a releasing commit type', () => {
    expect(getOptions().find((option) => option.name === 'semanticCommitType')?.default, 'renovate no longer defaults to `chore`').toBe('chore')

    const assigned = packageManagerRules
      .map(([name, rule]) => [name, rule, rule.semanticCommitType ?? rule.extends?.find((preset) => preset.startsWith(':semanticCommitType'))] as const)
      .filter(([, , type]) => type !== undefined)

    expect(
      assigned.map(([, rule, type]) => `${rule.groupSlug ?? '?'}:${type}`),
      'only the major group assigns a type, and it assigns `build`'
    ).toEqual([`${Groups.NODE_PACKAGE_MANAGER_MAJOR}:build`])
  })

  // `no-tests` is the repository-wide opt-out a consumer with no CI at all extends for itself. Anywhere
  // else a top-level `ignoreTests` is non-mergeable and global, and would waive the gate for every
  // dependency in every repository that inherits the preset.
  it('declares a top-level ignoreTests only in the no-tests preset', () => {
    expect(entries.filter(([name, preset]) => name !== Preset.NO_TESTS && preset.ignoreTests !== undefined).map(([name]) => name)).toEqual([])
  })
})

// The shape assertions above cannot see ordering: a well-formed automerge rule placed BEFORE its
// catch-all still passes them, yet the catch-all's `automerge: false` would win last. This walks each
// preset's `packageRules` in array order and asserts the last-matching rule's `automerge` for a given
// (manager, packageName, updateType, depType, sourceUrl) tuple. It guards intra-preset ordering only —
// the cross-preset composition order (default.ts extends → manager extends → group files) is not
// modelled, but the only ordering bug that could silently disable automerge is the intra-file one: the
// catch-all's `automerge: false` winning over the automerge rule in the same file.
describe('effective automerge', () => {
  interface Dependency {
    manager?: string
    packageName: string
    updateType: string
    depType?: string
    sourceUrl?: string
    datasource?: string
    // Defaults to `packageName`. The node package-manager rules match on `matchDepNames`, so without it
    // every node query would pick up their `automerge: true` and mask what the rule chain really says.
    depName?: string
    // The argument the consuming repository passes to a parameterized preset. Left unset, every rule
    // that carries an unsubstituted placeholder is skipped — which is what a repository that never
    // opted in sees.
    argument?: string
    // Extend the `-no-automerge-*` presets as well, for the one case that checks which of the pair wins.
    optedOut?: boolean
  }

  function effectiveAutomerge({ manager, packageName, updateType, depType, sourceUrl, datasource, depName, argument, optedOut }: Dependency): boolean | undefined {
    // Renovate substitutes preset arguments before the rule is evaluated, so mirror that here rather
    // than teaching the matcher about placeholders.
    const substitute = (patterns: string[]): string[] | undefined => {
      if (!patterns.some((pattern) => pattern.includes('{{arg'))) {
        return patterns
      }

      return argument === undefined ? undefined : patterns.map((pattern) => pattern.replaceAll('{{arg0}}', argument))
    }

    let result: boolean | undefined

    for (const [name, preset] of entries) {
      // The opt-outs are the inverse of the opt-ins and match the same `{{arg0}}`, so with an argument
      // passed they would land last and flip every opt-in back to false. A repository extends one of the
      // pair, never both — `optedOut` below is the case that deliberately extends both.
      if (!optedOut && NO_AUTOMERGE_PRESETS.includes(name)) continue

      for (const rule of preset.packageRules ?? []) {
        const names = rule.matchPackageNames && substitute(rule.matchPackageNames)

        if (rule.matchPackageNames && !(names && matchRegexOrGlobList(packageName, names))) continue
        if (rule.matchDepNames && !matchRegexOrGlobList(depName ?? packageName, rule.matchDepNames)) continue
        if (rule.matchManagers && (!manager || !rule.matchManagers.includes(manager))) continue
        if (rule.matchUpdateTypes && !rule.matchUpdateTypes.includes(updateType as never)) continue
        // Renovate's `DepTypesMatcher` fails a dependency that carries no dep type, as a bare `custom.regex` one does.
        if (rule.matchDepTypes && !(depType && rule.matchDepTypes.includes(depType))) continue
        if (rule.matchSourceUrls && sourceUrl && !rule.matchSourceUrls.includes(sourceUrl)) continue
        if (rule.matchDatasources && (!datasource || !rule.matchDatasources.includes(datasource as never))) continue

        if (rule.automerge !== undefined) result = rule.automerge
      }
    }

    return result
  }

  // One dependency per manager and datasource, none of them opted in by any repository. The third
  // element is what `default/default` alone does with its minor update: `true` for the managers whose
  // central group automerges the whole manager, `false` for the catch-all managers whose `automerge:
  // true` only ever arrives with a preset argument. Both halves are asserted below, so narrowing a
  // generic group to a package list fails here as loudly as widening a catch-all does.
  const CASES: [string, Dependency, boolean][] = [
    ['helm minor', { manager: Managers.HELM, packageName: 'some-other-chart', updateType: 'minor' }, false],
    ['helm major', { manager: Managers.HELM, packageName: 'some-other-chart', updateType: 'major' }, false],
    ['kustomize minor', { manager: Managers.KUSTOMIZE, packageName: 'some-other-chart', updateType: 'minor', depType: 'HelmChart' }, false],
    ['kustomize major', { manager: Managers.KUSTOMIZE, packageName: 'some-other-chart', updateType: 'major', depType: 'HelmChart' }, false],
    ['argocd minor', { manager: Managers.ARGOCD, packageName: 'git@gitlab.kilic.dev:cluster/charts/chart-loki.git', updateType: 'minor' }, false],
    ['argocd major', { manager: Managers.ARGOCD, packageName: 'git@gitlab.kilic.dev:cluster/charts/chart-loki.git', updateType: 'major' }, false],
    ['otel-builder minor', { manager: Managers.OPENTELEMETRY_COLLECTOR_BUILDER, packageName: 'go.opentelemetry.io/collector', updateType: 'minor' }, true],
    ['otel-builder major', { manager: Managers.OPENTELEMETRY_COLLECTOR_BUILDER, packageName: 'go.opentelemetry.io/collector', updateType: 'major' }, false],
    // Every other image needs the opt-in: the central docker rule automerges `docker/dockerfile` alone.
    ['docker minor', { packageName: 'grafana/grafana', updateType: 'minor', datasource: Datasources.DOCKER }, false],
    ['docker major', { packageName: 'grafana/grafana', updateType: 'major', datasource: Datasources.DOCKER }, false],
    // A `# renovate: datasource=github-releases` directive: `custom.regex`, and no dep type unless its custom manager sets one.
    ['github-releases minor', { manager: Managers.REGEX, packageName: 'jdx/mise', updateType: 'minor', datasource: Datasources.GITHUB_RELEASES }, false],
    ['github-releases major', { manager: Managers.REGEX, packageName: 'jdx/mise', updateType: 'major', datasource: Datasources.GITHUB_RELEASES }, false],
    ['terraform minor', { manager: Managers.TERRAFORM, packageName: 'hashicorp/aws', updateType: 'minor', depType: 'provider' }, false],
    ['terraform major', { manager: Managers.TERRAFORM, packageName: 'hashicorp/aws', updateType: 'major', depType: 'provider' }, false],
    ['terraform-monorepo minor', { manager: Managers.REGEX, packageName: 'terraform/tf-modules', updateType: 'minor', depType: DEP_TYPE_TERRAFORM_MANAGER_MONOREPO }, false],
    ['terraform-monorepo major', { manager: Managers.REGEX, packageName: 'terraform/tf-modules', updateType: 'major', depType: DEP_TYPE_TERRAFORM_MANAGER_MONOREPO }, false],
    ['node minor', { manager: Managers.NODE, packageName: 'some-library', updateType: 'minor', depType: 'dependencies' }, true],
    ['node major', { manager: Managers.NODE, packageName: 'some-library', updateType: 'major', depType: 'dependencies' }, false],
    ['go minor', { manager: Managers.GO, packageName: 'github.com/spf13/cobra', updateType: 'minor' }, true],
    ['go major', { manager: Managers.GO, packageName: 'github.com/spf13/cobra', updateType: 'major' }, false],
    ['python minor', { manager: Managers.PYTHON_PEP621, packageName: 'pydantic', updateType: 'minor' }, true],
    ['python major', { manager: Managers.PYTHON_PEP621, packageName: 'pydantic', updateType: 'major' }, false],
    ['rust minor', { manager: Managers.RUST_CARGO, packageName: 'serde', updateType: 'minor' }, true],
    ['rust major', { manager: Managers.RUST_CARGO, packageName: 'serde', updateType: 'major' }, false],
    ['kubernetes minor', { manager: Managers.KUBERNETES, packageName: 'nginx', updateType: 'minor' }, false],
    ['kubernetes major', { manager: Managers.KUBERNETES, packageName: 'nginx', updateType: 'major' }, false],
    ['dockerfile minor', { manager: Managers.DOCKERFILE, packageName: 'node', updateType: 'minor' }, false],
    ['dockerfile major', { manager: Managers.DOCKERFILE, packageName: 'node', updateType: 'major' }, false],
    ['mise minor', { manager: Managers.MISE, packageName: 'kubectl', updateType: 'minor' }, false],
    ['mise major', { manager: Managers.MISE, packageName: 'kubectl', updateType: 'major' }, false],
    ['ansible-galaxy minor', { manager: Managers.ANSIBLE_GALAXY, packageName: 'community.general', updateType: 'minor', depType: 'collections' }, true],
    ['ansible-galaxy major', { manager: Managers.ANSIBLE_GALAXY, packageName: 'community.general', updateType: 'major', depType: 'collections' }, false],
    ['gitlab-ci minor', { manager: Managers.GITLAB_CI_INCLUDE, packageName: 'cenk1cenk2/gitlab-ci', updateType: 'minor' }, true],
    ['gitlab-ci major', { manager: Managers.GITLAB_CI_INCLUDE, packageName: 'cenk1cenk2/gitlab-ci', updateType: 'major' }, false],
    ['gitlab-ci-monorepo minor', { manager: Managers.REGEX, packageName: 'cenk1cenk2/pipelines', updateType: 'minor', depType: DEP_TYPE_GITLAB_CI_MANAGER_GIT_MONOREPO }, true],
    ['gitlab-ci-monorepo major', { manager: Managers.REGEX, packageName: 'cenk1cenk2/pipelines', updateType: 'major', depType: DEP_TYPE_GITLAB_CI_MANAGER_GIT_MONOREPO }, false]
  ]

  const central = CASES.filter(([, , automerged]) => automerged)
  const notCentral = CASES.filter(([, , automerged]) => !automerged)

  // The package-name allowlists are gone: the charts and images they carried now resolve like any other
  // dependency, and the repositories that wanted them automerged pass them as preset arguments instead.
  // The generic manager-wide groups stayed, and the cases here are what proves it — package names run
  // through renovate's own `matchRegexOrGlobList`, so a group's `['*']`, the dep groups' `!name`
  // negations and the rings' `/regex/` entries resolve the way they do at runtime.
  describe('central automerge', () => {
    it.each(central)('automerges %s with nothing opted in', (_, dependency) => {
      expect(effectiveAutomerge(dependency), 'this manager automerges its whole minor surface centrally — a no here means the generic group was removed or narrowed').toBe(true)
    })

    it.each(notCentral)('does not automerge %s with nothing opted in', (_, dependency) => {
      expect(effectiveAutomerge(dependency)).not.toBe(true)
    })

    it('does not automerge kube-prometheus-stack major under helm', () => {
      expect(
        effectiveAutomerge({ manager: Managers.HELM, packageName: 'kube-prometheus-stack', updateType: 'major', sourceUrl: 'https://github.com/prometheus-community/helm-charts' })
      ).toBe(false)
    })

    it('does not automerge alloy major under kustomize', () => {
      expect(
        effectiveAutomerge({ manager: Managers.KUSTOMIZE, packageName: 'alloy', updateType: 'major', depType: 'HelmChart', sourceUrl: 'https://github.com/grafana/helm-charts' })
      ).toBe(false)
    })

    it('does not automerge chart-prometheus-operator git URL major under argocd', () => {
      expect(effectiveAutomerge({ manager: Managers.ARGOCD, packageName: 'git@gitlab.kilic.dev:cluster/charts/chart-prometheus-operator.git', updateType: 'major' })).toBe(false)
    })

    it.each([
      ['the opentelemetry collector image', 'ghcr.io/open-telemetry/opentelemetry-collector-releases/opentelemetry-collector-contrib'],
      ['the renovate image', 'renovate/renovate']
    ])('does not automerge %s under the docker datasource', (_, packageName) => {
      expect(effectiveAutomerge({ packageName, updateType: 'minor', datasource: Datasources.DOCKER })).not.toBe(true)
    })

    // Both halves of the package-manager policy, over the whole set rather than one package manager:
    // the major group automerges centrally, and so does the minor group.
    it.each(PACKAGE_MANAGERS)('automerges a %s major centrally', (packageName) => {
      expect(effectiveAutomerge({ manager: Managers.NODE, packageName, updateType: 'major', depType: 'packageManager' })).toBe(true)
    })

    it.each(PACKAGE_MANAGERS)('automerges a %s minor centrally', (packageName) => {
      expect(effectiveAutomerge({ manager: Managers.NODE, packageName, updateType: 'minor', depType: 'packageManager' })).toBe(true)
    })

    // The node build group names its packages only to route them into a `build:` merge request — the
    // automerge underneath it is the generic devDependency one.
    it('automerges a node build dependency minor', () => {
      expect(effectiveAutomerge({ manager: Managers.NODE, packageName: 'typescript', updateType: 'minor', depType: 'devDependencies' })).toBe(true)
    })

    it('automerges docker/dockerfile minor under docker datasource', () => {
      expect(effectiveAutomerge({ packageName: CENTRAL_AUTOMERGE_PACKAGE, updateType: 'minor', datasource: Datasources.DOCKER })).toBe(true)
    })

    it('does not automerge a package nobody opted in major under helm', () => {
      expect(effectiveAutomerge({ manager: Managers.HELM, packageName: 'some-other-chart', updateType: 'major' })).toBe(false)
    })
  })

  describe('preset argument', () => {
    it.each(CASES)('automerges %s once the package is passed as the argument', (_, dependency) => {
      expect(effectiveAutomerge({ ...dependency, argument: dependency.packageName })).toBe(true)
    })

    it.each(notCentral)('does not automerge %s without the argument', (_, dependency) => {
      expect(effectiveAutomerge(dependency)).not.toBe(true)
    })

    it.each(notCentral)('does not automerge %s when another package is passed as the argument', (_, dependency) => {
      expect(effectiveAutomerge({ ...dependency, argument: 'a-different-package' })).not.toBe(true)
    })

    // An argument only ever adds a package. Somebody else's opt-in must not be able to take a manager
    // that automerges centrally and narrow it down to the one package they named.
    it.each(central)('keeps automerging %s when another package is passed as the argument', (_, dependency) => {
      expect(effectiveAutomerge({ ...dependency, argument: 'a-different-package' })).toBe(true)
    })

    // The two halves of a pair are alternatives, and this walker resolves them in registry order. Renovate
    // does NOT: it concatenates packageRules in the order the consuming repository lists its `extends`
    // (`config/presets/index.js:141-153` into `config/utils.js:25`), so a repository that names both halves
    // gets whichever it named last. This case therefore pins the walker's model of the documented usage —
    // opt-out after opt-in — and is not a guarantee about a repository that reverses them. Extending both
    // is documented as unsupported for exactly that reason.
    it.each(CASES)('resolves the opt-out over the opt-in for %s in the documented extends order', (_, dependency) => {
      expect(effectiveAutomerge({ ...dependency, argument: dependency.packageName, optedOut: true })).toBe(false)
    })
  })
})

// The static guards above see one rule at a time, and the `effective automerge` walker above resolves
// rules in registry order rather than composition order. Neither can catch a field that leaks ACROSS
// presets, which is exactly the shape of the bug this guards. The rings are extended after the dep
// groups so their grouping wins, which puts every ring rule in a position to overwrite a dep-type field
// as well: a ring that restated `ignoreTests` would strip the pipeline from a package that is in both
// the ring and the build list. This walks `extends` depth-first — the order renovate composes presets
// in — and asserts the pairing survives resolution.
describe('effective ignore tests', () => {
  function flatten(name: Preset, acc: PackageRule[] = []): PackageRule[] {
    scoped(presets[name]).forEach((child) => flatten(child, acc))
    acc.push(...(presets[name].packageRules ?? []))

    return acc
  }

  const composed = flatten(Preset.DEFAULT)

  function resolve(packageName: string, depType: string, updateType = 'minor'): { body?: string; ignoreTests?: boolean } {
    let body: string | undefined
    let ignoreTests = getOptions().find((option) => option.name === 'ignoreTests')?.default as boolean | undefined

    for (const rule of composed) {
      if (rule.matchPackageNames?.some((pattern) => pattern.includes('{{arg'))) continue
      if (rule.matchPackageNames && !matchRegexOrGlobList(packageName, rule.matchPackageNames)) continue
      if (rule.matchDepNames && !matchRegexOrGlobList(packageName, rule.matchDepNames)) continue
      if (rule.matchManagers && !rule.matchManagers.includes(Managers.NODE)) continue
      if (rule.matchUpdateTypes && !rule.matchUpdateTypes.includes(updateType as never)) continue
      if (rule.matchDepTypes && !rule.matchDepTypes.includes(depType)) continue

      if (rule.commitBody !== undefined) body = rule.commitBody
      if (rule.ignoreTests !== undefined) ignoreTests = rule.ignoreTests
    }

    return { body, ignoreTests }
  }

  // `@cenk1cenk2/eslint-config` is the one that actually bites: it matches the fast ring's
  // `/^@cenk1cenk2//` and sits in `NODE_BUILD_PACKAGES`, so it passes through both rules — the ring
  // regroups it onto the fast cadence while the build group keeps its commit type and its pipeline.
  const CASES: [string, string, string][] = [
    ['@cenk1cenk2/eslint-config', 'devDependencies', ''],
    ['typescript', 'devDependencies', ''],
    ['typedoc', 'devDependencies', ''],
    ['globby', 'devDependencies', SKIP_CI],
    ['pnpm', 'devDependencies', SKIP_CI]
  ]

  for (const [packageName, depType, body] of CASES) {
    it(`resolves ${packageName} to ${body === SKIP_CI ? 'a skipped' : 'a running'} pipeline`, () => {
      expect(resolve(packageName, depType).body).toBe(body)
    })

    it(`keeps ${packageName} paired after resolution`, () => {
      const resolved = resolve(packageName, depType)

      expect(resolved.ignoreTests === true, `${packageName} resolves to body ${JSON.stringify(resolved.body)} and ignoreTests ${resolved.ignoreTests}`).toBe(
        resolved.body === SKIP_CI
      )
    })
  }

  // The other half of the package-manager split, and the half the cases above cannot see because they
  // resolve a minor. The major group restates both fields against the minor group's `[skip ci]`, so the
  // bump keeps the pipeline its central automerge waits on.
  it.each(PACKAGE_MANAGERS)('resolves a %s major to a running pipeline', (packageName) => {
    const resolved = resolve(packageName, 'packageManager', 'major')

    expect(resolved.body, 'a package manager major must reach gitlab as a buildable commit').toBe('')
    expect(resolved.ignoreTests, 'a package manager major must wait for its pipeline').toBe(false)
  })

  // The package-manager `[skip ci]` is bounded by dep name and by update type, so it must not reach an
  // ordinary node major — which has never had a body and keeps its pipeline whether or not it is
  // opted in.
  it.each([
    ['some-library', 'dependencies'],
    ['globby', 'devDependencies']
  ])('resolves a %s major to a running pipeline', (packageName, depType) => {
    const resolved = resolve(packageName, depType, 'major')

    expect(resolved.body).not.toBe(SKIP_CI)
    expect(resolved.ignoreTests).not.toBe(true)
  })
})

describe('isExactName', () => {
  it.each([
    ['exact-name', true],
    ['@scope/pkg', true],
    ['foo.bar-baz_1', true],
    ['git@gitlab.kilic.dev:cluster/charts/chart-prometheus-operator.git', true],
    ['git@gitlab.kilic.dev:cluster/charts/chart-opentelemetry-operator.git', true],
    ['*', false],
    ['prometheus-*', false],
    ['kube-*', false],
    ['@scope/*', false],
    ['eslint*', false],
    ['pkg?', false],
    ['[abc]', false],
    ['{a,b}', false],
    ['!foo', false],
    ['/regex/', false],
    ['/regex/i', false],
    ['!/regex/', false],
    ['', false],
    ['+(a|b)', false],
    ['@(a|b)', false]
  ])('classifies %j as exact=%s', (input, expected) => {
    expect(isExactName(input as string)).toBe(expected)
  })
})

describe('isBoundedName', () => {
  it.each([
    ['{{arg0}}', true],
    ['{{arg1}}', true],
    ['exact-name', true],
    // Only a bare placeholder is bounded. Anything around it is a literal the substituted name has to
    // sit inside, which turns the braces back into minimatch brace expansion.
    ['prefix-{{arg0}}', false],
    ['{{arg0}}-suffix', false],
    ['{{args}}', false],
    ['*', false]
  ])('classifies %j as bounded=%s', (input, expected) => {
    expect(isBoundedName(input as string)).toBe(expected)
  })
})

// The whole taxonomy rests on renovate's mergeability flags. A renovate bump that flipped one of these
// would silently invalidate the design, so pin them here rather than trusting the docs.
describe('renovate merge model', () => {
  const options = new Map(getOptions().map((option) => [option.name, option]))

  it('accumulates addLabels', () => {
    expect(options.get('addLabels')?.mergeable).toBe(true)
  })

  it.each(['labels', 'schedule', 'automerge', 'groupSlug', 'enabled'])('does not merge %s', (name) => {
    const option = options.get(name)

    // Assert the option still exists first — `options.get(name)?.mergeable` would read `undefined` and
    // pass `toBeFalsy` vacuously if renovate ever renamed or dropped it, silently retiring this guard.
    expect(option, `renovate no longer defines the \`${name}\` option — this guard has gone stale`).toBeDefined()
    expect(option?.mergeable, `\`${name}\` is now mergeable — the taxonomy relies on it being last-match-wins`).toBeFalsy()
  })
})

describe('rule validity', () => {
  const MATCHERS = ['matchManagers', 'matchUpdateTypes', 'matchDepTypes', 'matchPackageNames', 'matchDatasources', 'matchSourceUrls', 'matchDepNames'] as const

  it('never combines matchUpdateTypes with a pre-lookup option', () => {
    // renovate rejects all of these outright — they are resolved before the update type is known.
    // Mirrors `preLookupOptions` in renovate/dist/config/validation.js.
    const PRE_LOOKUP = [
      'allowedVersions',
      'extractVersion',
      'followTag',
      'ignoreDeps',
      'ignoreUnstable',
      'rangeStrategy',
      'registryUrls',
      'respectLatest',
      'rollbackPrs',
      'separateMajorMinor',
      'separateMinorPatch',
      'separateMultipleMajor',
      'separateMultipleMinor',
      'versioning'
    ] as const

    const offenders = allPackageRules.flatMap(([name, rule]) =>
      rule.matchUpdateTypes ? PRE_LOOKUP.filter((option) => rule[option] !== undefined).map((option) => `${name}.${option}`) : []
    )

    expect(offenders).toEqual([])
  })

  it('bounds only level-specific disables by update type', () => {
    // A rule that disables while matching update types leaves every other update type enabled, and does
    // not match at all at the pre-lookup stage where `updateType` is still undefined.
    const offenders = allPackageRules.filter(([, rule]) => rule.enabled === false && rule.matchUpdateTypes).map(([name]) => name)

    expect(offenders).toEqual([Preset.DATASOURCE_DOCKER_DISABLE_MINOR, Preset.DATASOURCE_DOCKER_DISABLE_MAJOR])
  })

  it('keeps peer and optional dependencies disabled', () => {
    const disables = allPackageRules.filter(([, rule]) => rule.enabled === false && rule.matchDepTypes?.includes('peerDependencies'))

    expect(disables.length, 'peer dependencies must be disabled by an unbounded rule').toBeGreaterThan(0)

    for (const [name, rule] of disables) {
      expect(rule.matchDepTypes, name).toContain('optionalDependencies')
    }
  })

  it('never writes an empty matcher array', () => {
    const offenders = allPackageRules.flatMap(([name, rule]) =>
      MATCHERS.filter((matcher) => Array.isArray(rule[matcher]) && rule[matcher].length === 0).map((matcher) => `${name}.${matcher}`)
    )

    expect(offenders, 'an empty matcher array matches nothing and silently disables the rule').toEqual([])
  })

  it('never mixes a match-all pattern with other patterns', () => {
    // renovate rejects this outright since v43.212.4 — a negatives-only list already means
    // "everything except", so the `*` next to it is noise the validator now refuses.
    const offenders = allPackageRules.flatMap(([name, rule]) =>
      MATCHERS.filter((matcher) => Array.isArray(rule[matcher]) && rule[matcher].length > 1 && rule[matcher].some((pattern) => pattern === '*' || pattern === '**')).map(
        (matcher) => `${name}.${matcher}`
      )
    )

    expect(offenders, 'a match-all pattern may only stand alone').toEqual([])
  })

  it('gives every rule at least one matcher', () => {
    const offenders = allPackageRules.filter(([, rule]) => !Object.keys(rule).some((key) => key.startsWith('match'))).map(([name]) => name)

    expect(offenders, 'a rule with no matcher applies to every dependency in every consuming repository').toEqual([])
  })
})

describe('standalone consumption', () => {
  // Each preset ships as its own key in default.json, so a repository can extend `default/manager-helm`
  // without `base`. Those presets have to carry the umbrella themselves or such a repo gets no labels.
  const standalone = entries.filter(([name]) => name.startsWith('manager-') || name.startsWith('datasource-')).filter(([, preset]) => rules(preset).some((rule) => rule.addLabels))

  for (const [name, preset] of standalone) {
    it(`carries the umbrella label in ${name}`, () => {
      expect(rules(preset).some((rule) => rule.addLabels?.includes(Labels.RENOVATE))).toBe(true)
    })
  }
})

describe('grouping', () => {
  const known = new Set<string>([...Object.values(Groups), ...Object.values(Rings)])

  it('only uses slugs declared in an enum', () => {
    const used = new Set(
      allRules
        .filter(([name]) => name !== Preset.GROUP)
        .map(([, rule]) => rule.groupSlug)
        .filter(Boolean)
    )

    expect([...used].filter((slug) => !known.has(slug))).toEqual([])
  })

  it('never shares a ring slug across managers', () => {
    expect(new Set(Object.values(Rings)).size).toBe(Object.values(Rings).length)
  })

  it('gives every slug exactly one name', () => {
    const names = new Map<string, Set<string>>()

    for (const [, rule] of allRules) {
      if (rule.groupSlug && rule.groupName) {
        names.set(rule.groupSlug, (names.get(rule.groupSlug) ?? new Set()).add(rule.groupName))
      }
    }

    expect(
      [...names].filter(([, set]) => set.size > 1).map(([slug]) => slug),
      'one slug is one merge request, so two names for it is a copy-paste divergence'
    ).toEqual([])
  })

  it('always pairs a slug with a name', () => {
    expect(allPackageRules.filter(([, rule]) => rule.groupSlug && !rule.groupName).map(([name]) => name)).toEqual([])
  })

  // Renovate automerges a grouped branch only when every upgrade on it does, so a package manager major
  // sharing the group branch with another package manager's minor would never merge — which is exactly
  // what `manager-node-automerge-major` opts into. The slug stays bounded so the major gets its own branch.
  it('keeps a node package manager major off the shared group branch', () => {
    const offenders = allPackageRules
      .filter(([, rule]) => rule.groupSlug === Groups.NODE_PACKAGE_MANAGER)
      .filter(([, rule]) => !rule.matchUpdateTypes || rule.matchUpdateTypes.includes('major'))
      .map(([name]) => name)

    expect(offenders, 'the package manager group slug must be bounded to the non-breaking update types').toEqual([])
  })

  it('uses every slug the enums declare', () => {
    const used = new Set(allRules.map(([, rule]) => rule.groupSlug))

    expect(
      [...known].filter((slug) => !used.has(slug)),
      'orphan slug in an enum'
    ).toEqual([])
  })
})

// Multi-directory managers resolve one dependency per package file, so a rule that disambiguates the
// branch must also disambiguate the commit message, and vice versa — half of Pattern M is a bug.
describe('pattern M', () => {
  const multiDirectory = allPackageRules.filter(([name, rule]) => name !== Preset.GROUP_BY_UNIT && (rule.additionalBranchPrefix ?? rule.commitMessageExtra))

  it('is applied to some rules', () => {
    expect(multiDirectory.length).toBeGreaterThan(0)
  })

  it('always pairs the branch prefix with the commit message extra', () => {
    expect(multiDirectory.filter(([, rule]) => !(rule.additionalBranchPrefix && rule.commitMessageExtra)).map(([name]) => name)).toEqual([])
  })

  it('scopes the branch, the commit message and the group topic to the package file directory', () => {
    for (const [name, rule] of multiDirectory) {
      expect(rule.additionalBranchPrefix, name).toContain('{{packageFileDir}}')
      expect(rule.commitMessageExtra, name).toContain('{{packageFileDir}}')
      // `commitMessageExtra` alone is not enough. Renovate switches a multi-dependency branch to the
      // group settings and drops `commitMessageExtra` when the dependencies resolve to different
      // versions — leaving one title for every directory.
      expect(rule.group?.commitMessageTopic, name).toContain('{{packageFileDir}}')
    }
  })

  it('keeps the package file directory out of the group name', () => {
    // `groupName` is last-match-wins, so a directory baked into it cannot be re-scoped by
    // `group-by-unit` without restating every manager's name.
    for (const [name, rule] of multiDirectory) {
      expect(rule.groupName, name).not.toContain('{{packageFileDir}}')
    }
  })

  it('uses feat for minor and perf for major', () => {
    for (const [name, rule] of multiDirectory) {
      const expected = rule.matchUpdateTypes?.includes('major') ? 'perf' : 'feat'

      expect(rule.extends, name).toEqual([`:semanticCommitTypeAll(${expected})`])
    }
  })
})

describe('generic group directive', () => {
  it('exports only grouping fields for a consumer-scoped packageRule', () => {
    expect(presets[Preset.GROUP]).toEqual({
      groupName: '{{arg0}}',
      groupSlug: '{{arg0}}',
      additionalBranchPrefix: '',
      commitMessageExtra: 'to {{#if (equals updateType "digest")}}{{#if newValue}}{{{newValue}}}@{{/if}}{{{newDigestShort}}}{{else}}{{{newValue}}}{{/if}}',
      group: { commitMessageTopic: '{{{groupName}}}' }
    })
  })

  it('is never inherited by the central graph', () => {
    expect(reachableFromDefault.has(Preset.GROUP)).toBe(false)
    expect(entries.flatMap(([, preset]) => scoped(preset))).not.toContain(Preset.GROUP)
  })
})

describe('group-by-unit', () => {
  const unitRules = presets[Preset.GROUP_BY_UNIT].packageRules ?? []

  it('has at least one rule', () => {
    expect(unitRules.length).toBeGreaterThan(0)
  })

  it('scopes the branch, the commit message, the group topic and the file match to the unit argument', () => {
    for (const rule of unitRules) {
      expect(rule.matchFileNames).toEqual(['{{arg0}}/**'])
      expect(rule.additionalBranchPrefix).toContain('{{arg0}}')
      expect(rule.commitMessageExtra).toContain('{{arg0}}')
      expect(rule.group?.commitMessageTopic).toContain('{{arg0}}')
      expect(rule.group?.commitMessageTopic).not.toContain('{{packageFileDir}}')
    }
  })

  it('overrides no grouping, automerge, label or schedule fields', () => {
    for (const rule of unitRules) {
      expect(rule.groupName).toBeUndefined()
      expect(rule.groupSlug).toBeUndefined()
      expect(rule.automerge).toBeUndefined()
      expect(rule.addLabels).toBeUndefined()
      expect(rule.schedule).toBeUndefined()
    }
  })
})

describe('schedule', () => {
  it('never sets a schedule at the top level of a preset', () => {
    // A top-level schedule is non-mergeable and global — the last extended preset that sets one wins
    // for every dependency, not just that preset's own rules.
    expect(entries.filter(([, preset]) => preset.schedule).map(([name]) => name)).toEqual([])
  })

  it('only uses schedules from the enum', () => {
    const known = new Set<string>(Object.values(SCHEDULE))
    const used = allPackageRules.flatMap(([, rule]) => rule.schedule ?? [])

    expect([...new Set(used)].filter((schedule) => !known.has(schedule))).toEqual([])
  })
})

describe('ignore paths', () => {
  // `ignorePaths` is non-mergeable and replaces the whole list upstream `config:recommended` resolves.
  it('never declares ignorePaths', () => {
    expect(entries.filter(([, preset]) => preset.ignorePaths !== undefined).map(([name]) => name)).toEqual([])
  })

  // `ignorePresets` only filters below the preset that declares it. `default` is the root every repository
  // extends; anywhere lower it would miss presets extended beside it, and a sibling filters nothing.
  it('declares ignorePresets only in the default preset', () => {
    expect(entries.filter(([name, preset]) => name !== Preset.DEFAULT && preset.ignorePresets !== undefined).map(([name]) => name)).toEqual([])
  })

  it('drops only the modules-and-tests ignore from default', () => {
    expect(presets[Preset.DEFAULT].ignorePresets).toEqual([':ignoreModulesAndTests'])
  })
})

describe('wiring', () => {
  // Consumer-facing presets are extended by the repositories that use them, not from inside this repo.
  const ENTRYPOINTS: Preset[] = [
    Preset.DEFAULT,
    Preset.MANAGER_MISE,
    Preset.CNPG_KARGO_MAJOR,
    Preset.CNPG_IMAGE,
    Preset.NO_TESTS,
    Preset.BRANCH_DEVELOP,
    Preset.BRANCH_BETA,
    Preset.GROUP_BY_UNIT,
    Preset.GROUP,
    ...PARAMETERIZED_PRESETS
  ]

  it('never reaches a no-automerge preset from default', () => {
    // Holding a package back is a per-repository call, and `groupName: null` from inside the graph would
    // ungroup that dependency for everyone.
    expect(
      NO_AUTOMERGE_PRESETS.filter((name) => reachableFromDefault.has(name)),
      'a no-automerge preset is reachable from `default`'
    ).toEqual([])
  })

  it('never reaches a breaking-marker preset from default', () => {
    // The marker is a per-repository call: extending one from inside the graph would mark that manager's
    // majors breaking everywhere, and would land before the rule it is meant to overrule rather than after.
    expect(
      BREAKING_PRESETS.filter((name) => reachableFromDefault.has(name)),
      'a breaking-marker preset is reachable from `default`'
    ).toEqual([])
  })

  it('never reaches a disable preset from default', () => {
    // Freezing a package is a per-repository call: extended from inside the graph it would freeze that
    // package in every repository.
    expect(
      DISABLE_PRESETS.filter((name) => reachableFromDefault.has(name)),
      'a disable preset is reachable from `default`'
    ).toEqual([])
  })

  it('never reaches an automerge preset from default', () => {
    // Automerge is opt-in per package: a repository extends one of these itself, after `default`, and
    // passes the package name. Extending one from inside the graph would automerge it everywhere, and
    // would land before the group catch-all that says `automerge: false` rather than after it.
    expect(
      AUTOMERGE_PRESETS.filter((name) => reachableFromDefault.has(name)),
      'an automerge preset is reachable from `default`'
    ).toEqual([])
  })

  it('references every preset it emits', () => {
    const referenced = new Set(entries.flatMap(([, preset]) => scoped(preset)))
    const orphans = Object.values(Preset).filter((name) => !ENTRYPOINTS.includes(name) && !referenced.has(name))

    expect(orphans, 'these presets are written into default.json but nothing extends them').toEqual([])
  })

  it('only references presets that exist', () => {
    const dangling = entries.flatMap(([name, preset]) =>
      scoped(preset)
        .filter((target) => !(target in presets))
        .map((target) => `${name} -> ${target}`)
    )

    expect(dangling).toEqual([])
  })

  it('enables every manager it writes rules for', () => {
    const enabled = new Set(presets[Preset.DEFAULT].enabledManagers)
    const matched = new Set(allPackageRules.flatMap(([, rule]) => rule.matchManagers ?? []))

    expect(
      [...matched].filter((manager) => !enabled.has(manager)),
      'a rule matches a manager that default.ts never enables, so it can never fire'
    ).toEqual([])
  })

  it('only matches managers from the enum', () => {
    const known = new Set<string>(Object.values(Managers))
    const used = new Set(allPackageRules.flatMap(([, rule]) => rule.matchManagers ?? []))

    expect([...used].filter((manager) => !known.has(manager))).toEqual([])
  })

  it('only matches custom dep types that a custom manager emits', () => {
    const emitted = new Set(entries.flatMap(([, preset]) => (preset.customManagers ?? []).map((manager) => manager.depTypeTemplate).filter(Boolean)))
    const regexRules = allPackageRules.filter(([, rule]) => rule.matchManagers?.includes(Managers.REGEX))

    for (const [name, rule] of regexRules) {
      for (const depType of rule.matchDepTypes ?? []) {
        expect(emitted, `${name} matches custom depType ${depType}`).toContain(depType)
      }
    }
  })

  it('scopes every custom manager rule by dep type', () => {
    // custom.regex is shared by the terraform and gitlab-ci custom managers, so an unscoped rule
    // would apply one manager's config to the other's dependencies.
    expect(allPackageRules.filter(([, rule]) => rule.matchManagers?.includes(Managers.REGEX) && !rule.matchDepTypes).map(([name]) => name)).toEqual([])
  })
})

describe('managers', () => {
  const identities: [Managers, Labels][] = [
    [Managers.ANSIBLE_GALAXY, Labels.MANAGER_ANSIBLE_GALAXY],
    [Managers.ARGOCD, Labels.MANAGER_ARGOCD],
    [Managers.DOCKERFILE, Labels.MANAGER_DOCKERFILE],
    [Managers.GITLAB_CI, Labels.MANAGER_GITLAB_CI],
    [Managers.GITLAB_CI_INCLUDE, Labels.MANAGER_GITLAB_CI],
    [Managers.GO, Labels.MANAGER_GO],
    [Managers.HELM, Labels.MANAGER_HELM],
    [Managers.HELM_VALUES, Labels.MANAGER_HELM],
    [Managers.KUBERNETES, Labels.MANAGER_KUBERNETES],
    [Managers.KUSTOMIZE, Labels.MANAGER_KUSTOMIZE],
    [Managers.MISE, Labels.MANAGER_MISE],
    [Managers.NODE, Labels.MANAGER_NODE],
    [Managers.OPENTELEMETRY_COLLECTOR_BUILDER, Labels.MANAGER_OTEL_BUILDER],
    [Managers.PYTHON_PEP621, Labels.MANAGER_PYTHON],
    [Managers.REGEX, Labels.MANAGER_HK],
    [Managers.REGEX, Labels.MANAGER_KARGO],
    [Managers.RUST_CARGO, Labels.MANAGER_RUST],
    [Managers.TERRAFORM, Labels.MANAGER_TERRAFORM]
  ]

  for (const [manager, label] of identities) {
    it(`tags ${manager} with ${label}`, () => {
      expect(allRules.some(([, rule]) => rule.matchManagers?.includes(manager) && rule.addLabels?.includes(label))).toBe(true)
    })
  }

  it('tags the docker datasource', () => {
    expect(allRules.some(([, rule]) => rule.matchDatasources?.length && rule.addLabels?.includes(Labels.DATASOURCE_DOCKER))).toBe(true)
  })

  it.each([Labels.RING_FAST, Labels.RING_SLOW])('tags %s', (label) => {
    expect(allRules.some(([, rule]) => rule.addLabels?.includes(label))).toBe(true)
  })
})
