// A `*_AUTOMERGE` slug belongs to the parameterized `*-automerge-*` preset a consuming repository
// extends once per package. Where the central rule holding the slug already says `automerge: true` —
// gitlab-ci, ansible-galaxy, otel-builder, python, and docker, whose central rule automerges but only
// `docker/dockerfile` — the opt-in reuses that slug so it shares the merge request. Where the central
// group is a catch-all that says `automerge: false` — helm, kustomize, argocd, terraform — the opt-in
// needs its own slug: a grouped branch automerges only when every upgrade on it does
// (`dist/workers/repository/updates/generate.js`), so an opt-in on the catch-all's branch would never
// merge itself. See the automerge policy in CLAUDE.md.
//
// There are no node or go slugs for the opt-in presets. Those managers already group by dep type and by
// ring, and `groupSlug` is last-match-wins, so an opt-in that named a group would pull the package out of
// the merge request it belongs to. Their presets flip `automerge` and leave grouping alone.
export enum Groups {
  ARGOCD_MINOR = 'argocd-minor',
  ARGOCD_MINOR_AUTOMERGE = 'argocd-minor-automerge',
  ARGOCD_MAJOR = 'argocd-major',
  ARGOCD_MAJOR_AUTOMERGE = 'argocd-major-automerge',

  HELM_MINOR = 'helm-minor',
  HELM_MINOR_AUTOMERGE = 'helm-minor-automerge',
  HELM_MAJOR = 'helm-major',
  HELM_MAJOR_AUTOMERGE = 'helm-major-automerge',

  KUSTOMIZE_MINOR = 'kustomize-minor',
  KUSTOMIZE_MINOR_AUTOMERGE = 'kustomize-minor-automerge',
  KUSTOMIZE_MAJOR = 'kustomize-major',
  KUSTOMIZE_MAJOR_AUTOMERGE = 'kustomize-major-automerge',

  TERRAFORM_MINOR = 'terraform-minor',
  TERRAFORM_MINOR_AUTOMERGE = 'terraform-minor-automerge',
  TERRAFORM_MAJOR = 'terraform-major',
  TERRAFORM_MAJOR_AUTOMERGE = 'terraform-major-automerge',
  TERRAFORM_MONOREPO_MINOR = 'terraform-monorepo-minor',
  TERRAFORM_MONOREPO_MINOR_AUTOMERGE = 'terraform-monorepo-minor-automerge',
  TERRAFORM_MONOREPO_MAJOR = 'terraform-monorepo-major',
  TERRAFORM_MONOREPO_MAJOR_AUTOMERGE = 'terraform-monorepo-major-automerge',

  NODE_MINOR = 'node-minor',
  NODE_DEV = 'node-dev',
  NODE_BUILD = 'node-build',
  NODE_DOCS = 'node-docs',
  NODE_PEER = 'node-peer',
  NODE_PACKAGE_MANAGER = 'node-package-manager',
  NODE_PACKAGE_MANAGER_MAJOR = 'node-package-manager-major',
  NODE_LISTR2_MONOREPO = 'node-listr2-monorepo',

  GO_MINOR = 'go-minor',

  GITLAB_CI_MINOR = 'gitlab-ci-minor',
  GITLAB_CI_MAJOR = 'gitlab-ci-major',

  ANSIBLE_GALAXY_MINOR = 'ansible-galaxy-minor',
  ANSIBLE_GALAXY_MAJOR = 'ansible-galaxy-major',

  HK_MINOR = 'hk-minor',

  KUBERNETES_MINOR_AUTOMERGE = 'kubernetes-minor-automerge',
  KUBERNETES_MAJOR_AUTOMERGE = 'kubernetes-major-automerge',

  MISE_MINOR = 'mise-minor',
  MISE_MINOR_AUTOMERGE = 'mise-minor-automerge',
  MISE_MAJOR_AUTOMERGE = 'mise-major-automerge',

  DOCKERFILE_MINOR_AUTOMERGE = 'dockerfile-minor-automerge',
  DOCKERFILE_MAJOR_AUTOMERGE = 'dockerfile-major-automerge',

  PYTHON_MINOR = 'python-minor',
  PYTHON_MAJOR_AUTOMERGE = 'python-major-automerge',

  RUST_MINOR_AUTOMERGE = 'rust-minor-automerge',
  RUST_MAJOR_AUTOMERGE = 'rust-major-automerge',

  OTEL_BUILDER_MINOR = 'otel-builder-minor',
  OTEL_BUILDER_MAJOR = 'otel-builder-major',

  DOCKER_MINOR = 'docker-minor',
  DOCKER_MAJOR = 'docker-major',

  GITHUB_RELEASES_MINOR_AUTOMERGE = 'github-releases-minor-automerge',
  GITHUB_RELEASES_MAJOR_AUTOMERGE = 'github-releases-major-automerge'
}
