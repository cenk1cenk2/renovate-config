import { Labels } from '@constants'
import { Datasources } from '@datasources'
import { createPreset } from '@lib'

// Unlike the full image freeze, this also covers major proposals in Kargo warehouse constraints.
export default createPreset({
  packageRules: [
    {
      addLabels: [Labels.RENOVATE, Labels.OVERRIDE],
      matchPackageNames: ['{{arg0}}'],
      matchDatasources: [Datasources.DOCKER],
      matchUpdateTypes: ['major'],
      enabled: false
    }
  ]
})
