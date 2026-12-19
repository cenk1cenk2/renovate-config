import { Labels } from '@constants'
import { Datasources } from '@datasources'
import { createPreset } from '@lib'

export default createPreset({
  packageRules: [
    {
      addLabels: [Labels.RENOVATE, Labels.OVERRIDE],
      matchPackageNames: ['{{arg0}}'],
      matchDatasources: [Datasources.DOCKER],
      matchUpdateTypes: ['minor', 'patch', 'pin', 'digest'],
      enabled: false
    }
  ]
})
