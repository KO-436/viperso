// Sharing between phones (see SETUP.md).
// Paste your Supabase project's URL and its public "anon" / "publishable" key.
// This key is meant to be public: the database rules in supabase/schema.sql protect the data.
// Leave both empty to use ViperSo on one device only.
window.VIPERSO_CONFIG = {
  supabaseUrl: 'https://atgacxequttuoebhwohn.supabase.co',
  supabaseAnonKey: 'sb_publishable_kQfHgVxYhSHnITqj1N23mg_-1od_H4s',
  // Public half of the push key used by the 🐍 ring (the private half is a Supabase secret).
  vapidPublicKey: 'BEyiX73S_2NKTLFDYBE7YjNWYp4X2qYNEc5TAZROM75edutNdVzEDg7447vs2u2k_n7-2fOKk3UuvStdOZHvpZA',
};
