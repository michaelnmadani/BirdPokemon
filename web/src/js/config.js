// Accounts and sync (Supabase). Both values are public by design: the key only
// names the project, and the database's row-level security decides what a
// signed-in person may read or change. People are added by an admin — there
// is no sign-up. Leave `url` empty to run the app without accounts.
export const SUPABASE = {
  url: 'https://uqrzcmpclkcduzrhwxfl.supabase.co',
  key: 'sb_publishable_p5s1ddzvvAPJaDqalhPWZA_qfnn1scN',
};
