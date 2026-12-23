/**
 * `herewide verify`: the checks live in @actfor/contracts so the developer portal's diagnostics panel runs exactly
 * the same code. Imported from the dependency-free `integration-checks` entry so the published CLI bundles only these checks.
 */
export { checkRedirectUri, checkRegisteredRedirect, verifyIssuer, integrationFailed as failed } from '../vendor/contracts/integration-checks';
export type { IntegrationCheck as Check, IntegrationCheckLevel as CheckLevel } from '../vendor/contracts/integration-checks';
