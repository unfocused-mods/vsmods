// The numbers that the policies state and the code keeps to. Both read them here, so that neither can change alone.

/** The youngest somebody can be to have an account. */
export const MIN_AGE = 13;

/** Days, unless the name says otherwise. src/housekeeping.ts removes what is older. */
export const KEEP = {
  session: 60,
  linkMinutes: 20,
  upload: 1,
  removedComment: 30,   // the text of a comment that was deleted or removed
  log: 365,
  closedReport: 365,
  notification: 90,
  guestCookie: 400,
} as const;

/** Set by the companies that run the servers, and not by this code. Check them when a plan changes. */
export const ELSEWHERE = {
  cloudflareLog: 7,     // Workers Logs
  backup: 2,            // PlanetScale's default backup schedule
} as const;

/** The day each policy took effect. */
export const IN_FORCE = { privacy: '2026-12-31', terms: '2026-12-31', content: '2026-12-31', copyright: '2026-12-31', cookies: '2026-12-31', ai: '2026-12-31' } as const;
