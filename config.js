/**
 * LivePulse Configuration
 *
 * To support 70+ concurrent participants (up to 200 on Supabase Free Tier),
 * paste your Supabase Project URL and Anon Public Key below.
 *
 * Leave these empty ('') to use the zero-config PeerJS (WebRTC) mode (best for 10-30 participants).
 */
window.LIVEPULSE_CONFIG = {
  supabaseUrl: 'https://rmhptgozdubnyazsvwss.supabase.co',
  supabaseAnonKey: 'sb_publishable_jCzVi9DV5HN972ZmM2kI8w_gE5vKZtm',
  // SHA-256 hash of your Presenter Password (default: 'livepulse-admin').
  // Plain-text password is never stored in the repo.
  presenterPinHash: '17d2d05cb1bea6d2294945e3c929de42a675a02e2893459c057b436093cc4e51',
};
