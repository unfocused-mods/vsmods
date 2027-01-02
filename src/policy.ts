// The numbers that the policies state and the code keeps to. Both read them here, so that neither can change alone.

/** The youngest somebody can be to have an account. */
export const MIN_AGE = 13;

/** Days, unless the name says otherwise. src/housekeeping.ts removes what is older. */
export const KEEP = {
  session: 60,
  app: 90,              // an app that somebody connected and that was not used since
  linkMinutes: 20,
  upload: 1,
  importList: 30,       // which files were copied from the official Mod DB, and what went wrong
  removedComment: 30,   // the text of a comment that its writer deleted, or the author of the mod removed
  moderatedComment: 190, // the same, where a moderator removed it: objections are open for 6 months
  invitation: 30,       // to a team, or to take over a mod: unanswered or declined
  log: 365,
  closedReport: 365,
  notification: 90,
  guestCookie: 400,
  idle: 3 * 365,        // an account that nobody signs in to
  idleNotice: 30,       // the email about it comes this long before
} as const;

/** Set by the companies that run the servers, and not by this code. Check them when a plan changes. */
export const ELSEWHERE = {
  errorLog: 7,          // Workers Logs. Requests are not logged: "invocation_logs" in wrangler.jsonc
  backup: 2,            // PlanetScale's default backup schedule
} as const;

/** The day each policy took effect. */
export const IN_FORCE = { privacy: '2027-01-02', terms: '2026-12-31', content: '2026-12-31', copyright: '2026-12-31', cookies: '2026-12-31', monetisation: '2027-01-02', ai: '2026-12-31' } as const;
