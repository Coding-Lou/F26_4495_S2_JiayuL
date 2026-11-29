/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string
  /** Base URL of the identity provider, for example http://localhost:8180. */
  readonly VITE_KEYCLOAK_URL?: string
  readonly VITE_KEYCLOAK_REALM?: string
  /** The public web client. There is no client secret. */
  readonly VITE_KEYCLOAK_CLIENT_ID?: string
  /**
   * Development only (FEATURE-015 D3): "true" turns on sample event facts in
   * `npm run dev`. A production build ignores it.
   */
  readonly VITE_GROUP_EVENTS_FIXTURES?: string
  /** Development only: comma-separated real backend event UUIDs. */
  readonly VITE_GROUP_EVENTS_FIXTURE_IDS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
