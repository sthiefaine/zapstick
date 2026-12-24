// Self-hosted, cookie-free Umami analytics. The website id is public.
// Fragments and query strings can carry the collection key (#link=) or a private
// media token (#edit=, ?edit=): both exclusions below must stay enabled.
export const AUDIENCE_SCRIPT={
 defer:true,
 src:'https://stats.clairdev.com/script.js',
 'data-website-id':'44efc009-6ebf-4191-9fac-cdec37291364',
 'data-domains':'zapstick.clairdev.com',
 'data-exclude-search':'true',
 'data-exclude-hash':'true',
 'data-do-not-track':'true',
} as const;
