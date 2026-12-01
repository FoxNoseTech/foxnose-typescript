/**
 * URL path builders for Management API endpoints.
 * Equivalent to Python SDK's _ManagementPathsMixin.
 */
export function managementPaths(environmentKey: string) {
  return {
    // Organization paths
    orgRoot: (orgKey: string) => `/organizations/${orgKey}`,
    projectsBase: (orgKey: string) => `/organizations/${orgKey}/projects`,
    projectRoot: (orgKey: string, projectKey: string) =>
      `/organizations/${orgKey}/projects/${projectKey}`,
    environmentsBase: (orgKey: string, projectKey: string) =>
      `/organizations/${orgKey}/projects/${projectKey}/environments`,
    environmentRoot: (orgKey: string, projectKey: string, envKey: string) =>
      `/organizations/${orgKey}/projects/${projectKey}/environments/${envKey}`,

    // Folder paths (deprecated — see Collection paths below).
    foldersTreeRoot: () => `/v1/${environmentKey}/folders/tree`,
    foldersTreeItem: () => `/v1/${environmentKey}/folders/tree/folder`,
    folderVersionsBase: (folderKey: string) =>
      `/v1/${environmentKey}/folders/${folderKey}/model/versions`,
    folderSchemaTree: (folderKey: string, versionKey: string) =>
      `/v1/${environmentKey}/folders/${folderKey}/model/versions/${versionKey}/schema/tree`,

    // Collection paths (canonical going forward; folder paths above hit the
    // deprecated /folders/ URL alias on the server side).
    collectionsTreeRoot: () => `/v1/${environmentKey}/collections/tree`,
    collectionsTreeItem: () => `/v1/${environmentKey}/collections/tree/collection`,
    collectionVersionsBase: (collectionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/model/versions`,
    collectionSchemaTree: (collectionKey: string, versionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/model/versions/${versionKey}/schema/tree`,
    collectionSyncComponent: (collectionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/sync_component`,

    // Component paths
    componentsRoot: () => `/v1/${environmentKey}/components`,
    componentRoot: (componentKey: string) => `/v1/${environmentKey}/components/${componentKey}`,
    componentVersionsBase: (componentKey: string) =>
      `/v1/${environmentKey}/components/${componentKey}/model/versions`,
    componentSchemaTree: (componentKey: string, versionKey: string) =>
      `/v1/${environmentKey}/components/${componentKey}/model/versions/${versionKey}/schema/tree`,

    // Resource paths
    resourceBase: (folderKey: string) => `/v1/${environmentKey}/folders/${folderKey}/resources`,
    revisionBase: (folderKey: string, resourceKey: string) =>
      `/v1/${environmentKey}/folders/${folderKey}/resources/${resourceKey}/revisions`,

    // Files paths
    uploadLinksRoot: (collectionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/upload-links`,
    uploadLinkRoot: (collectionKey: string, uploadId: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/upload-links/${encodeURIComponent(uploadId)}`,
    fileRoot: (collectionKey: string, resourceKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/files/${resourceKey}`,
    fileTombstonesRoot: (collectionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/files/tombstones`,
    filesPolicyRoot: (collectionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/files-policy`,
    filesReviewRoot: () => `/v1/${environmentKey}/files/review`,

    // Webhooks paths
    webhooksRoot: () => `/v1/${environmentKey}/webhooks`,
    webhookEndpointRoot: (endpointId: string) =>
      `/v1/${environmentKey}/webhooks/endpoints/${encodeURIComponent(endpointId)}`,
    webhookEventRoot: (eventId: string) =>
      `/v1/${environmentKey}/webhooks/events/${encodeURIComponent(eventId)}`,

    // Tenant token paths
    tenantSigningKeysRoot: () => `/v1/${environmentKey}/tenant-signing-keys`,
    tenantSigningKeyRoot: (kid: string) =>
      `/v1/${environmentKey}/tenant-signing-keys/${encodeURIComponent(kid)}`,
    tenantLimitsRoot: () => `/v1/${environmentKey}/tenant-limits`,

    // Guardrails paths
    guardrailsPolicyRoot: (collectionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/guardrails-policy`,
    guardrailsHeldRoot: (collectionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/guardrails/held`,
    guardrailsUsageRoot: (collectionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/guardrails/usage`,
    revisionGuardrailsRoot: (collectionKey: string, resourceKey: string, revisionKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/resources/${resourceKey}/revisions/${revisionKey}/guardrails`,
    resourceGuardrailsRoot: (collectionKey: string, resourceKey: string) =>
      `/v1/${environmentKey}/collections/${collectionKey}/resources/${resourceKey}/guardrails`,
    guardrailsReviewRoot: () => `/v1/${environmentKey}/guardrails/review`,
    guardrailsCatalogRoot: () => `/v1/${environmentKey}/guardrails/catalog`,

    // Caller's own permissions
    myPermissionsRoot: () => `/v1/${environmentKey}/permissions/me`,

    // Management API key paths
    managementApiKeysRoot: () => `/v1/${environmentKey}/permissions/management-api/api-keys`,
    managementApiKeyRoot: (apiKey: string) =>
      `/v1/${environmentKey}/permissions/management-api/api-keys/${apiKey}`,

    // Flux API key paths
    fluxApiKeysRoot: () => `/v1/${environmentKey}/permissions/flux-api/api-keys`,
    fluxApiKeyRoot: (apiKey: string) =>
      `/v1/${environmentKey}/permissions/flux-api/api-keys/${apiKey}`,
    fluxApiKeyBearerTokenRoot: (apiKey: string) =>
      `/v1/${environmentKey}/permissions/flux-api/api-keys/${apiKey}/bearer-token`,

    // API management paths
    apisRoot: () => `/v1/${environmentKey}/api`,
    apiRoot: (apiKey: string) => `/v1/${environmentKey}/api/${apiKey}`,
    apiFoldersRoot: (apiKey: string) => `/v1/${environmentKey}/api/${apiKey}/folders`,
    apiCollectionsRoot: (apiKey: string) => `/v1/${environmentKey}/api/${apiKey}/collections`,

    // Management role paths
    managementRolesRoot: () => `/v1/${environmentKey}/permissions/management-api/roles`,
    managementRoleRoot: (roleKey: string) =>
      `/v1/${environmentKey}/permissions/management-api/roles/${roleKey}`,
    rolePermissionsRoot: (roleKey: string) =>
      `/v1/${environmentKey}/permissions/management-api/roles/${roleKey}/permissions`,
    rolePermissionsBatch: (roleKey: string) =>
      `/v1/${environmentKey}/permissions/management-api/roles/${roleKey}/permissions/batch`,
    rolePermissionObjectsRoot: (roleKey: string) =>
      `/v1/${environmentKey}/permissions/management-api/roles/${roleKey}/permissions/objects`,

    // Flux role paths
    fluxRolesRoot: () => `/v1/${environmentKey}/permissions/flux-api/roles`,
    fluxRoleRoot: (roleKey: string) =>
      `/v1/${environmentKey}/permissions/flux-api/roles/${roleKey}`,
    fluxRolePermissionsRoot: (roleKey: string) =>
      `/v1/${environmentKey}/permissions/flux-api/roles/${roleKey}/permissions`,
    fluxRolePermissionsBatch: (roleKey: string) =>
      `/v1/${environmentKey}/permissions/flux-api/roles/${roleKey}/permissions/batch`,
    fluxRolePermissionObjectsRoot: (roleKey: string) =>
      `/v1/${environmentKey}/permissions/flux-api/roles/${roleKey}/permissions/objects`,

    // Locale paths
    localesRoot: () => `/v1/${environmentKey}/locales`,
    localeRoot: (code: string) => `/v1/${environmentKey}/locales/${code}`,
  };
}

export type ManagementPaths = ReturnType<typeof managementPaths>;
