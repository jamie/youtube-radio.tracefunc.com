export interface Bindings {
  DB: D1Database;
  YOUTUBE_API_KEY: string;
  // Short hash of the commit that was deployed (with "-dirty" if the working
  // tree had uncommitted changes), injected by `npm run deploy` via --var.
  // Unset under `wrangler dev` and in tests.
  GIT_COMMIT?: string;
}
